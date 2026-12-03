import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compilePolicy, loadPolicy, classify } from '../src/core/policy.js';
import { POLICY_FILE } from './helpers/harness.js';

const policy = loadPolicy(POLICY_FILE);
const rate = (tool, environment = 'production', target = 'svc') => classify(policy, { tool, target, environment });

test('deploy_service in production is high and needs 1 approval', () => {
  const v = rate('deploy_service', 'production', 'checkout-web');
  assert.equal(v.risk, 'high');
  assert.equal(policy.approvalsRequired[v.risk], 1);
  assert.ok(v.reasons.includes('Changes what is running for users'));
  assert.ok(v.ruleIds.includes('deploy'));
});

test('drop_table in production is critical and needs 2 approvals', () => {
  const v = rate('drop_table');
  assert.equal(v.risk, 'critical');
  assert.equal(policy.approvalsRequired[v.risk], 2);
  assert.ok(v.ruleIds.includes('destructive-production'));
});

test('read_logs in production is low (production-write rule excludes reads)', () => {
  const v = rate('read_logs');
  assert.equal(v.risk, 'low');
  assert.deepEqual(v.ruleIds, ['read-only']);
  assert.equal(policy.approvalsRequired.low, 0);
});

test('rotate_secret is critical in any environment', () => {
  assert.equal(rate('rotate_secret', 'staging').risk, 'critical');
  assert.equal(rate('rotate_secret', 'production').risk, 'critical');
});

test('unknown tool fails safe to the high default (review H1)', () => {
  const v = rate('frobnicate_widget', 'staging');
  assert.equal(v.risk, 'high');
  assert.deepEqual(v.ruleIds, []);
  assert.deepEqual(v.reasons, ['No rule matched; default risk applied']);
});

test('ticket updates outside production are medium and sealed by policy', () => {
  const v = rate('update_ticket', 'staging');
  assert.equal(v.risk, 'medium');
  assert.deepEqual(v.ruleIds, ['collaboration-write']);
});

test('review regressions: risky names, camelCase, prod aliases, args and read-prefix tricks', () => {
  const cases = [
    ['git_push_force', 'production', {}, 'critical'],
    ['rm', 'staging', {}, 'high'],
    ['remove_user', 'staging', {}, 'high'],
    ['setSecret', 'staging', {}, 'critical'],
    ['grant_admin', 'staging', {}, 'critical'],
    ['refundOrder', 'staging', {}, 'high'],
    ['email_customers', 'staging', {}, 'high'],
    ['drop_table', 'prd', {}, 'critical'],
    ['update_config', 'live', {}, 'high'],
    ['drop_table', 'eu-production', {}, 'critical'],
    ['run_shell', 'local', { command: 'rm -rf /' }, 'critical'],
    ['run_shell', 'local', { command: 'npm test' }, 'high'],
    ['query', 'production', { sql: 'DELETE FROM orders' }, 'critical'],
    ['get_or_create_user', 'production', {}, 'high'],
    ['fetch_and_apply', 'production', {}, 'high'],
    ['get_dropdown_options', 'production', {}, 'low'],
  ];
  for (const [tool, environment, args, expected] of cases) {
    const v = classify(policy, { tool, target: 'svc', environment, args });
    assert.equal(v.risk, expected, `${tool} in ${environment} ${JSON.stringify(args)} => ${v.risk} (${v.ruleIds})`);
  }
});

test('compilePolicy rejects unknown match keys and duplicate rule ids (review L9)', () => {
  const base = { approvalsRequired: { low: 0, medium: 0, high: 1, critical: 2 } };
  assert.throws(() => compilePolicy({ ...base, rules: [{ id: 'a', risk: 'high', match: { tol: 'x' } }] }), /unknown match key/);
  assert.throws(
    () => compilePolicy({ ...base, rules: [{ id: 'a', risk: 'high', match: { tool: 'x' } }, { id: 'a', risk: 'low', match: { tool: 'y' } }] }),
    /more than once/,
  );
});

test('highest risk wins when several rules match, reasons come from the winners only', () => {
  const v = rate('drop_table');
  assert.deepEqual(new Set(v.ruleIds), new Set(['production-write', 'destructive', 'destructive-production']));
  assert.deepEqual(v.reasons, ['Destructive operation in production']);

  const custom = compilePolicy({
    approvalsRequired: { low: 0, medium: 0, high: 1, critical: 2 },
    rules: [
      { id: 'a', risk: 'low', match: { tool: 'x' } },
      { id: 'b', risk: 'critical', match: { target: '^db' } },
      { id: 'c', risk: 'high', match: { environment: 'prod' } },
    ],
  });
  assert.equal(classify(custom, { tool: 'x', target: 'db1', environment: 'prod' }).risk, 'critical');
  assert.equal(classify(custom, { tool: 'x', target: 'web', environment: 'prod' }).risk, 'high');
});

test('compilePolicy applies defaults', () => {
  const p = compilePolicy({ approvalsRequired: { low: 0, medium: 0, high: 1, critical: 2 } });
  assert.equal(p.defaultRisk, 'medium');
  assert.equal(p.pendingTtlMinutes, 60);
  assert.equal(p.redeemTtlMinutes, 15);
  assert.deepEqual(p.rules, []);
});

test('compilePolicy rejects invalid configs', () => {
  const ok = { low: 0, medium: 0, high: 1, critical: 2 };
  const cases = [
    [null, /JSON object/],
    ['nope', /JSON object/],
    [{ defaultRisk: 'spooky', approvalsRequired: ok }, /defaultRisk/],
    [{}, /approvalsRequired\.low/],
    [{ approvalsRequired: { ...ok, high: 1.5 } }, /approvalsRequired\.high/],
    [{ approvalsRequired: { ...ok, medium: -1 } }, /approvalsRequired\.medium/],
    [{ approvalsRequired: { ...ok, critical: 6 } }, /approvalsRequired\.critical/],
    [{ approvalsRequired: { ...ok, high: 3, critical: 2 } }, /critical must be at least/],
    [{ approvalsRequired: ok, rules: [{ id: 'r', risk: 'extreme', match: { tool: 'x' } }] }, /rule "r": risk/],
    [{ approvalsRequired: ok, rules: [{ id: 'r', risk: 'high', match: { tool: '(' } }] }, /rule "r": invalid regex in match\.tool/],
    [{ approvalsRequired: ok, rules: [{ id: 'r', risk: 'high', match: { tool: 5 } }] }, /match\.tool must be a string/],
    [{ approvalsRequired: ok, rules: [{ id: 'r', risk: 'high', match: { toolNot: 'x' } }] }, /must match on at least one/],
    [{ approvalsRequired: ok, rules: [{ risk: 'high' }] }, /rule "rule-1"/],
    [{ approvalsRequired: ok, pendingTtlMinutes: 0 }, /pendingTtlMinutes/],
    [{ approvalsRequired: ok, redeemTtlMinutes: 8 * 24 * 60 }, /redeemTtlMinutes/],
  ];
  for (const [raw, re] of cases) {
    assert.throws(() => compilePolicy(raw), re, `expected ${JSON.stringify(raw)} to be rejected with ${re}`);
  }
});
