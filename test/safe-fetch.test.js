import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { isBlockedAddress, createGuardedFetch } from '../src/orchestrator/safe-fetch.js';
import { validateCustomProvider, validateRunRequest } from '../src/orchestrator/runs.js';
import { startServer, api, agentHeaders, DEPLOY } from './helpers/harness.js';

test('private, loopback, link-local, metadata and reserved addresses are blocked', () => {
  const blocked = [
    '127.0.0.1', '127.1.2.3', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.0.2.10', '198.18.0.1',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', 'fec0::1', '2001:db8::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:169.254.169.254', '::ffff:a00:1', '64:ff9b::7f00:1', '2002:7f00:1::1',
  ];
  for (const a of blocked) assert.equal(isBlockedAddress(a), true, `${a} should be blocked`);
  for (const a of ['8.8.8.8', '1.1.1.1', '54.12.9.200', '172.32.0.1', '100.63.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    assert.equal(isBlockedAddress(a), false, `${a} should be allowed`);
  }
  assert.equal(isBlockedAddress('not-an-ip'), true);
  assert.equal(isBlockedAddress('::1::2'), true);
});

test('guarded fetch refuses plain http, credentials, localhost and private IP literals before connecting', async () => {
  const f = createGuardedFetch();
  await assert.rejects(f('http://example.com/v1'), /Only https/);
  await assert.rejects(f('https://user:pw@example.com/v1'), /Credentials/);
  await assert.rejects(f('https://localhost/v1'), /localhost/);
  await assert.rejects(f('https://app.localhost/v1'), /localhost/);
  await assert.rejects(f('https://169.254.169.254/latest/meta-data'), /private or reserved/);
  await assert.rejects(f('https://[::1]/v1'), /private or reserved/);
  await assert.rejects(f('https://10.0.0.8:8443/v1'), /private or reserved/);
  await assert.rejects(f('not a url'), /valid URL/);
});

test('a hostname that resolves to a private address is refused at connect time (DNS rebinding)', async () => {
  const f = createGuardedFetch({ lookup: (host, opts, cb) => cb(null, [{ address: '169.254.169.254', family: 4 }]) });
  await assert.rejects(f('https://innocent.example/v1/chat/completions', { method: 'POST' }), /resolves to a private or reserved address/);
  const mixed = createGuardedFetch({ lookup: (host, opts, cb) => cb(null, [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]) });
  await assert.rejects(mixed('https://mixed.example/'), /resolves to a private or reserved address/);
});

let target;
let targetPort;
let hits = [];
before(async () => {
  target = http.createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/redirect') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
      return res.end('moved');
    }
    if (req.url === '/big') return res.end('x'.repeat(2_000_000));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, auth: req.headers.authorization }));
  });
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
  targetPort = target.address().port;
});
after(() => target?.close());

test('redirects are never followed and oversized responses are cut off', async () => {
  const f = createGuardedFetch({ allowPrivate: true, allowHttp: true, maxBytes: 100_000 });
  const redirected = await f(`http://127.0.0.1:${targetPort}/redirect`, { method: 'POST', body: '{}' });
  assert.equal(redirected.status, 302);
  assert.equal(redirected.ok, false);
  assert.ok(!hits.includes('/latest/meta-data/'), 'the redirect target must never be requested');
  await assert.rejects(f(`http://127.0.0.1:${targetPort}/big`), /too large/);
  const ok = await f(`http://127.0.0.1:${targetPort}/v1`, { method: 'POST', headers: { authorization: 'Bearer k' }, body: '{}' });
  assert.equal(ok.ok, true);
  assert.equal((await ok.json()).auth, 'Bearer k');
});

test('the Custom LLM validator accepts public https endpoints only', () => {
  const base = { kind: 'openai-compatible', apiKey: 'sk-12345678', model: 'gpt-x' };
  assert.equal(validateCustomProvider({ ...base, baseUrl: 'https://api.openai.com/v1/' }).baseUrl, 'https://api.openai.com/v1');
  for (const baseUrl of [
    'http://api.openai.com/v1', 'https://localhost/v1', 'https://127.0.0.1/v1', 'https://169.254.169.254/latest',
    'https://[::1]/v1', 'https://192.168.0.10/v1', 'https://user:pw@api.openai.com/v1', 'https://[::ffff:7f00:1]/v1',
  ]) {
    assert.throws(() => validateCustomProvider({ ...base, baseUrl }), { code: 'invalid_input' }, baseUrl);
  }
  assert.equal(validateCustomProvider({ ...base, baseUrl: 'http://127.0.0.1:9000/v1' }, { allowPrivate: true }).baseUrl, 'http://127.0.0.1:9000/v1');
  assert.throws(() => validateRunRequest({ goal: 'Custom run to metadata', provider: 'custom', customProvider: { ...base, baseUrl: 'https://169.254.169.254/latest' } }), /public internet address/);
});

test('behind a proxy only the LAST X-Forwarded-For entry is trusted, so forged entries cannot dodge limits', async () => {
  const s = await startServer({ env: { SEANCE_TRUST_PROXY: 'true', SEANCE_WRITE_LIMIT: '3' } });
  try {
    const call = api(s.baseUrl);
    const post = (xff) => call('POST', '/api/pacts', { body: DEPLOY, headers: { ...agentHeaders(), 'x-forwarded-for': xff } });
    for (let i = 0; i < 3; i++) assert.equal((await post('198.51.100.1')).status, 201);
    assert.equal((await post('198.51.100.1')).status, 429, 'the same visitor is limited');
    assert.equal((await post('6.6.6.6, 198.51.100.1')).status, 429, 'a forged leading address must not earn a new allowance');
    assert.equal((await post('7.7.7.7, 8.8.8.8, 198.51.100.1')).status, 429);
    assert.equal((await post('198.51.100.2')).status, 201, 'a different visitor is not affected');
  } finally {
    await s.stop();
  }
});

test('a visitor cannot make the server call the metadata address through /api/runs', async () => {
  const s = await startServer({ env: { DEMO_ADAPTER_ENABLED: 'true' } });
  try {
    const call = api(s.baseUrl);
    const headers = { 'x-seance-reviewer-key': 'demo-reviewer-key' };
    const run = (baseUrl) => call('POST', '/api/runs', {
      headers,
      body: { goal: 'Prepare a safe canary release', reviewer: 'Morticia', provider: 'custom', customProvider: { kind: 'openai-compatible', baseUrl, apiKey: 'sk-12345678', model: 'm1' } },
    });
    for (const url of ['https://169.254.169.254/latest/meta-data', 'http://127.0.0.1:6661/v1', 'https://localhost/v1', 'https://[::1]/v1']) {
      const r = await run(url);
      assert.equal(r.status, 400, `${url} -> ${r.status}`);
      assert.equal(r.json.error.code, 'invalid_input');
    }
  } finally {
    await s.stop();
  }
});

test('runs that use the server’s own model key are capped per hour; scripted runs are not', async () => {
  const { RunManager } = await import('../src/orchestrator/runs.js');
  const reply = async () => new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"s","steps":[{"owner":"o","task":"t"}]}' } }] }), { status: 200 });
  const rm = new RunManager({
    env: { LLM_PROVIDER: 'bedrock_mantle', BEDROCK_BASE_URL: 'https://bedrock.example', BEDROCK_API_KEY: 'key-for-quota-test', ORCHESTRATOR_LIVE_RUNS_PER_HOUR: '2' },
    baseUrl: 'http://127.0.0.1:1',
    agents: null,
    artifactDir: '.scratch/quota',
    fetchImpl: reply,
    pollMs: 10,
  });
  const settle = async () => {
    for (let i = 0; i < 200 && rm.list().some((r) => ['running', 'waiting_human'].includes(r.status)); i++) await new Promise((r) => setTimeout(r, 25));
  };
  const goal = 'Prepare a safe canary release';
  rm.start({ goal, provider: 'live' }, 'Morticia');
  await settle();
  rm.start({ goal, provider: 'live' }, 'Morticia');
  await settle();
  assert.throws(() => rm.start({ goal, provider: 'live' }, 'Morticia'), { code: 'live_quota', status: 429 });
  assert.doesNotThrow(() => rm.start({ goal, provider: 'scripted' }, 'Morticia'), 'scripted runs spend nothing and are not capped');
  await settle();
});
