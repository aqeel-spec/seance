// Séance HTTP server: REST API for agents and reviewers, live change stream, and the web UI.
// Zero dependencies; requires Node.js 20+.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Store } from './core/store.js';
import { loadPolicy, describePolicy } from './core/policy.js';
import { Seance } from './core/seance.js';
import { GateError, identityKey, validateName } from './core/validate.js';
import { RunManager } from './orchestrator/runs.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;

const PORT = Number(env.PORT) || 6660;
const DATA_FILE = path.resolve(env.SEANCE_DATA_FILE || path.join(root, 'data', 'seance.json'));
const ANCHOR_FILE = env.SEANCE_LEDGER_ANCHOR_FILE ? path.resolve(env.SEANCE_LEDGER_ANCHOR_FILE) : null;
const HMAC_KEY = env.SEANCE_LEDGER_HMAC_KEY || null;
const POLICY_FILE = path.resolve(env.SEANCE_POLICY_FILE || path.join(root, 'config', 'policy.json'));
const MAX_BODY_BYTES = 64 * 1024;
const TRUST_PROXY = (env.SEANCE_TRUST_PROXY ?? 'false').toLowerCase() === 'true';
const MAX_STREAMS = Number(env.SEANCE_MAX_STREAMS) || 100;
const MAX_STREAMS_PER_IP = Number(env.SEANCE_MAX_STREAMS_PER_IP) || 10;

// Keys: "name:key,name:key". A named key binds identity on the server.
// Without configured keys the gate runs in demo mode with shared, published keys.
function parseKeys(spec, variable) {
  return spec
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((pair) => {
      const i = pair.indexOf(':');
      if (i < 1 || i === pair.length - 1) throw new Error(`${variable} entries must look like name:key`);
      return { name: validateName(pair.slice(0, i), variable), key: pair.slice(i + 1).trim() };
    });
}

// Fail closed on half-configured keys instead of silently falling back to demo mode.
if (Boolean(env.SEANCE_AGENT_KEYS) !== Boolean(env.SEANCE_REVIEWER_KEYS)) {
  throw new Error('Set both SEANCE_AGENT_KEYS and SEANCE_REVIEWER_KEYS, or neither (demo mode).');
}
const configured = Boolean(env.SEANCE_AGENT_KEYS);
// Demo mode exists only without configured keys, so real keys are never published.
const DEMO_MODE = !configured;
const AGENTS = configured ? parseKeys(env.SEANCE_AGENT_KEYS, 'SEANCE_AGENT_KEYS') : [{ name: null, key: 'demo-agent-key' }];
const REVIEWERS = configured ? parseKeys(env.SEANCE_REVIEWER_KEYS, 'SEANCE_REVIEWER_KEYS') : [{ name: null, key: 'demo-reviewer-key' }];
if (configured) {
  const all = [...AGENTS, ...REVIEWERS];
  if (all.some((e) => e.key.length < 16)) throw new Error('Every configured key must be at least 16 characters.');
  if (new Set(all.map((e) => e.key)).size !== all.length) {
    throw new Error('Keys must be unique; one key cannot belong to two identities or to both an agent and a reviewer.');
  }
}

// Demo mode listens on loopback unless HOST is set explicitly (e.g. for a public demo instance).
const HOST = env.HOST || (DEMO_MODE ? '127.0.0.1' : '0.0.0.0');

const digest = (s) => createHash('sha256').update(String(s)).digest();
function findKey(list, provided) {
  if (typeof provided !== 'string' || provided.length === 0) return null;
  const p = digest(provided);
  let found = null;
  for (const entry of list) if (timingSafeEqual(digest(entry.key), p)) found = entry;
  return found;
}

function clientIp(req) {
  if (TRUST_PROXY) {
    const xff = req.headers['x-forwarded-for'];
    // nginx appends the address it saw to the END of the header. Anything before it was sent by the
    // visitor and can be forged, so only the last entry is trusted.
    if (typeof xff === 'string') {
      const hops = xff.split(',').map((s) => s.trim()).filter(Boolean);
      if (hops.length) return hops[hops.length - 1];
    }
  }
  return req.socket.remoteAddress || 'unknown';
}

// ---- live change stream (no data, only "something changed" pings) ----
const streams = new Map();
const ipStreams = new Map();
function dropStream(res) {
  const ip = streams.get(res);
  if (ip === undefined) return;
  streams.delete(res);
  const next = (ipStreams.get(ip) || 1) - 1;
  if (next <= 0) ipStreams.delete(ip);
  else ipStreams.set(ip, next);
  if (!res.destroyed) res.destroy();
}
function writeStream(res, chunk) {
  try {
    if (res.destroyed || res.writableEnded) {
      dropStream(res);
      return;
    }
    if (!res.write(chunk)) dropStream(res);
  } catch {
    dropStream(res);
  }
}
function broadcast() {
  const msg = `data: {"type":"changed","at":"${new Date().toISOString()}"}\n\n`;
  for (const res of [...streams.keys()]) writeStream(res, msg);
}

const store = new Store(DATA_FILE, { anchorFile: ANCHOR_FILE, hmacKey: HMAC_KEY });
const policy = loadPolicy(POLICY_FILE);
const seance = new Seance({ store, policy, onChange: broadcast, maxPacts: Number(env.SEANCE_MAX_PACTS) || 1000 });

// ---- built-in orchestrator: drives the gate through its own HTTP API with separate agent keys ----
function orchestratorAgents() {
  const releaseName = env.ORCHESTRATOR_RELEASE_AGENT || 'release-agent';
  const auditName = env.ORCHESTRATOR_AUDIT_AGENT || 'audit-agent';
  if (DEMO_MODE) {
    return { agents: { release: { key: AGENTS[0].key, name: releaseName }, audit: { key: AGENTS[0].key, name: auditName } } };
  }
  const find = (name) => AGENTS.find((a) => identityKey(a.name) === identityKey(name));
  const release = find(releaseName);
  const audit = find(auditName);
  if (!release || !audit) {
    return { agents: null, reason: `SEANCE_AGENT_KEYS must contain ${releaseName} and ${auditName} for live runs` };
  }
  return { agents: { release: { key: release.key, name: release.name }, audit: { key: audit.key, name: audit.name } } };
}

const orchestratorIdentity = orchestratorAgents();
const adapterEnabled = (env.DEMO_ADAPTER_ENABLED ?? 'true').toLowerCase() !== 'false';
const runs = new RunManager({
  env,
  baseUrl: `http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT}`,
  agents: orchestratorIdentity.agents,
  artifactDir: path.resolve(root, env.DEMO_ARTIFACT_DIR || path.join('data', 'artifacts')),
  enabled: adapterEnabled && Boolean(orchestratorIdentity.agents),
  disabledReason: !adapterEnabled ? 'Set DEMO_ADAPTER_ENABLED=true in .env and restart to enable live runs' : orchestratorIdentity.reason,
  onChange: broadcast,
});

// ---- fixed-window rate limiters for writes and API reads ----
const WRITE_LIMIT_PER_MIN = Number(env.SEANCE_WRITE_LIMIT) || 60;
const READ_LIMIT_PER_MIN = Number(env.SEANCE_READ_LIMIT) || 300;
function makeLimiter(limit, maxEntries = 10_000) {
  const hits = new Map();
  return (ip) => {
    const minute = Math.floor(Date.now() / 60_000);
    const entry = hits.get(ip);
    if (!entry || entry.minute !== minute) {
      if (hits.size >= maxEntries) {
        for (const [k, v] of hits) {
          if (v.minute !== minute) hits.delete(k);
        }
        while (hits.size >= maxEntries) {
          const oldest = hits.keys().next().value;
          hits.delete(oldest);
        }
      }
      hits.delete(ip);
      hits.set(ip, { minute, count: 1 });
      return false;
    }
    entry.count++;
    return entry.count > limit;
  };
}
const writeLimited = makeLimiter(WRITE_LIMIT_PER_MIN);
const readLimited = makeLimiter(READ_LIMIT_PER_MIN);

// ---- the MCP bridge and the SDK, served so people can use this server without cloning the repo ----
// Each file defaults to the address it was downloaded from, so on the live site it talks to the live site.
// Only these two fixed files are served, built from the repository's own source; no request input picks a path.
const DEV_URL = "'http://localhost:6660'";
function publicOrigin(req) {
  if (env.SEANCE_PUBLIC_URL) {
    try {
      return new URL(env.SEANCE_PUBLIC_URL).origin;
    } catch {
      /* fall through to the request */
    }
  }
  const host = String(req.headers.host || `localhost:${PORT}`);
  const hostname = host.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const local = hostname === 'localhost' || hostname === '::1' || /^(127|10)\./.test(hostname) || /^192\.168\./.test(hostname);
  const forwarded = TRUST_PROXY && typeof req.headers['x-forwarded-proto'] === 'string' ? req.headers['x-forwarded-proto'].split(',').pop().trim() : null;
  // A public name is assumed to be https: a redirect from http would turn a POST into a GET and lose the body.
  const proto = forwarded === 'http' || forwarded === 'https' ? forwarded : local ? 'http' : 'https';
  try {
    return new URL(`${proto}://${host}`).origin;
  } catch {
    return `http://localhost:${PORT}`;
  }
}
function servedSource(file, origin) {
  return fs.readFileSync(path.join(root, 'src', file), 'utf8').replaceAll(DEV_URL, `'${origin}'`);
}
const DOWNLOADS = {
  '/seance-client.mjs': (origin) => servedSource('client.js', origin),
  '/seance-mcp.mjs': (origin) => servedSource('mcp.js', origin).replaceAll("from './client.js'", "from './seance-client.mjs'"),
};

// ---- static files: explicit allowlist, no path joining with user input ----
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
};

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...SECURITY_HEADERS,
    ...headers,
  });
  res.end(payload);
}

function sendError(res, err) {
  if (err instanceof GateError) {
    return send(res, err.status, { error: { code: err.code, message: err.message, details: err.details } });
  }
  console.error('[seance] unexpected error:', err);
  return send(res, 500, { error: { code: 'internal', message: 'Internal error' } });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const type = req.headers['content-type'] || '';
    if (!type.includes('application/json')) {
      return reject(new GateError(415, 'unsupported_media_type', 'Send Content-Type: application/json'));
    }
    let size = 0;
    const chunks = [];
    let tooLarge = false;
    req.on('data', (chunk) => {
      if (tooLarge) return; // keep draining so the 413 response can be delivered
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        reject(new GateError(413, 'too_large', `Body must be at most ${MAX_BODY_BYTES} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return;
      let parsed;
      try {
        parsed = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      } catch {
        return reject(new GateError(400, 'invalid_json', 'Body is not valid JSON'));
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return reject(new GateError(400, 'invalid_input', 'Body must be a JSON object', { field: 'body' }));
      }
      resolve(parsed);
    });
    req.on('error', reject);
  });
}

function agentFrom(req) {
  const entry = findKey(AGENTS, req.headers['x-seance-agent-key']);
  if (!entry) throw new GateError(401, 'unauthorized', 'Missing or invalid x-seance-agent-key');
  return entry.name ?? validateName(req.headers['x-seance-agent'] || 'agent', 'x-seance-agent');
}

function reviewerFrom(req, bodyName) {
  const entry = findKey(REVIEWERS, req.headers['x-seance-reviewer-key']);
  if (!entry) throw new GateError(401, 'unauthorized', 'Missing or invalid x-seance-reviewer-key');
  return entry.name ?? validateName(bodyName, 'reviewer');
}

function anyRole(req) {
  if (findKey(REVIEWERS, req.headers['x-seance-reviewer-key'])) return 'reviewer';
  if (findKey(AGENTS, req.headers['x-seance-agent-key'])) return 'agent';
  throw new GateError(401, 'unauthorized', 'Send x-seance-reviewer-key or x-seance-agent-key');
}

const DEMO_SPIRITS = [
  {
    agent: 'kiro-agent',
    tool: 'read_logs',
    target: 'payments-api',
    environment: 'staging',
    args: { since: '1h', level: 'error' },
    justification: 'Look for the cause of the checkout timeouts reported this morning.',
  },
  {
    agent: 'kiro-agent',
    tool: 'update_ticket',
    target: 'JIRA-4411',
    environment: 'staging',
    args: { status: 'In Review', comment: 'Fix ready in PR #212' },
    justification: 'Keep the ticket in sync with the pull request.',
  },
  {
    agent: 'kiro-agent',
    tool: 'deploy_service',
    target: 'checkout-web',
    environment: 'production',
    args: { version: '2026.12.03-rc2', replicas: 3, strategy: 'canary', canaryPercent: 10 },
    justification: 'Ship the checkout timeout fix that passed staging tests.',
  },
  {
    agent: 'support-bot',
    tool: 'send_email',
    target: 'customers-affected-2026-12-02',
    environment: 'production',
    args: { template: 'outage-apology', recipients: 4210, includeCoupon: true },
    justification: 'Apologise to customers affected by yesterday\'s checkout outage.',
  },
  {
    agent: 'kiro-agent',
    tool: 'drop_table',
    target: 'orders_archive_2019',
    environment: 'production',
    args: { table: 'orders_archive_2019', cascade: true },
    justification: 'Free 40 GB of storage; the 2019 archive was exported to cold storage last week.',
  },
];

async function route(req, res, url) {
  const { pathname } = url;
  const method = req.method;
  const ip = clientIp(req);
  const isWrite = method === 'POST';
  if (isWrite && writeLimited(ip)) throw new GateError(429, 'rate_limited', 'Too many write requests; slow down');

  if (method === 'GET' && pathname === '/api/health') return send(res, 200, { ok: true });

  if (method === 'GET' && pathname === '/api/config') {
    const body = { demoMode: DEMO_MODE, identityBoundKeys: configured, policy: describePolicy(policy) };
    if (DEMO_MODE) body.demoKeys = { agent: AGENTS[0].key, reviewer: REVIEWERS[0].key };
    return send(res, 200, body);
  }

  if (method === 'GET' && pathname === '/api/stream') {
    if (streams.size >= MAX_STREAMS || (ipStreams.get(ip) || 0) >= MAX_STREAMS_PER_IP) {
      throw new GateError(429, 'rate_limited', 'Too many open event streams');
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      ...SECURITY_HEADERS,
    });
    streams.set(res, ip);
    ipStreams.set(ip, (ipStreams.get(ip) || 0) + 1);
    req.on('close', () => dropStream(res));
    res.on('error', () => dropStream(res));
    writeStream(res, 'retry: 3000\n\n');
    return;
  }

  if (method === 'GET' && pathname.startsWith('/api/') && readLimited(ip)) {
    throw new GateError(429, 'rate_limited', 'Too many read requests; slow down');
  }

  if (method === 'GET' && pathname === '/api/whoami') {
    const reviewer = findKey(REVIEWERS, req.headers['x-seance-reviewer-key']);
    if (reviewer) return send(res, 200, { role: 'reviewer', name: reviewer.name });
    const agent = findKey(AGENTS, req.headers['x-seance-agent-key']);
    if (agent) return send(res, 200, { role: 'agent', name: agent.name });
    throw new GateError(401, 'unauthorized', 'Key not recognised');
  }

  if (pathname === '/api/pacts') {
    if (method === 'GET') {
      const role = anyRole(req);
      let pacts = seance.listPacts({ status: url.searchParams.get('status') || undefined });
      // Agents see only their own pacts; reviewers see everything.
      if (role === 'agent') {
        const me = identityKey(agentFrom(req));
        pacts = pacts.filter((p) => identityKey(p.requestedBy) === me);
      }
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 200, 1), 500);
      const offset = Math.max(Number(url.searchParams.get('offset')) || 0, 0);
      const page = pacts.slice(offset, offset + limit);
      return send(res, 200, { pacts: page, total: pacts.length, limit, offset, stats: seance.stats() });
    }
    if (method === 'POST') {
      const agent = agentFrom(req);
      const body = await readJson(req);
      return send(res, 201, { pact: seance.requestPact(body, agent) });
    }
  }

  const pactMatch = pathname.match(/^\/api\/pacts\/(pact_[0-9a-f-]{36})(\/decision|\/redeem|\/receipt)?$/);
  if (pactMatch) {
    const [, id, action] = pactMatch;
    if (!action && method === 'GET') {
      anyRole(req);
      return send(res, 200, { pact: seance.getPact(id) });
    }
    if (action === '/receipt' && method === 'GET') {
      anyRole(req);
      return send(res, 200, seance.receipt(id));
    }
    if (action === '/decision' && method === 'POST') {
      const body = await readJson(req);
      const reviewer = reviewerFrom(req, body.reviewer);
      return send(res, 200, { pact: seance.decide(id, { decision: body.decision, reviewer, note: body.note }) });
    }
    if (action === '/redeem' && method === 'POST') {
      const agent = agentFrom(req);
      const body = await readJson(req);
      return send(res, 200, { ok: true, pact: seance.redeem(id, body, agent) });
    }
  }

  if (method === 'GET' && pathname === '/api/ledger') {
    anyRole(req);
    return send(res, 200, seance.ledger({ limit: url.searchParams.get('limit'), offset: url.searchParams.get('offset') }));
  }

  if (method === 'GET' && pathname === '/api/ledger/verify') {
    anyRole(req);
    return send(res, 200, seance.verifyLedger());
  }

  if (method === 'GET' && pathname === '/api/orchestrator') {
    anyRole(req);
    return send(res, 200, runs.describe());
  }

  if (pathname === '/api/runs') {
    if (method === 'GET') {
      anyRole(req);
      return send(res, 200, { runs: runs.list() });
    }
    if (method === 'POST') {
      const body = await readJson(req);
      const reviewer = reviewerFrom(req, body.reviewer);
      return send(res, 202, { run: runs.start(body, reviewer) });
    }
  }

  const runMatch = pathname.match(/^\/api\/runs\/(run_[0-9a-f-]{36})(\/cancel)?$/);
  if (runMatch) {
    const [, id, action] = runMatch;
    if (!action && method === 'GET') {
      anyRole(req);
      return send(res, 200, { run: runs.get(id) });
    }
    if (action === '/cancel' && method === 'POST') {
      const body = await readJson(req);
      reviewerFrom(req, body.reviewer);
      return send(res, 200, { run: runs.cancel(id) });
    }
  }

  if (method === 'POST' && pathname === '/api/demo/summon') {
    if (!DEMO_MODE) throw new GateError(404, 'not_found', 'Demo mode is off');
    anyRole(req);
    const created = DEMO_SPIRITS.map(({ agent, ...action }) => seance.requestPact(action, agent));
    return send(res, 201, { pacts: created });
  }

  if (pathname.startsWith('/api/')) throw new GateError(404, 'not_found', `No route for ${method} ${pathname}`);

  const download = method === 'GET' ? DOWNLOADS[pathname] : undefined;
  if (download) {
    res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
    return res.end(download(publicOrigin(req)));
  }

  const file = method === 'GET' ? STATIC[pathname] : undefined;
  if (file) {
    const content = fs.readFileSync(path.join(root, 'public', file[0]));
    res.writeHead(200, { 'Content-Type': file[1], 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
    return res.end(content);
  }
  throw new GateError(404, 'not_found', 'Not found');
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    await route(req, res, url);
  } catch (err) {
    if (!res.headersSent) sendError(res, err);
    else res.end();
  }
});

setInterval(() => seance.sweepExpired(), 15_000).unref();
setInterval(() => {
  for (const res of [...streams.keys()]) writeStream(res, ': keep-alive\n\n');
}, 25_000).unref();

// Fail closed: never serve approvals on top of a tampered ledger.
const startupCheck = seance.verifyLedger();
if (!startupCheck.ok) {
  console.error(`[seance] ledger BROKEN at #${startupCheck.brokenAt}: ${startupCheck.reason}. Refusing to start.`);
  process.exit(1);
}

server.listen(PORT, HOST, () => {
  console.log(`[seance] listening on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT} (bound to ${HOST})`);
  console.log(`[seance] mode: ${DEMO_MODE ? 'DEMO (shared published keys; do not use for real actions)' : 'configured keys'}`);
  console.log(`[seance] ledger: intact, ${startupCheck.length} events`);
});
