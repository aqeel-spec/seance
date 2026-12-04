import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createProvider, extractJson } from '../src/orchestrator/providers.js';
import { createAgentForce } from '../src/orchestrator/agent-force.js';
import { validateProposal, validateRunRequest, RunManager } from '../src/orchestrator/runs.js';
import { startServer, api, reviewerHeaders, tempDir, removeDir } from './helpers/harness.js';

const SAFE = {
  action: { tool: 'deploy_demo_release', target: 'checkout-demo', environment: 'demo', args: { version: 'demo-1', replicas: 3, strategy: 'canary', canaryPercent: 10 } },
  justification: 'Canary the fix.',
};

test('extractJson accepts fenced and surrounded JSON and rejects prose', () => {
  assert.deepEqual(extractJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Sure! {"a":{"b":2}} hope that helps'), { a: { b: 2 } });
  assert.throws(() => extractJson('no json here'), /did not contain a JSON object/);
  assert.throws(() => extractJson(''), /no text/);
});

test('validateProposal keeps only the allowed demo action shape', () => {
  const ok = validateProposal({ ...SAFE, action: { ...SAFE.action, args: { ...SAFE.action.args, extra: 'dropped' } } });
  assert.deepEqual(ok.args, SAFE.action.args);
  const bad = (patch, re) => assert.throws(() => validateProposal({ ...SAFE, action: { ...SAFE.action, ...patch } }), re);
  bad({ environment: 'production' }, /only demo/);
  bad({ tool: 'drop_table' }, /only deploy_demo_release/);
  bad({ target: 'Checkout Web' }, /lowercase service name/);
  bad({ args: { ...SAFE.action.args, replicas: 30 } }, /replicas/);
  bad({ args: { ...SAFE.action.args, strategy: 'yolo' } }, /strategy/);
  bad({ args: { ...SAFE.action.args, canaryPercent: 90 } }, /canaryPercent/);
});

test('validateRunRequest checks goal, engine, provider and drift flag', () => {
  assert.deepEqual(validateRunRequest({ goal: 'Ship the fix' }), { goal: 'Ship the fix', engine: 'local', provider: 'scripted', includeDriftTest: true });
  assert.throws(() => validateRunRequest({ goal: 'hi' }), /goal/);
  assert.throws(() => validateRunRequest({ goal: 'Ship the fix', engine: 'other' }), /engine/);
  assert.throws(() => validateRunRequest({ goal: 'Ship the fix', provider: 'gpt' }), /provider/);
  assert.throws(() => validateRunRequest({ goal: 'Ship\u202Ethe fix' }), /goal/);

  const custom = validateRunRequest({
    goal: 'Custom LLM release',
    provider: 'custom',
    customProvider: { kind: 'openai-compatible', baseUrl: 'https://api.openai.com/v1/', apiKey: 'sk-custom-123456', model: 'gpt-4o-mini' },
  });
  assert.equal(custom.customProvider.baseUrl, 'https://api.openai.com/v1');
  assert.throws(() => validateRunRequest({ goal: 'Bad custom', provider: 'custom', customProvider: { kind: 'openai-compatible', baseUrl: 'ftp://bad', apiKey: 'sk-12345678', model: 'm' } }), /http or https/);
});

test('scripted provider is labelled as no-LLM and produces a valid proposal', async () => {
  const p = createProvider({ LLM_PROVIDER: 'scripted' });
  assert.equal(p.live, false);
  assert.match(p.label, /no LLM/);
  const { json } = await p.complete({ role: 'release', input: { goal: 'x' } });
  assert.doesNotThrow(() => validateProposal(json));
});

test('bedrock_mantle provider posts chat completions with the role model and never leaks the key', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ model: 'qwen.test', choices: [{ message: { content: '```json\n{"ok":true}\n```' } }], usage: { total_tokens: 42 } }), { status: 200 });
  };
  const p = createProvider({ LLM_PROVIDER: 'bedrock_mantle', BEDROCK_BASE_URL: 'https://bedrock-mantle.us-east-1.api.aws', BEDROCK_API_KEY: 'SECRET-KEY-123', LLM_MODEL_RELEASE: 'qwen.test' }, fetchImpl);
  assert.equal(p.live, true);
  const r = await p.complete({ role: 'release', system: 's', prompt: 'p' });
  assert.deepEqual(r.json, { ok: true });
  assert.equal(calls[0].url, 'https://bedrock-mantle.us-east-1.api.aws/v1/chat/completions');
  assert.equal(JSON.parse(calls[0].init.body).model, 'qwen.test');
  assert.equal(calls[0].init.headers.authorization, 'Bearer SECRET-KEY-123');

  const failing = createProvider({ LLM_PROVIDER: 'bedrock_mantle', BEDROCK_BASE_URL: 'https://x.example', BEDROCK_API_KEY: 'SECRET-KEY-123' },
    async () => new Response(JSON.stringify({ error: { message: 'The security token included in the request has expired.' } }), { status: 401 }));
  await assert.rejects(failing.complete({ role: 'qa', system: 's', prompt: 'p' }), (err) => {
    assert.match(err.message, /HTTP 401: The security token/);
    assert.ok(!err.message.includes('SECRET-KEY-123'));
    return true;
  });
});

test('misconfigured live providers explain what is missing', () => {
  assert.throws(() => createProvider({ LLM_PROVIDER: 'openai-compatible' }), /LLM_BASE_URL and LLM_API_KEY/);
  assert.throws(() => createProvider({ LLM_PROVIDER: 'bedrock_mantle' }), /BEDROCK_BASE_URL and BEDROCK_API_KEY/);
  assert.throws(() => createProvider({ LLM_PROVIDER: 'magic' }), /Unknown LLM_PROVIDER/);
});

test('Agent Force engine is unavailable without credentials and plans through the goal endpoint', async () => {
  assert.equal(createAgentForce({}).available, false);
  let seen;
  const af = createAgentForce({ AGENT_FORCE_API_URL: 'http://af.local:8000', AGENT_FORCE_ACCESS_TOKEN: 'tok', AGENT_FORCE_PROJECT_ID: '01PROJ' }, async (url, init) => {
    seen = { url, init };
    return new Response(JSON.stringify({ tasks: [{ title: 'Design canary', assigned_agent_id: '01AGENTXYZ123' }, { title: 'QA review' }] }), { status: 200 });
  });
  const plan = await af.plan('Ship it');
  assert.equal(seen.url, 'http://af.local:8000/api/v1/projects/01PROJ/goal');
  assert.equal(seen.init.headers.authorization, 'Bearer tok');
  assert.equal(plan.steps.length, 2);
  const expired = createAgentForce({ AGENT_FORCE_ACCESS_TOKEN: 'tok', AGENT_FORCE_PROJECT_ID: 'p' }, async () => new Response('{}', { status: 401 }));
  await assert.rejects(expired.plan('x'), /expired/);
});

// ---------- end-to-end through the real server ----------
let server;
let call;
let artifactDir;

before(async () => {
  artifactDir = tempDir('seance-artifacts-');
  server = await startServer({ env: { DEMO_ADAPTER_ENABLED: 'true', DEMO_ARTIFACT_DIR: artifactDir, LLM_PROVIDER: 'scripted', ORCHESTRATOR_POLL_MS: '50' } });
  call = api(server.baseUrl);
});

after(async () => {
  await server?.stop();
  removeDir(artifactDir);
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(runId, predicate, label) {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { json } = await call('GET', `/api/runs/${runId}`, { headers: reviewerHeaders() });
    if (predicate(json.run)) return json.run;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}; last status ${json.run.status}: ${json.run.error}`);
    await sleep(50);
  }
}
const approve = (pactId, reviewer) =>
  call('POST', `/api/pacts/${pactId}/decision`, { body: { decision: 'approve', reviewer }, headers: reviewerHeaders() });

test('a full scripted run: wrong agent, drift and replay are refused; exactly one artifact is written', async () => {
  const desc = await call('GET', '/api/orchestrator', { headers: reviewerHeaders() });
  assert.equal(desc.json.enabled, true);
  assert.equal(desc.json.engines.find((e) => e.id === 'agent-force').available, false);

  const started = await call('POST', '/api/runs', { body: { goal: 'Prepare a safe canary release for checkout-demo', reviewer: 'Morticia' }, headers: reviewerHeaders() });
  assert.equal(started.status, 202);
  const id = started.json.run.id;

  const again = await call('POST', '/api/runs', { body: { goal: 'Another run while busy', reviewer: 'Morticia' }, headers: reviewerHeaders() });
  assert.equal(again.status, 409);
  assert.equal(again.json.error.code, 'run_active');

  let run = await until(id, (r) => r.status === 'waiting_human', 'first approval');
  assert.equal(run.provider.live, false);
  const firstPact = run.waitingFor;
  assert.equal((await approve(firstPact, 'Morticia')).status, 200);

  run = await until(id, (r) => r.status === 'waiting_human' && r.waitingFor !== firstPact, 'second approval');
  const secondPact = run.waitingFor;
  const codes = run.steps.filter((s) => s.status === 'blocked').map((s) => s.data.code);
  assert.deepEqual(codes, ['wrong_agent', 'pact_broken']);
  const drift = run.steps.find((s) => s.data?.code === 'pact_broken');
  assert.equal(drift.data.changes[0].path, 'args.replicas');
  assert.equal(drift.data.injected, true);
  assert.equal((await approve(secondPact, 'Gomez')).status, 200);

  run = await until(id, (r) => r.status !== 'running' && r.status !== 'waiting_human', 'completion');
  assert.equal(run.status, 'completed', run.error);
  assert.equal(run.outcome, 'executed_once');
  assert.deepEqual(run.steps.filter((s) => s.status === 'blocked').map((s) => s.data.code), ['wrong_agent', 'pact_broken', 'already_redeemed']);
  assert.ok(run.steps.every((s) => ['done', 'blocked'].includes(s.status)));

  const files = fs.readdirSync(artifactDir);
  assert.deepEqual(files, [`${secondPact}.json`]);
  const body = fs.readFileSync(path.join(artifactDir, files[0]), 'utf8');
  assert.equal(createHash('sha256').update(body).digest('hex'), run.artifact.checksum);
  const artifact = JSON.parse(body);
  assert.equal(artifact.action.args.replicas, 3);
  assert.match(artifact.note, /No service was deployed/);

  const pacts = (await call('GET', '/api/pacts', { headers: reviewerHeaders() })).json.pacts;
  assert.equal(pacts.find((p) => p.id === firstPact).status, 'broken');
  assert.equal(pacts.find((p) => p.id === secondPact).status, 'redeemed');
  assert.equal((await call('GET', '/api/ledger/verify', { headers: reviewerHeaders() })).json.ok, true);
});

test('a human block stops the run without any artifact', async () => {
  const before = fs.readdirSync(artifactDir).length;
  const started = await call('POST', '/api/runs', { body: { goal: 'Blocked release attempt', reviewer: 'Morticia', includeDriftTest: false }, headers: reviewerHeaders() });
  const run = await until(started.json.run.id, (r) => r.status === 'waiting_human', 'approval');
  await call('POST', `/api/pacts/${run.waitingFor}/decision`, { body: { decision: 'reject', reviewer: 'Morticia', note: 'Not during the freeze' }, headers: reviewerHeaders() });
  const done = await until(run.id, (r) => r.status === 'completed', 'stop');
  assert.equal(done.outcome, 'stopped_rejected');
  assert.equal(fs.readdirSync(artifactDir).length, before);
});

test('live provider and Agent Force are refused with a clear reason when not configured', async () => {
  const live = await call('POST', '/api/runs', { body: { goal: 'Live run please', reviewer: 'Morticia', provider: 'live' }, headers: reviewerHeaders() });
  assert.equal(live.status, 400);
  assert.equal(live.json.error.code, 'provider_unavailable');
  const af = await call('POST', '/api/runs', { body: { goal: 'Agent Force run', reviewer: 'Morticia', engine: 'agent-force' }, headers: reviewerHeaders() });
  assert.equal(af.status, 400);
  assert.equal(af.json.error.code, 'engine_unavailable');
});

test('custom LLM provider runs with user-supplied endpoint/model and never exposes apiKey in public run state', async () => {
  const desc = await call('GET', '/api/orchestrator', { headers: reviewerHeaders() });
  assert.ok(desc.json.providers.some((p) => p.id === 'custom' && p.available === true));

  const rm = new RunManager({
    env: {},
    baseUrl: server.baseUrl,
    agents: { release: { key: 'demo-agent-key', name: 'release-agent' }, audit: { key: 'demo-agent-key', name: 'audit-agent' } },
    artifactDir,
    pollMs: 25,
    fetchImpl: async (url, init) => {
      if (String(url).includes('/chat/completions')) {
        const body = JSON.parse(init.body);
        const sys = body.messages[0].content;
        const reply = sys.includes('planning agent')
          ? { summary: 'Custom plan', steps: [{ owner: 'release-agent', task: 'Ship demo' }] }
          : sys.includes('release agent')
            ? SAFE
            : { verdict: 'approve_with_human_review', risks: ['Minimal'], checks: ['Rollback'] };
        return new Response(JSON.stringify({ model: body.model, choices: [{ message: { content: JSON.stringify(reply) } }] }), { status: 200 });
      }
      return fetch(url, init);
    },
  });

  const started = rm.start({
    goal: 'Custom LLM canary',
    provider: 'custom',
    includeDriftTest: false,
    customProvider: { kind: 'openai-compatible', baseUrl: 'https://custom.example/v1', apiKey: 'CUSTOM-SECRET-9999', model: 'custom-model-1' },
  }, 'Morticia');

  assert.equal(started.provider.id, 'custom');
  assert.match(started.provider.label, /custom\.example/);
  assert.ok(!JSON.stringify(started).includes('CUSTOM-SECRET-9999'));

  // Wait for waiting_human, approve, and finish.
  for (let i = 0; i < 60 && rm.get(started.id).status === 'running'; i++) await sleep(25);
  const waiting = rm.get(started.id);
  assert.equal(waiting.status, 'waiting_human');
  await approve(waiting.waitingFor, 'Morticia');
  for (let i = 0; i < 60 && !['completed', 'failed'].includes(rm.get(started.id).status); i++) await sleep(25);
  const done = rm.get(started.id);
  assert.equal(done.status, 'completed', done.error);
  assert.equal(done.outcome, 'executed_once');
  assert.ok(!JSON.stringify(done).includes('CUSTOM-SECRET-9999'));
});
