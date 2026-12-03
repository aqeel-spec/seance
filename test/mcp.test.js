import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
import { startServer, api, reviewerHeaders, freePort, DEPLOY, ROOT } from './helpers/harness.js';

// Minimal JSON-RPC client over the MCP bridge's stdio.
function startMcp(seanceUrl) {
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'mcp.js')], {
    cwd: ROOT,
    env: { ...process.env, SEANCE_URL: seanceUrl, SEANCE_AGENT_KEY: 'demo-agent-key', SEANCE_AGENT_NAME: 'kiro-agent' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  const pending = new Map();
  const stray = [];
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const msg = JSON.parse(line); // stdout must be protocol only: any non-JSON line fails the test.
    const waiter = pending.get(msg.id);
    if (waiter) {
      pending.delete(msg.id);
      waiter(msg);
    } else stray.push(msg);
  });
  let nextId = 1;
  return {
    child,
    stray,
    stderr: () => stderr,
    send(method, params) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`no reply to ${method}; stderr:\n${stderr}`)), 10_000);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });
    },
    notify(method, params) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
    },
    async callTool(name, args) {
      const msg = await this.send('tools/call', { name, arguments: args });
      assert.equal(msg.error, undefined, JSON.stringify(msg.error));
      return msg.result;
    },
    async stop() {
      if (child.exitCode === null) {
        const exited = new Promise((r) => child.once('exit', r));
        child.kill();
        await exited;
      }
    },
  };
}

const parse = (result) => JSON.parse(result.content[0].text);
const actionOf = ({ justification, ...a }) => structuredClone(a);

let server;
let mcp;

before(async () => {
  server = await startServer();
  mcp = startMcp(server.baseUrl);
});

after(async () => {
  await mcp?.stop();
  await server?.stop();
});

test('initialize returns serverInfo and tool capability', async () => {
  const msg = await mcp.send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  assert.equal(msg.jsonrpc, '2.0');
  assert.equal(msg.result.serverInfo.name, 'seance');
  assert.equal(msg.result.protocolVersion, '2025-06-18');
  assert.ok(msg.result.capabilities.tools);
  mcp.notify('notifications/initialized');
});

test('tools/list returns the five tools with input schemas', async () => {
  const msg = await mcp.send('tools/list', {});
  const names = msg.result.tools.map((t) => t.name).sort();
  assert.deepEqual(names, ['seance_pact_status', 'seance_redeem_pact', 'seance_request_pact', 'seance_verify_ledger', 'seance_wait_for_pact']);
  for (const t of msg.result.tools) {
    assert.equal(t.inputSchema.type, 'object', t.name);
    assert.equal(typeof t.description, 'string');
    assert.equal(t.handler, undefined);
  }
});

test('request, redeem before approval is an error, approve over HTTP, then redeem succeeds', async () => {
  const requested = await mcp.callTool('seance_request_pact', structuredClone(DEPLOY));
  assert.notEqual(requested.isError, true, requested.content[0].text);
  const pact = parse(requested);
  assert.equal(pact.status, 'pending');
  assert.equal(pact.risk, 'high');
  assert.equal(pact.approvals, '0/1');

  const early = await mcp.callTool('seance_redeem_pact', { id: pact.id, ...actionOf(DEPLOY) });
  assert.equal(early.isError, true);
  assert.match(early.content[0].text, /^pact_pending/);

  const status = parse(await mcp.callTool('seance_pact_status', { id: pact.id }));
  assert.equal(status.status, 'pending');

  const call = api(server.baseUrl);
  const signed = await call('POST', `/api/pacts/${pact.id}/decision`, { body: { decision: 'approve', reviewer: 'Gomez' }, headers: reviewerHeaders() });
  assert.equal(signed.status, 200, signed.text);

  const waited = parse(await mcp.callTool('seance_wait_for_pact', { id: pact.id, timeoutSeconds: 1 }));
  assert.equal(waited.status, 'approved');

  const redeemed = await mcp.callTool('seance_redeem_pact', { id: pact.id, ...actionOf(DEPLOY) });
  assert.notEqual(redeemed.isError, true, redeemed.content[0].text);
  const body = parse(redeemed);
  assert.equal(body.status, 'redeemed');
  assert.equal(body.mayProceed, true);

  const verify = parse(await mcp.callTool('seance_verify_ledger', {}));
  assert.equal(verify.ok, true);
});

test('a changed argument through MCP is an isError pact_broken with details', async () => {
  const pact = parse(await mcp.callTool('seance_request_pact', structuredClone(DEPLOY)));
  const call = api(server.baseUrl);
  await call('POST', `/api/pacts/${pact.id}/decision`, { body: { decision: 'approve', reviewer: 'Gomez' }, headers: reviewerHeaders() });
  const tampered = actionOf(DEPLOY);
  tampered.args.replicas = 30;
  const r = await mcp.callTool('seance_redeem_pact', { id: pact.id, ...tampered });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /^pact_broken/);
  assert.match(r.content[0].text, /args\.replicas/);
});

test('unknown method is -32601 and unknown tool is -32602', async () => {
  const m = await mcp.send('does/not/exist', {});
  assert.equal(m.error.code, -32601);
  const t = await mcp.send('tools/call', { name: 'nope', arguments: {} });
  assert.equal(t.error.code, -32602);
  const p = await mcp.send('ping');
  assert.deepEqual(p.result, {});
  assert.deepEqual(mcp.stray, [], 'notifications must not produce replies');
});

test('unreachable Séance server gives isError with a hint about the URL', async () => {
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const offline = startMcp(url);
  try {
    const r = await offline.callTool('seance_verify_ledger', {});
    assert.equal(r.isError, true);
    assert.ok(r.content[0].text.includes(`is the Séance server running at ${url}?`), r.content[0].text);
  } finally {
    await offline.stop();
  }
});
