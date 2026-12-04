import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../src/core/store.js';
import { loadPolicy } from '../src/core/policy.js';
import { Seance } from '../src/core/seance.js';
import { SeanceClient } from '../src/client.js';
import { POLICY_FILE, DEPLOY, tempDir, removeDir } from './helpers/harness.js';

const MINUTE = 60_000;
const policy = loadPolicy(POLICY_FILE);

let dir;
let file;
let now;
let changes;
let gate;

const make = () => new Seance({ store: new Store(file), policy, clock: () => new Date(now), onChange: () => changes++ });
const advance = (minutes) => (now += minutes * MINUTE);
const gateError = (status, code) => (err) => {
  assert.equal(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
  assert.equal(err.status, status);
  return true;
};
const action = ({ justification, ...a }) => structuredClone(a);
const ledgerTypes = (pactId) => gate.ledger({ limit: 500 }).events.reverse().filter((e) => !pactId || e.pactId === pactId).map((e) => e.type);

const DROP = {
  tool: 'drop_table',
  target: 'orders_archive_2019',
  environment: 'production',
  args: { table: 'orders_archive_2019', cascade: true },
  justification: 'Free storage after export.',
};

beforeEach(() => {
  dir = tempDir();
  file = path.join(dir, 'seance.json');
  now = Date.parse('2026-10-31T12:00:00.000Z');
  changes = 0;
  gate = make();
});

afterEach(() => removeDir(dir));

test('requestPact creates a pending high-risk pact and persists it', () => {
  const pact = gate.requestPact(structuredClone(DEPLOY), 'kiro-agent');
  assert.match(pact.id, /^pact_[0-9a-f-]{36}$/);
  assert.equal(pact.status, 'pending');
  assert.equal(pact.risk, 'high');
  assert.equal(pact.approvalsRequired, 1);
  assert.match(pact.actionHash, /^[0-9a-f]{64}$/);
  assert.ok(pact.ruleIds.includes('deploy'));
  assert.ok(pact.riskReasons.includes('Changes what is running for users'));
  assert.equal(pact.expiresAt, new Date(now + 60 * MINUTE).toISOString());
  assert.equal(changes, 1);

  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.pacts.length, 1);
  assert.equal(onDisk.ledger[0].type, 'pact.requested');

  // A fresh gate over the same file sees the same state.
  assert.equal(make().getPact(pact.id).status, 'pending');
});

test('requestPact validates input and names the field', () => {
  assert.throws(() => gate.requestPact({ ...DEPLOY, justification: '' }, 'kiro-agent'), (err) => err.code === 'invalid_input' && err.details.field === 'justification');
  assert.throws(() => gate.requestPact({ ...DEPLOY, args: [] }, 'kiro-agent'), (err) => err.details.field === 'args');
  assert.throws(() => gate.requestPact({ ...DEPLOY, tool: 'rm -rf /' }, 'kiro-agent'), (err) => err.details.field === 'tool');
  assert.throws(() => gate.requestPact({ ...DEPLOY, args: { blob: 'x'.repeat(33 * 1024) } }, 'kiro-agent'), (err) => err.details.field === 'args');
  assert.throws(() => gate.requestPact(structuredClone(DEPLOY), '<script>'), (err) => err.details.field === 'agent');
});

test('low-risk read is sealed by policy immediately', () => {
  const pact = gate.requestPact({ tool: 'read_logs', target: 'payments-api', environment: 'production', args: {}, justification: 'Look at errors' }, 'kiro-agent');
  assert.equal(pact.risk, 'low');
  assert.equal(pact.status, 'approved');
  assert.equal(pact.approvedAt, new Date(now).toISOString());
  assert.equal(pact.expiresAt, new Date(now + 15 * MINUTE).toISOString());
  const sealed = gate.ledger().events.find((e) => e.type === 'pact.sealed');
  assert.equal(sealed.actor, 'policy');
  assert.deepEqual(ledgerTypes(pact.id), ['pact.requested', 'pact.sealed']);
});

test('the requesting agent cannot approve its own pact (case-insensitive)', () => {
  const pact = gate.requestPact(structuredClone(DEPLOY), 'kiro-agent');
  assert.throws(() => gate.decide(pact.id, { decision: 'approve', reviewer: 'Kiro-Agent' }), gateError(403, 'self_approval'));
  assert.throws(() => gate.decide(pact.id, { decision: 'approve', reviewer: '  KIRO-AGENT ' }), gateError(403, 'self_approval'));
  assert.equal(gate.getPact(pact.id).status, 'pending');
});

test('critical pact needs two distinct reviewers; the same reviewer cannot count twice', () => {
  const pact = gate.requestPact(structuredClone(DROP), 'kiro-agent');
  assert.equal(pact.risk, 'critical');
  assert.equal(pact.approvalsRequired, 2);

  const one = gate.decide(pact.id, { decision: 'approve', reviewer: 'Gomez' });
  assert.equal(one.status, 'pending');
  assert.equal(one.approvals.length, 1);
  assert.equal(one.approvals[0].actionHash, pact.actionHash);

  assert.throws(() => gate.decide(pact.id, { decision: 'approve', reviewer: 'gomez' }), gateError(409, 'duplicate_reviewer'));
  assert.throws(() => gate.decide(pact.id, { decision: 'approve', reviewer: ' GOMEZ ' }), gateError(409, 'duplicate_reviewer'));

  advance(1);
  const two = gate.decide(pact.id, { decision: 'approve', reviewer: 'Wednesday' });
  assert.equal(two.status, 'approved');
  assert.deepEqual(two.approvals.map((a) => a.reviewer), ['Gomez', 'Wednesday']);
  assert.equal(two.expiresAt, new Date(now + 15 * MINUTE).toISOString());
  assert.deepEqual(ledgerTypes(pact.id), ['pact.requested', 'pact.signed', 'pact.signed', 'pact.sealed']);

  assert.throws(() => gate.decide(pact.id, { decision: 'approve', reviewer: 'Morticia' }), gateError(409, 'not_pending'));
});

test('rejection needs a note of at least 3 characters', () => {
  const pact = gate.requestPact(structuredClone(DEPLOY), 'kiro-agent');
  assert.throws(() => gate.decide(pact.id, { decision: 'reject', reviewer: 'Gomez' }), gateError(400, 'invalid_input'));
  assert.throws(() => gate.decide(pact.id, { decision: 'reject', reviewer: 'Gomez', note: '  no ' }), gateError(400, 'invalid_input'));
  assert.throws(() => gate.decide(pact.id, { decision: 'maybe', reviewer: 'Gomez' }), gateError(400, 'invalid_input'));
  const rejected = gate.decide(pact.id, { decision: 'reject', reviewer: 'Gomez', note: 'not on a Friday' });
  assert.equal(rejected.status, 'rejected');
  assert.deepEqual(rejected.rejection, { reviewer: 'Gomez', note: 'not on a Friday', at: new Date(now).toISOString() });
  assert.throws(() => gate.redeem(pact.id, action(DEPLOY), 'kiro-agent'), gateError(409, 'pact_rejected'));
});

test('redeem succeeds with the same action in a different key order, then replay fails', () => {
  const pact = gate.requestPact(structuredClone(DEPLOY), 'kiro-agent');
  gate.decide(pact.id, { decision: 'approve', reviewer: 'Gomez' });
  const reordered = { args: { replicas: 3, version: '1' }, environment: 'production', target: 'checkout-web', tool: 'deploy_service' };
  const redeemed = gate.redeem(pact.id, reordered, 'Kiro-Agent');
  assert.equal(redeemed.status, 'redeemed');
  assert.ok(redeemed.redeemedAt);
  assert.deepEqual(ledgerTypes(pact.id), ['pact.requested', 'pact.signed', 'pact.sealed', 'pact.redeemed']);

  assert.throws(() => gate.redeem(pact.id, reordered, 'kiro-agent'), gateError(409, 'already_redeemed'));
  assert.ok(gate.verifyLedger().ok);
});

test('a changed argument breaks the pact permanently and reports the change', () => {
  const pact = gate.requestPact(structuredClone(DEPLOY), 'kiro-agent');
  gate.decide(pact.id, { decision: 'approve', reviewer: 'Gomez' });
  const tampered = action(DEPLOY);
  tampered.args.replicas = 30;
  assert.throws(
    () => gate.redeem(pact.id, tampered, 'kiro-agent'),
    (err) => {
      gateError(409, 'pact_broken')(err);
      assert.deepEqual(err.details.changes, [{ path: 'args.replicas', change: 'changed', before: 3, after: 30 }]);
      return true;
    },
  );
  const broken = gate.getPact(pact.id);
  assert.equal(broken.status, 'broken');
  assert.deepEqual(broken.breach.changes.map((c) => c.path), ['args.replicas']);
  // Even the original action can no longer redeem it.
  assert.throws(() => gate.redeem(pact.id, action(DEPLOY), 'kiro-agent'), gateError(409, 'pact_broken'));

  const ev = gate.ledger().events.find((e) => e.type === 'pact.broken');
  assert.deepEqual(Object.keys(ev.data).sort(), ['approvedHash', 'attemptedHash', 'changedPaths']);
  assert.deepEqual(ev.data.changedPaths, ['args.replicas']);
  assert.equal(ev.data.approvedHash, pact.actionHash);
  assert.notEqual(ev.data.attemptedHash, pact.actionHash);
});

test('changing tool, target or environment also breaks the pact', () => {
  for (const [field, value] of [['tool', 'deploy_everything'], ['target', 'billing-web'], ['environment', 'prod-eu']]) {
    const pact = gate.requestPact(structuredClone(DEPLOY), 'kiro-agent');
    gate.decide(pact.id, { decision: 'approve', reviewer: 'Gomez' });
    assert.throws(() => gate.redeem(pact.id, { ...action(DEPLOY), [field]: value }, 'kiro-agent'), (err) => {
      gateError(409, 'pact_broken')(err);
      assert.deepEqual(err.details.changes.map((c) => c.path), [field]);
      return true;
    });
  }
});

test('only the requesting agent can redeem', () => {
  const pact = gate.requestPact(structuredClone(DEPLOY), 'kiro-agent');
  gate.decide(pact.id, { decision: 'approve', reviewer: 'Gomez' });
  assert.throws(() => gate.redeem(pact.id, action(DEPLOY), 'support-bot'), gateError(403, 'wrong_agent'));
  assert.equal(gate.getPact(pact.id).status, 'approved');
});

test('redeeming a pending pact is refused with pact_pending', () => {
  const pact = gate.requestPact(structuredClone(DEPLOY), 'kiro-agent');
  assert.throws(() => gate.redeem(pact.id, action(DEPLOY), 'kiro-agent'), gateError(409, 'pact_pending'));
  assert.equal(gate.getPact(pact.id).status, 'pending');
});

test('unknown pact id is not_found', () => {
  assert.throws(() => gate.getPact('pact_00000000-0000-0000-0000-000000000000'), gateError(404, 'not_found'));
});

test('pending pact expires after pendingTtlMinutes', () => {
  const pact = gate.requestPact(structuredClone(DEPLOY), 'kiro-agent');
  advance(59);
  assert.equal(gate.getPact(pact.id).status, 'pending');
  advance(1);
  assert.equal(gate.getPact(pact.id).status, 'expired');
  const ev = gate.ledger().events.find((e) => e.type === 'pact.expired');
  assert.equal(ev.actor, 'system');
  assert.deepEqual(ev.data, { from: 'pending' });
  assert.throws(() => gate.decide(pact.id, { decision: 'approve', reviewer: 'Gomez' }), gateError(409, 'not_pending'));
});

test('approved pact expires after redeemTtlMinutes and can no longer be redeemed', () => {
  const pact = gate.requestPact(structuredClone(DEPLOY), 'kiro-agent');
  advance(30);
  gate.decide(pact.id, { decision: 'approve', reviewer: 'Gomez' });
  advance(16);
  assert.throws(() => gate.redeem(pact.id, action(DEPLOY), 'kiro-agent'), gateError(409, 'pact_expired'));
  const p = gate.getPact(pact.id);
  assert.equal(p.status, 'expired');
  assert.deepEqual(gate.ledger().events.find((e) => e.type === 'pact.expired').data, { from: 'approved' });
  assert.ok(gate.verifyLedger().ok);
});

test('the ledger never contains raw args values', () => {
  const SECRET = 'S3NTINEL-do-not-log-7f3a';
  const NUMBER = 987654321;
  const request = { ...structuredClone(DEPLOY), args: { version: SECRET, replicas: NUMBER } };
  const p1 = gate.requestPact(request, 'kiro-agent');
  gate.decide(p1.id, { decision: 'approve', reviewer: 'Gomez' });
  gate.redeem(p1.id, action(request), 'kiro-agent');

  const p2 = gate.requestPact(request, 'kiro-agent');
  gate.decide(p2.id, { decision: 'approve', reviewer: 'Gomez' });
  assert.throws(() => gate.redeem(p2.id, { ...action(request), args: { version: SECRET, replicas: 123456789 } }, 'kiro-agent'));

  const p3 = gate.requestPact({ tool: 'read_logs', target: 'x', environment: 'staging', args: { token: SECRET }, justification: 'read' }, 'kiro-agent');
  gate.redeem(p3.id, { tool: 'read_logs', target: 'x', environment: 'staging', args: { token: SECRET } }, 'kiro-agent');

  const p4 = gate.requestPact(request, 'kiro-agent');
  advance(61);
  gate.getPact(p4.id);

  const text = JSON.stringify(gate.ledger({ limit: 500 }).events);
  assert.ok(!text.includes(SECRET), 'secret string leaked into ledger');
  assert.ok(!text.includes(String(NUMBER)), 'arg number leaked into ledger');
  assert.ok(!text.includes('123456789'), 'attempted arg number leaked into ledger');
  assert.ok(gate.verifyLedger().ok);
});

test('store fails closed on a corrupt data file and does not overwrite it', () => {
  fs.writeFileSync(file, '{ this is not json');
  assert.throws(() => new Store(file), (err) => err.message.includes(file) && /Cannot read data file/.test(err.message));
  assert.equal(fs.readFileSync(file, 'utf8'), '{ this is not json');

  fs.writeFileSync(file, JSON.stringify({ version: 1, pacts: [] }));
  assert.throws(() => new Store(file), /missing "pacts" or "ledger"/);
});

test('store starts empty when no file exists and writes atomically', () => {
  const store = new Store(path.join(dir, 'nested', 'new.json'));
  assert.deepEqual(store.state, { version: 1, pacts: [], ledger: [] });
  store.save();
  assert.ok(fs.existsSync(path.join(dir, 'nested', 'new.json')));
  assert.ok(!fs.existsSync(path.join(dir, 'nested', 'new.json.tmp')));
});

// ---- regressions for docs/REVIEW.md findings ----

test('a mismatched redeem with an inherited key name breaks the pact instead of crashing (review M1)', () => {
  const pact = gate.requestPact(structuredClone(DEPLOY), 'kiro-agent');
  gate.decide(pact.id, { decision: 'approve', reviewer: 'Morticia' });
  const tampered = action(DEPLOY);
  tampered.args = { ...tampered.args, constructor: 'x', toString: 1 };
  assert.throws(() => gate.redeem(pact.id, tampered, 'kiro-agent'), gateError(409, 'pact_broken'));
  assert.equal(gate.getPact(pact.id).status, 'broken');
});

test('closed pacts do not count toward capacity (review M4)', () => {
  const small = new Seance({ store: new Store(file), policy, clock: () => new Date(now), maxPacts: 2 });
  const read = { tool: 'read_logs', target: 'api', environment: 'staging', args: {}, justification: 'look at logs' };
  for (let i = 0; i < 2; i++) {
    const p = small.requestPact(read, 'kiro-agent');
    small.redeem(p.id, action(read), 'kiro-agent');
  }
  assert.doesNotThrow(() => small.requestPact(read, 'kiro-agent'));
  small.requestPact(read, 'kiro-agent');
  assert.throws(() => small.requestPact(read, 'kiro-agent'), gateError(507, 'capacity'));
});

test('names differing only by whitespace or separators are one identity (review L1)', () => {
  const pact = gate.requestPact(structuredClone(DROP), 'kiro-agent');
  assert.throws(() => gate.decide(pact.id, { decision: 'approve', reviewer: 'kiro_agent' }), gateError(403, 'self_approval'));
  gate.decide(pact.id, { decision: 'approve', reviewer: 'Gomez Addams' });
  assert.throws(() => gate.decide(pact.id, { decision: 'approve', reviewer: 'Gomez   Addams' }), gateError(409, 'duplicate_reviewer'));
});

test('a reviewer who signed may still reject (review L2)', () => {
  const pact = gate.requestPact(structuredClone(DROP), 'kiro-agent');
  gate.decide(pact.id, { decision: 'approve', reviewer: 'Gomez' });
  const rejected = gate.decide(pact.id, { decision: 'reject', reviewer: 'Gomez', note: 'changed my mind' });
  assert.equal(rejected.status, 'rejected');
});

test('unsafe integers and invisible characters are refused (review L3, M7)', () => {
  const big = { ...structuredClone(DEPLOY), args: { amount: 2 ** 60 } };
  assert.throws(() => gate.requestPact(big, 'kiro-agent'), gateError(400, 'invalid_input'));
  const bidi = { ...structuredClone(DEPLOY), target: 'checkout\u202Ebew' };
  assert.throws(() => gate.requestPact(bidi, 'kiro-agent'), gateError(400, 'invalid_input'));
  const zw = { ...structuredClone(DEPLOY), args: { version: '1\u200B' } };
  assert.throws(() => gate.requestPact(zw, 'kiro-agent'), gateError(400, 'invalid_input'));
  const multiline = { ...structuredClone(DEPLOY), args: { body: 'line1\nline2\ttab' } };
  assert.doesNotThrow(() => gate.requestPact(multiline, 'kiro-agent'));
});

test('in-memory state rolls back if store.save() fails (review M6)', () => {
  const store = new Store(file);
  const g = new Seance({ store, policy, clock: () => new Date(now), onChange: () => changes++ });
  const pact = g.requestPact(structuredClone(DEPLOY), 'kiro-agent');
  const eventsBeforeApprove = g.ledger({ limit: 500 }).total;
  const changesBefore = changes;

  const realSave = store.save.bind(store);
  store.save = () => { throw new Error('disk full'); };
  assert.throws(() => g.decide(pact.id, { decision: 'approve', reviewer: 'Gomez' }), /disk full/);
  assert.equal(g.getPact(pact.id).status, 'pending');
  assert.equal(g.getPact(pact.id).approvals.length, 0);
  assert.equal(g.ledger({ limit: 500 }).total, eventsBeforeApprove);
  assert.equal(changes, changesBefore);

  // Retrying after disk recovers succeeds without duplicate_reviewer.
  store.save = realSave;
  const approved = g.decide(pact.id, { decision: 'approve', reviewer: 'Gomez' });
  assert.equal(approved.status, 'approved');

  // Same rollback protection during redeem.
  store.save = () => { throw new Error('EPERM'); };
  assert.throws(() => g.redeem(pact.id, action(DEPLOY), 'kiro-agent'), /EPERM/);
  assert.equal(g.getPact(pact.id).status, 'approved');
  store.save = realSave;
  assert.equal(g.redeem(pact.id, action(DEPLOY), 'kiro-agent').status, 'redeemed');
});

test('SeanceClient preserves baseUrl path prefix and sets a timeout signal (review L10)', async () => {
  const seen = [];
  const client = new SeanceClient({
    baseUrl: 'https://example.com/seance',
    agentKey: 'k1',
    agentName: 'kiro-agent',
    requestTimeoutMs: 5000,
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), hasSignal: Boolean(init.signal) });
      return new Response(JSON.stringify({ ok: true, length: 0, headHash: '0'.repeat(64) }), { status: 200 });
    },
  });
  await client.verifyLedger();
  assert.equal(seen[0].url, 'https://example.com/seance/api/ledger/verify');
  assert.equal(seen[0].hasSignal, true);
});
