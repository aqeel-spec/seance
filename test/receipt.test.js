import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, runToExit, api, agentHeaders, reviewerHeaders, DEPLOY, tempDir, removeDir } from './helpers/harness.js';

let server;
let call;
let dir;
let redeemed;
let broken;

const action = ({ justification, ...a }) => a;
const write = (name, value) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2));
  return file;
};
const verify = (...args) => runToExit(['scripts/verify-receipt.js', ...args]);

before(async () => {
  server = await startServer();
  call = api(server.baseUrl);
  dir = tempDir('seance-receipt-');

  // One pact redeemed exactly, one voided by a changed argument.
  const make = async () => (await call('POST', '/api/pacts', { body: DEPLOY, headers: agentHeaders() })).json.pact;
  const ok = await make();
  await call('POST', `/api/pacts/${ok.id}/decision`, { body: { decision: 'approve', reviewer: 'Morticia' }, headers: reviewerHeaders() });
  await call('POST', `/api/pacts/${ok.id}/redeem`, { body: action(DEPLOY), headers: agentHeaders() });
  redeemed = ok.id;

  const bad = await make();
  await call('POST', `/api/pacts/${bad.id}/decision`, { body: { decision: 'approve', reviewer: 'Morticia' }, headers: reviewerHeaders() });
  await call('POST', `/api/pacts/${bad.id}/redeem`, { body: { ...action(DEPLOY), args: { ...DEPLOY.args, replicas: 30 } }, headers: agentHeaders() });
  broken = bad.id;
});

after(async () => {
  await server?.stop();
  removeDir(dir);
});

test('a receipt carries the pact summary and the ledger slice but never the raw arguments', async () => {
  const r = await call('GET', `/api/pacts/${redeemed}/receipt`, { headers: reviewerHeaders() });
  assert.equal(r.status, 200);
  assert.equal(r.json.kind, 'seance-pact-receipt');
  assert.equal(r.json.pact.status, 'redeemed');
  assert.equal(r.json.pact.approvals[0].reviewer, 'Morticia');
  assert.equal(r.json.chain.events[0].type, 'pact.requested');
  assert.ok(!JSON.stringify(r.json).includes('"replicas"'), 'raw args must not appear in a receipt');
  assert.equal((await call('GET', `/api/pacts/${redeemed}/receipt`)).status, 401);
  assert.equal((await call('GET', '/api/pacts/pact_00000000-0000-0000-0000-000000000000/receipt', { headers: reviewerHeaders() })).status, 404);
});

test('a genuine receipt verifies offline, and proves the exact action it covers', async () => {
  const receipt = (await call('GET', `/api/pacts/${redeemed}/receipt`, { headers: reviewerHeaders() })).json;
  const file = write('ok.json', receipt);
  const plain = await verify(file);
  assert.equal(plain.code, 0, plain.stdout + plain.stderr);
  assert.match(plain.stdout, /Receipt VALID/);
  assert.match(plain.stdout, /Redeemed exactly once/);

  const exact = await verify(file, '--action', write('exact.json', action(DEPLOY)));
  assert.equal(exact.code, 0, exact.stdout);
  assert.match(exact.stdout, /Supplied action matches the approved action hash/);

  const other = await verify(file, '--action', write('other.json', { ...action(DEPLOY), args: { ...DEPLOY.args, replicas: 30 } }));
  assert.equal(other.code, 1);
  assert.match(other.stdout, /Receipt INVALID/);

  const pinned = await verify(file, '--head', receipt.chain.headHash);
  assert.equal(pinned.code, 0);
  assert.equal((await verify(file, '--head', 'f'.repeat(64))).code, 1);
});

test('an edited receipt is rejected, whichever field is changed', async () => {
  const fresh = () => structuredClone(JSON.parse(fs.readFileSync(path.join(dir, 'ok.json'), 'utf8')));

  const actor = fresh();
  actor.chain.events.find((e) => e.type === 'pact.signed').actor = 'Someone Else';
  const a = await verify(write('actor.json', actor));
  assert.equal(a.code, 1);
  assert.match(a.stdout, /content was altered/);

  const dropped = fresh();
  dropped.chain.events.splice(1, 1);
  const d = await verify(write('dropped.json', dropped));
  assert.equal(d.code, 1);
  assert.match(d.stdout, /sequence gap|does not link/);

  const hash = fresh();
  hash.pact.actionHash = 'a'.repeat(64);
  const h = await verify(write('hash.json', hash));
  assert.equal(h.code, 1);

  const garbage = await verify(write('garbage.json', '{"hello":1}'));
  assert.equal(garbage.code, 2);
});

test('a receipt for a voided pact proves the pact was broken by a different action', async () => {
  const r = (await call('GET', `/api/pacts/${broken}/receipt`, { headers: reviewerHeaders() })).json;
  assert.equal(r.pact.status, 'broken');
  const v = await verify(write('broken.json', r));
  assert.equal(v.code, 0, v.stdout);
  assert.match(v.stdout, /voided by a different action/);
  assert.match(v.stdout, /changed args\.replicas/);
});
