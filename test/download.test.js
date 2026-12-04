import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { startServer, api, reviewerHeaders, tempDir, removeDir, runToExit, ROOT } from './helpers/harness.js';

let server;
let call;
let dir;

// A raw GET lets the test choose the Host header, which fetch will not.
function rawGet(baseUrl, pathname, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl);
    http.get({ hostname: url.hostname, port: url.port, path: url.pathname, headers }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });
}

before(async () => {
  server = await startServer();
  call = api(server.baseUrl);
  dir = tempDir('seance-download-');
});

after(async () => {
  await server?.stop();
  removeDir(dir);
});

test('the bridge and the SDK are served as ES modules with strict headers', async () => {
  for (const name of ['/seance-mcp.mjs', '/seance-client.mjs']) {
    const r = await rawGet(server.baseUrl, name);
    assert.equal(r.status, 200, name);
    assert.match(r.headers['content-type'], /text\/javascript/);
    assert.match(r.headers['content-security-policy'], /default-src 'self'/);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    fs.writeFileSync(path.join(dir, name.slice(1)), r.body);
  }
  const mcp = fs.readFileSync(path.join(dir, 'seance-mcp.mjs'), 'utf8');
  assert.ok(mcp.includes("from './seance-client.mjs'"), 'the bridge must import the downloaded SDK file');
  assert.ok(!mcp.includes("from './client.js'"));
  for (const file of ['seance-mcp.mjs', 'seance-client.mjs']) {
    const check = await runToExit(['--check', path.join(dir, file)]);
    assert.equal(check.code, 0, check.stderr);
  }
});

test('the served files default to the address they came from, never to localhost:6660', async () => {
  const local = await rawGet(server.baseUrl, '/seance-mcp.mjs');
  assert.ok(local.body.includes(`'${server.baseUrl}'`), 'default must be this server');
  assert.ok(!local.body.includes('localhost:6660'));

  const pub = await rawGet(server.baseUrl, '/seance-client.mjs', { host: 'seance.example.org' });
  assert.ok(pub.body.includes("'https://seance.example.org'"), 'a public name must default to https');
  assert.ok(!pub.body.includes('localhost:6660'));

  const withPort = await rawGet(server.baseUrl, '/seance-client.mjs', { host: 'demo.example.org:8443' });
  assert.ok(withPort.body.includes("'https://demo.example.org:8443'"));
});

test('SEANCE_PUBLIC_URL pins the default regardless of the Host header', async () => {
  const s = await startServer({ env: { SEANCE_PUBLIC_URL: 'https://seance.scribeflow.tech/some/path' } });
  try {
    const r = await rawGet(s.baseUrl, '/seance-mcp.mjs', { host: 'attacker.example' });
    assert.ok(r.body.includes("'https://seance.scribeflow.tech'"));
    assert.ok(!r.body.includes('attacker.example'));
  } finally {
    await s.stop();
  }
});

test('only the two fixed files are served; nothing else is reachable by name', async () => {
  for (const p of ['/src/client.js', '/src/mcp.js', '/src/server.js', '/seance-mcp.mjs/../server.js', '/seance-server.mjs', '/client.js']) {
    const r = await rawGet(server.baseUrl, p);
    assert.equal(r.status, 404, p);
  }
});

test('a downloaded bridge, run with no URL configured, reaches the server it came from', async () => {
  const child = spawn(process.execPath, [path.join(dir, 'seance-mcp.mjs')], {
    cwd: dir,
    env: { ...process.env, SEANCE_URL: '', SEANCE_AGENT_KEY: 'demo-agent-key', SEANCE_AGENT_NAME: 'downloaded-agent' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const waiting = new Map();
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  });
  let n = 0;
  const rpc = (method, params) => new Promise((resolve) => {
    const id = ++n;
    waiting.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const text = (r) => r.result.content[0].text;
  try {
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(init.result.serverInfo.name, 'seance');

    const action = { tool: 'deploy_service', target: 'checkout-web', environment: 'production', args: { version: '2026.12.03', replicas: 3 } };
    const requested = await rpc('tools/call', { name: 'seance_request_pact', arguments: { ...action, justification: 'Ship the fix' } });
    assert.ok(!requested.result.isError, text(requested));
    const pact = JSON.parse(text(requested));
    assert.equal(pact.status, 'pending');
    assert.equal(pact.risk, 'high');

    const onServer = (await call('GET', `/api/pacts/${pact.id}`, { headers: reviewerHeaders() })).json.pact;
    assert.equal(onServer.requestedBy, 'downloaded-agent', 'the request must have reached the originating server under the chosen name');

    await call('POST', `/api/pacts/${pact.id}/decision`, { body: { decision: 'approve', reviewer: 'Morticia' }, headers: reviewerHeaders() });
    const drifted = await rpc('tools/call', { name: 'seance_redeem_pact', arguments: { id: pact.id, ...action, args: { ...action.args, replicas: 30 } } });
    assert.equal(drifted.result.isError, true);
    assert.match(text(drifted), /pact_broken/);
  } finally {
    child.kill();
  }
});

test('the home page builds its connection snippets from the page address, not from a fixed host', async () => {
  const js = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.ok(js.includes('location.origin'));
  assert.ok(!/localhost:666\d/.test(html), 'the page must not hard-code a host');
  for (const id of ['snippet-install', 'snippet-mcp', 'snippet-sdk']) assert.ok(html.includes(`id="${id}"`), id);
});
