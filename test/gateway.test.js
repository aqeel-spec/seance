import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { startServer, api, reviewerHeaders, tempDir, removeDir, freePort, ROOT } from './helpers/harness.js';

let server;
let call;
let dir;
const clients = [];

// A minimal MCP client driving the gateway over stdio.
function startGateway(env = {}) {
  const child = spawn(process.execPath, ['src/gateway.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      SEANCE_URL: server.baseUrl,
      SEANCE_AGENT_KEY: 'demo-agent-key',
      SEANCE_AGENT_NAME: 'gateway-test-agent',
      SEANCE_GATEWAY_UPSTREAM: JSON.stringify([process.execPath, 'examples/demo-upstream-mcp.js']),
      SEANCE_GATEWAY_ENVIRONMENT: 'demo',
      SEANCE_GATEWAY_WAIT_SECONDS: '20',
      SEANCE_GATEWAY_POLL_MS: '50',
      DEMO_UPSTREAM_DIR: dir,
      ...env,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const waiting = new Map();
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line); // every stdout line must be protocol JSON
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  });
  let n = 0;
  const client = {
    child,
    stderr: () => stderr,
    rpc: (method, params) => new Promise((resolve) => {
      const id = ++n;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    }),
    tool: (name, args) => client.rpc('tools/call', { name, arguments: args }),
    stop: () => child.kill(),
  };
  clients.push(client);
  return client;
}

const text = (r) => r.result.content[0].text;
const files = () => fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pendingPactFor(tool) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const { json } = await call('GET', '/api/pacts?status=pending', { headers: reviewerHeaders() });
    const found = json.pacts.find((p) => p.tool === tool);
    if (found) return found;
    await sleep(50);
  }
  throw new Error(`no pending ${tool} pact appeared`);
}
const decide = (id, body) => call('POST', `/api/pacts/${id}/decision`, { body: { reviewer: 'Morticia', ...body }, headers: reviewerHeaders() });

before(async () => {
  server = await startServer();
  call = api(server.baseUrl);
  dir = tempDir('seance-gw-');
});

after(async () => {
  for (const c of clients) c.stop();
  await sleep(200);
  await server?.stop();
  removeDir(dir);
});

test('the gateway passes initialize and tools/list through from the upstream server', async () => {
  const gw = startGateway();
  const init = await gw.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(init.result.serverInfo.name, 'demo-upstream');
  const list = await gw.rpc('tools/list', {});
  assert.deepEqual(list.result.tools.map((t) => t.name), ['get_service_status', 'get_runtime_info', 'deploy_demo_release']);
});

test('read-only calls are allowed by policy and the upstream cannot see Séance or provider credentials', async () => {
  const gw = startGateway({ BEDROCK_API_KEY: 'should-not-leak', AGENT_FORCE_ACCESS_TOKEN: 'should-not-leak' });
  assert.match(text(await gw.tool('get_service_status', { target: 'checkout-demo' })), /"executedReleases":0/);
  const info = JSON.parse(text(await gw.tool('get_runtime_info', {})));
  assert.equal(info.sawSeanceOrProviderCredentials, false, `leaked: ${info.variableNames}`);
});

test('a consequential call is held until a human approves, then runs exactly as approved', async () => {
  const gw = startGateway();
  const pending = gw.tool('deploy_demo_release', { target: 'checkout-demo', version: 'demo-1', replicas: 3 });
  const pact = await pendingPactFor('deploy_demo_release');
  assert.equal(pact.risk, 'high');
  assert.deepEqual(pact.args, { target: 'checkout-demo', version: 'demo-1', replicas: 3 });
  assert.deepEqual(files(), [], 'upstream must not run before approval');
  assert.equal((await decide(pact.id, { decision: 'approve' })).status, 200);
  const result = await pending;
  assert.ok(!result.result.isError, text(result));
  assert.match(text(result), /on 3 replicas/);
  assert.equal(files().length, 1);
  const executed = JSON.parse(fs.readFileSync(path.join(dir, files()[0]), 'utf8'));
  assert.equal(executed.replicas, 3);
  const after = (await call('GET', `/api/pacts/${pact.id}`, { headers: reviewerHeaders() })).json.pact;
  assert.equal(after.status, 'redeemed');
});

test('an approval for 3 replicas never covers 30: the changed call needs its own approval and can be blocked', async () => {
  const gw = startGateway();
  const before = files().length;
  const pending = gw.tool('deploy_demo_release', { target: 'checkout-demo', version: 'demo-1', replicas: 30 });
  const pact = await pendingPactFor('deploy_demo_release');
  assert.equal(pact.args.replicas, 30);
  await decide(pact.id, { decision: 'reject', note: 'This is not what was reviewed' });
  const result = await pending;
  assert.equal(result.result.isError, true);
  assert.match(text(result), /blocked it: This is not what was reviewed/);
  assert.match(text(result), /Nothing was executed/);
  assert.equal(files().length, before);
});

test('a human who is slow gets a retryable answer, and the identical retry reuses the same pact', async () => {
  const gw = startGateway({ SEANCE_GATEWAY_WAIT_SECONDS: '1' });
  const args = { target: 'billing-demo', version: 'demo-2', replicas: 2 };
  const before = files().length;
  const first = await gw.tool('deploy_demo_release', args);
  assert.equal(first.result.isError, true);
  assert.match(text(first), /waiting for a human/);
  assert.match(text(first), /retry the identical call/);
  const pact = await pendingPactFor('deploy_demo_release');
  await decide(pact.id, { decision: 'approve' });
  const retry = await gw.tool('deploy_demo_release', args);
  assert.ok(!retry.result.isError, text(retry));
  assert.equal(files().length, before + 1);
  const pacts = (await call('GET', '/api/pacts', { headers: reviewerHeaders() })).json.pacts;
  assert.equal(pacts.filter((p) => p.target === 'billing-demo').length, 1, 'the retry must not create a second pact');
});

test('an approval is single-use: repeating an executed call needs a new approval', async () => {
  const gw = startGateway({ SEANCE_GATEWAY_WAIT_SECONDS: '1' });
  const before = files().length;
  const replay = await gw.tool('deploy_demo_release', { target: 'billing-demo', version: 'demo-2', replicas: 2 });
  assert.equal(replay.result.isError, true);
  assert.match(text(replay), /waiting for a human/);
  assert.equal(files().length, before);
});

test('the gateway fails closed when the gate is unreachable', async () => {
  const dead = await freePort();
  const gw = startGateway({ SEANCE_URL: `http://127.0.0.1:${dead}` });
  const before = files().length;
  const result = await gw.tool('deploy_demo_release', { target: 'x-demo', version: 'v', replicas: 1 });
  assert.equal(result.result.isError, true);
  assert.match(text(result), /gate is unreachable/);
  assert.equal(files().length, before);
});

test('values that cannot be approved exactly are refused before reaching the gate', async () => {
  const gw = startGateway();
  const before = files().length;
  const result = await gw.tool('deploy_demo_release', { target: 'x-demo', version: 'v', replicas: 2 ** 60 });
  assert.equal(result.result.isError, true);
  assert.match(text(result), /Blocked/);
  assert.equal(files().length, before);
});

test('a bad gateway configuration exits with a clear message', async () => {
  const child = spawn(process.execPath, ['src/gateway.js'], { cwd: ROOT, env: { ...process.env, SEANCE_GATEWAY_UPSTREAM: 'not json' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => (err += d));
  const code = await new Promise((r) => child.on('exit', r));
  assert.equal(code, 1);
  assert.match(err, /SEANCE_GATEWAY_UPSTREAM must be a JSON array/);
});
