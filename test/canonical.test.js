import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalize, actionHash, diffPaths, sha256 } from '../src/core/canonical.js';
import { validateAction } from '../src/core/validate.js';

test('canonicalize is independent of object key order, at every depth', () => {
  const a = { b: 1, a: { d: [1, { y: 2, x: 1 }], c: 'z' } };
  const b = { a: { c: 'z', d: [1, { x: 1, y: 2 }] }, b: 1 };
  assert.equal(canonicalize(a), canonicalize(b));
  assert.equal(canonicalize(a), '{"a":{"c":"z","d":[1,{"x":1,"y":2}]},"b":1}');
});

test('array order is significant and undefined object values are dropped', () => {
  assert.notEqual(canonicalize([1, 2]), canonicalize([2, 1]));
  assert.equal(canonicalize({ a: 1, b: undefined }), '{"a":1}');
});

test('actionHash matches for reordered args and differs for changed values', () => {
  const base = { tool: 'deploy_service', target: 'checkout-web', environment: 'production' };
  const h1 = actionHash({ ...base, args: { version: '1', replicas: 3 } });
  const h2 = actionHash({ args: { replicas: 3, version: '1' }, environment: 'production', target: 'checkout-web', tool: 'deploy_service' });
  assert.equal(h1, h2);
  assert.match(h1, /^[0-9a-f]{64}$/);
  assert.notEqual(h1, actionHash({ ...base, args: { version: '1', replicas: 30 } }));
  assert.notEqual(h1, actionHash({ ...base, environment: 'staging', args: { version: '1', replicas: 3 } }));
  assert.equal(h1, sha256(canonicalize({ ...base, args: { replicas: 3, version: '1' } })));
});

test('diffPaths reports changed, added and removed paths', () => {
  const before = { tool: 't', args: { replicas: 3, version: '1', gone: true, list: [1, 2] } };
  const after = { tool: 't', args: { replicas: 30, version: '1', extra: 'x', list: [1, 5] } };
  assert.deepEqual(diffPaths(before, after), [
    { path: 'args.extra', change: 'added', after: 'x' },
    { path: 'args.gone', change: 'removed', before: true },
    { path: 'args.list[1]', change: 'changed', before: 2, after: 5 },
    { path: 'args.replicas', change: 'changed', before: 3, after: 30 },
  ]);
});

test('diffPaths ignores key order, handles type changes and caps output', () => {
  assert.deepEqual(diffPaths({ a: 1, b: 2 }, { b: 2, a: 1 }), []);
  assert.deepEqual(diffPaths({ a: [1] }, { a: { 0: 1 } }), [{ path: 'a', change: 'changed', before: [1], after: { 0: 1 } }]);
  assert.deepEqual(diffPaths(1, 2), [{ path: '(root)', change: 'changed', before: 1, after: 2 }]);
  const big = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, i]));
  const changed = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, i + 1]));
  assert.equal(diffPaths(big, changed).length, 20);
});

test('non-finite numbers and unsupported types are rejected', () => {
  for (const v of [NaN, Infinity, -Infinity]) {
    assert.throws(() => canonicalize({ n: v }), TypeError);
  }
  assert.throws(() => canonicalize({ f: () => 1 }), TypeError);
  assert.throws(() => canonicalize(10n), TypeError);
});

test('validateAction turns non-finite args into invalid_input on field args', () => {
  assert.throws(
    () => validateAction({ tool: 'x', target: 'y', environment: 'staging', args: { n: NaN } }),
    (err) => err.status === 400 && err.code === 'invalid_input' && err.details.field === 'args',
  );
});
