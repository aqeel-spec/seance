import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, runToExit, api, agentHeaders, reviewerHeaders, DEPLOY, tempDir, removeDir, freePort, ROOT } from './helpers/harness.js';

let server;
let call;

before(async () => {
  server = await startServer();
  call = api(server.baseUrl);
});

after(async () => {
  await server?.stop();
});

const request = async (body = DEPLOY, agent = 'kiro-agent') => {
  const r = await call('POST', '/api/pacts', { body, headers: agentHeaders(agent) });
  assert.equal(r.status, 201, r.text);
  return r.json.pact;
};
const approve = (id, reviewer = 'Gomez') =>
  call('POST', `/api/pacts/${id}/decision`, { body: { decision: 'approve', reviewer }, headers: reviewerHeaders() });
const redeem = (id, action, agent = 'kiro-agent') => call('POST', `/api/pacts/${id}/redeem`, { body: action, headers: agentHeaders(agent) });
const actionOf = ({ justification, ...a }) => structuredClone(a);

test('health and config report demo mode', async () => {
  assert.deepEqual((await call('GET', '/api/health')).json, { ok: true });
  const cfg = await call('GET', '/api/config');
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json.demoMode, true);
  assert.equal(cfg.json.identityBoundKeys, false);
  assert.deepEqual(cfg.json.demoKeys, { agent: 'demo-agent-key', reviewer: 'demo-reviewer-key' });
  assert.match(server.output(), /DEMO/);
});

test('missing or wrong keys get 401 unauthorized', async () => {
  const cases = [
    ['GET', '/api/pacts', {}],
    ['GET', '/api/pacts', { headers: { 'x-seance-agent-key': 'wrong' } }],
    ['POST', '/api/pacts', { body: DEPLOY }],
    ['POST', '/api/pacts', { body: DEPLOY, headers: agentHeaders('kiro-agent', 'demo-reviewer-key') }],
    ['GET', '/api/ledger', {}],
    ['GET', '/api/ledger/verify', {}],
    ['GET', '/api/whoami', { headers: { 'x-seance-reviewer-key': 'nope' } }],
  ];
  for (const [method, p, opts] of cases) {
    const r = await call(method, p, opts);
    assert.equal(r.status, 401, `${method} ${p} -> ${r.status} ${r.text}`);
    assert.equal(r.json.error.code, 'unauthorized');
  }
});

test('an agent key cannot decide a pact', async () => {
  const pact = await request();
  const r = await call('POST', `/api/pacts/${pact.id}/decision`, {
    body: { decision: 'approve', reviewer: 'Gomez' },
    headers: agentHeaders(),
  });
  assert.equal(r.status, 401);
  assert.equal(r.json.error.code, 'unauthorized');
  const after = await call('GET', `/api/pacts/${pact.id}`, { headers: agentHeaders() });
  assert.equal(after.json.pact.status, 'pending');
});

test('invalid input is 400 and names the field', async () => {
  const r = await call('POST', '/api/pacts', { body: { ...DEPLOY, environment: 'prod uction' }, headers: agentHeaders() });
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, 'invalid_input');
  assert.equal(r.json.error.details.field, 'environment');

  const bad = await call('POST', '/api/pacts', { raw: '{nope', headers: { ...agentHeaders(), 'content-type': 'application/json' } });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.error.code, 'invalid_json');
});

test('full flow: request, self-approval refused, sign, redeem with reordered keys, replay refused, ledger intact', async () => {
  const pact = await request();
  assert.equal(pact.status, 'pending');
  assert.equal(pact.risk, 'high');
  assert.equal(pact.requestedBy, 'kiro-agent');

  const self = await approve(pact.id, 'Kiro-Agent');
  assert.equal(self.status, 403);
  assert.equal(self.json.error.code, 'self_approval');

  const early = await redeem(pact.id, actionOf(DEPLOY));
  assert.equal(early.status, 409);
  assert.equal(early.json.error.code, 'pact_pending');

  const signed = await approve(pact.id);
  assert.equal(signed.status, 200, signed.text);
  assert.equal(signed.json.pact.status, 'approved');

  const wrong = await redeem(pact.id, actionOf(DEPLOY), 'support-bot');
  assert.equal(wrong.status, 403);
  assert.equal(wrong.json.error.code, 'wrong_agent');

  const reordered = { args: { replicas: 3, version: '1' }, environment: 'production', target: 'checkout-web', tool: 'deploy_service' };
  const ok = await redeem(pact.id, reordered);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.pact.status, 'redeemed');

  const replay = await redeem(pact.id, reordered);
  assert.equal(replay.status, 409);
  assert.equal(replay.json.error.code, 'already_redeemed');

  const ledger = await call('GET', '/api/ledger?limit=500', { headers: reviewerHeaders() });
  const types = ledger.json.events.slice().reverse().filter((e) => e.pactId === pact.id).map((e) => e.type);
  assert.deepEqual(types, ['pact.requested', 'pact.signed', 'pact.sealed', 'pact.redeemed']);

  const verify = await call('GET', '/api/ledger/verify', { headers: agentHeaders() });
  assert.equal(verify.status, 200);
  assert.equal(verify.json.ok, true);
  assert.equal(verify.json.length, ledger.json.total);
  assert.match(verify.json.headHash, /^[0-9a-f]{64}$/);

  const list = await call('GET', '/api/pacts?status=redeemed', { headers: reviewerHeaders() });
  assert.ok(list.json.pacts.some((p) => p.id === pact.id));
  assert.ok(list.json.stats.redeemed >= 1);
});

test('changed args give 409 pact_broken with before/after details', async () => {
  const pact = await request();
  assert.equal((await approve(pact.id)).status, 200);
  const tampered = actionOf(DEPLOY);
  tampered.args.replicas = 30;
  const r = await redeem(pact.id, tampered);
  assert.equal(r.status, 409);
  assert.equal(r.json.error.code, 'pact_broken');
  assert.deepEqual(r.json.error.details.changes, [{ path: 'args.replicas', change: 'changed', before: 3, after: 30 }]);

  const again = await redeem(pact.id, actionOf(DEPLOY));
  assert.equal(again.json.error.code, 'pact_broken');
  const got = await call('GET', `/api/pacts/${pact.id}`, { headers: reviewerHeaders() });
  assert.equal(got.json.pact.status, 'broken');

  // The data file on disk must not hold the attempted value in the ledger.
  const state = JSON.parse(fs.readFileSync(server.dataFile, 'utf8'));
  const ev = state.ledger.find((e) => e.type === 'pact.broken' && e.pactId === pact.id);
  assert.deepEqual(ev.data.changedPaths, ['args.replicas']);
  assert.deepEqual(Object.keys(ev.data).sort(), ['approvedHash', 'attemptedHash', 'changedPaths']);
});

test('security headers including a strict CSP are sent on API and static responses', async () => {
  for (const p of ['/', '/api/health', '/api/nope']) {
    const r = await call('GET', p);
    const csp = r.headers.get('content-security-policy');
    assert.ok(csp, `no CSP on ${p}`);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe-inline/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  }
});

test('unknown routes are 404', async () => {
  const a = await call('GET', '/api/nope');
  assert.equal(a.status, 404);
  assert.equal(a.json.error.code, 'not_found');
  const b = await call('GET', '/../../package.json');
  assert.equal(b.status, 404);
  const c = await call('GET', '/api/pacts/pact_not-a-real-id', { headers: reviewerHeaders() });
  assert.equal(c.status, 404);
  const d = await call('GET', '/api/pacts/pact_00000000-0000-0000-0000-000000000000', { headers: reviewerHeaders() });
  assert.equal(d.status, 404);
  assert.equal(d.json.error.code, 'not_found');
});

test('non-JSON body is 415', async () => {
  const r = await call('POST', '/api/pacts', { raw: JSON.stringify(DEPLOY), headers: { ...agentHeaders(), 'content-type': 'text/plain' } });
  assert.equal(r.status, 415);
  assert.equal(r.json.error.code, 'unsupported_media_type');
});

test('server refuses to start on a corrupt data file and leaves it untouched', async () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'seance.json');
    fs.writeFileSync(file, '{ corrupt');
    const port = await freePort();
    const r = await runToExit([path.join(ROOT, 'src', 'server.js')], {
      PORT: String(port),
      HOST: '127.0.0.1',
      SEANCE_DATA_FILE: file,
      SEANCE_AGENT_KEYS: '',
      SEANCE_REVIEWER_KEYS: '',
    });
    assert.notEqual(r.code, 0);
    assert.ok(r.stderr.includes(file), `stderr should name the file:\n${r.stderr}`);
    assert.equal(fs.readFileSync(file, 'utf8'), '{ corrupt');
  } finally {
    removeDir(dir);
  }
});

// ---- regressions for docs/REVIEW.md findings ----

test('a null or array body on /decision is 400, not 500 (review L4)', async () => {
  const pact = await request();
  for (const raw of ['null', '[]']) {
    const r = await call('POST', `/api/pacts/${pact.id}/decision`, {
      raw,
      headers: { ...reviewerHeaders(), 'content-type': 'application/json' },
    });
    assert.equal(r.status, 400, raw);
  }
});

test('an oversized body gets a 413 response (review L5)', async () => {
  const r = await call('POST', '/api/pacts', {
    raw: JSON.stringify({ pad: 'x'.repeat(70 * 1024) }),
    headers: { ...agentHeaders(), 'content-type': 'application/json' },
  });
  assert.equal(r.status, 413);
  assert.equal(r.json.error.code, 'too_large');
});

test('agents see only their own pacts; reviewers see all (review L9)', async () => {
  await request(DEPLOY, 'agent-one');
  await request(DEPLOY, 'agent-two');
  const mine = await call('GET', '/api/pacts', { headers: agentHeaders('agent-one') });
  assert.ok(mine.json.pacts.length >= 1);
  assert.ok(mine.json.pacts.every((p) => p.requestedBy === 'agent-one'));
  const all = await call('GET', '/api/pacts', { headers: reviewerHeaders() });
  assert.ok(all.json.pacts.some((p) => p.requestedBy === 'agent-two'));
});

test('half-configured keys refuse to start (review M3)', async () => {
  const dir = tempDir();
  try {
    const r = await runToExit(['src/server.js'], {
      PORT: String(await freePort()),
      SEANCE_DATA_FILE: path.join(dir, 's.json'),
      SEANCE_AGENT_KEYS: 'bot:aaaaaaaaaaaaaaaaaaaa',
      SEANCE_REVIEWER_KEYS: '',
    });
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /SEANCE_AGENT_KEYS and SEANCE_REVIEWER_KEYS/);
  } finally {
    removeDir(dir);
  }
});

test('a key shared between an agent and a reviewer refuses to start (review M3)', async () => {
  const dir = tempDir();
  try {
    const r = await runToExit(['src/server.js'], {
      PORT: String(await freePort()),
      SEANCE_DATA_FILE: path.join(dir, 's.json'),
      SEANCE_AGENT_KEYS: 'bot:same-key-1234567890',
      SEANCE_REVIEWER_KEYS: 'alice:same-key-1234567890',
    });
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /unique/);
  } finally {
    removeDir(dir);
  }
});

test('configured keys never publish keys and disable demo summon, even with SEANCE_DEMO=1 (review C1)', async () => {
  const s = await startServer({
    env: {
      SEANCE_AGENT_KEYS: 'bot:agent-secret-key-0001',
      SEANCE_REVIEWER_KEYS: 'alice:reviewer-secret-key-1',
      SEANCE_DEMO: '1',
    },
  });
  try {
    const c = api(s.baseUrl);
    const cfg = await c('GET', '/api/config');
    assert.equal(cfg.json.demoMode, false);
    assert.equal(cfg.json.demoKeys, undefined);
    assert.ok(!cfg.text.includes('secret-key'));
    const summon = await c('POST', '/api/demo/summon', { body: {}, headers: { 'x-seance-reviewer-key': 'reviewer-secret-key-1' } });
    assert.equal(summon.status, 404);
  } finally {
    await s.stop();
  }
});

test('server refuses to start on a tampered ledger (review M2)', async () => {
  const dir = tempDir();
  try {
    const s = await startServer({ dataFile: path.join(dir, 's.json') });
    await api(s.baseUrl)('POST', '/api/pacts', { body: DEPLOY, headers: agentHeaders() });
    await s.stop();
    const state = JSON.parse(fs.readFileSync(path.join(dir, 's.json'), 'utf8'));
    state.ledger[0].actor = 'nobody';
    fs.writeFileSync(path.join(dir, 's.json'), JSON.stringify(state));
    const r = await runToExit(['src/server.js'], { PORT: String(await freePort()), SEANCE_DATA_FILE: path.join(dir, 's.json'), SEANCE_AGENT_KEYS: '', SEANCE_REVIEWER_KEYS: '' });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /Refusing to start/);
  } finally {
    removeDir(dir);
  }
});

test('server refuses to start when ledger tail is truncated behind its anchor (review M2)', async () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 's.json');
    const s = await startServer({ dataFile: file });
    const c = api(s.baseUrl);
    const created = await c('POST', '/api/pacts', { body: DEPLOY, headers: agentHeaders() });
    await c('POST', `/api/pacts/${created.json.pact.id}/decision`, { body: { decision: 'approve', reviewer: 'Gomez' }, headers: reviewerHeaders() });
    await s.stop();

    // Remove the newest ledger event (tail truncation). Chain alone still looks valid,
    // so only the anchor catches it.
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    state.ledger.pop();
    fs.writeFileSync(file, JSON.stringify(state));

    const r = await runToExit(['src/server.js'], { PORT: String(await freePort()), SEANCE_DATA_FILE: file, SEANCE_AGENT_KEYS: '', SEANCE_REVIEWER_KEYS: '' });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /truncated/i);

    const cli = await runToExit(['scripts/verify-ledger.js'], { SEANCE_DATA_FILE: file });
    assert.equal(cli.code, 1);
    assert.match(cli.stderr, /truncated/i);
  } finally {
    removeDir(dir);
  }
});

test('GET /api/pacts supports pagination, rate limits throttle reads/writes, and SSE caps streams (review M5, L8)', async () => {
  const s = await startServer({
    env: {
      SEANCE_WRITE_LIMIT: '3',
      SEANCE_READ_LIMIT: '4',
      SEANCE_TRUST_PROXY: 'true',
      SEANCE_MAX_STREAMS_PER_IP: '2',
    },
  });
  try {
    const c = api(s.baseUrl);
    for (let i = 0; i < 3; i++) {
      const r = await c('POST', '/api/pacts', { body: DEPLOY, headers: { ...agentHeaders(), 'x-forwarded-for': '10.0.0.1' } });
      assert.equal(r.status, 201);
    }
    const blockedWrite = await c('POST', '/api/pacts', { body: DEPLOY, headers: { ...agentHeaders(), 'x-forwarded-for': '10.0.0.1' } });
    assert.equal(blockedWrite.status, 429);
    assert.equal(blockedWrite.json.error.code, 'rate_limited');

    // A different client IP behind the proxy gets its own bucket.
    const page1 = await c('GET', '/api/pacts?limit=2&offset=0', { headers: { ...reviewerHeaders(), 'x-forwarded-for': '10.0.0.2' } });
    assert.equal(page1.status, 200);
    assert.equal(page1.json.pacts.length, 2);
    assert.equal(page1.json.total, 3);
    const page2 = await c('GET', '/api/pacts?limit=2&offset=2', { headers: { ...reviewerHeaders(), 'x-forwarded-for': '10.0.0.2' } });
    assert.equal(page2.json.pacts.length, 1);
    assert.equal((await c('GET', '/api/pacts?limit=1', { headers: { ...reviewerHeaders(), 'x-forwarded-for': '10.0.0.2' } })).status, 200);
    assert.equal((await c('GET', '/api/pacts?limit=1', { headers: { ...reviewerHeaders(), 'x-forwarded-for': '10.0.0.2' } })).status, 200);
    const blockedRead = await c('GET', '/api/pacts?limit=1', { headers: { ...reviewerHeaders(), 'x-forwarded-for': '10.0.0.2' } });
    assert.equal(blockedRead.status, 429);

    // SSE per-IP cap
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const s1 = await fetch(`${s.baseUrl}/api/stream`, { headers: { 'x-forwarded-for': '10.0.0.3' }, signal: ac1.signal });
    const s2 = await fetch(`${s.baseUrl}/api/stream`, { headers: { 'x-forwarded-for': '10.0.0.3' }, signal: ac2.signal });
    assert.equal(s1.status, 200);
    assert.equal(s2.status, 200);
    const s3 = await fetch(`${s.baseUrl}/api/stream`, { headers: { 'x-forwarded-for': '10.0.0.3' } });
    assert.equal(s3.status, 429);
    ac1.abort();
    ac2.abort();
    await new Promise((r) => setTimeout(r, 100));
    const ac3 = new AbortController();
    const reopened = await fetch(`${s.baseUrl}/api/stream`, { headers: { 'x-forwarded-for': '10.0.0.3' }, signal: ac3.signal });
    assert.equal(reopened.status, 200);
    ac3.abort();
  } finally {
    await s.stop();
  }
});
