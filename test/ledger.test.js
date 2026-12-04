import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendEvent, verifyLedger, eventHash, anchorSignature, GENESIS_HASH } from '../src/core/ledger.js';

const at = new Date('2026-10-31T00:00:00.000Z');

function sample(n = 5) {
  const ledger = [];
  for (let i = 0; i < n; i++) {
    appendEvent(ledger, { type: `t.${i}`, actor: `actor${i}`, pactId: `p${i}`, data: { i } }, new Date(at.getTime() + i * 1000));
  }
  return ledger;
}

test('appendEvent builds a hash chain starting from the genesis hash', () => {
  const ledger = sample(3);
  assert.equal(ledger[0].seq, 1);
  assert.equal(ledger[0].prevHash, GENESIS_HASH);
  assert.equal(GENESIS_HASH, '0'.repeat(64));
  for (let i = 1; i < ledger.length; i++) {
    assert.equal(ledger[i].seq, i + 1);
    assert.equal(ledger[i].prevHash, ledger[i - 1].hash);
  }
  for (const e of ledger) assert.equal(e.hash, eventHash(e));
  assert.equal(ledger[0].at, at.toISOString());
});

test('verifyLedger accepts an intact chain and an empty one', () => {
  const ledger = sample(5);
  assert.deepEqual(verifyLedger(ledger), { ok: true, length: 5, headHash: ledger[4].hash });
  assert.deepEqual(verifyLedger([]), { ok: true, length: 0, headHash: GENESIS_HASH });
});

test('verifyLedger detects altered content', () => {
  const ledger = sample(5);
  ledger[4].actor = 'mallory';
  const r = verifyLedger(ledger);
  assert.equal(r.ok, false);
  assert.equal(r.brokenAt, 5);
  assert.equal(r.reason, 'Event #5 content was altered after it was written');

  const ledger2 = sample(5);
  ledger2[1].data = { i: 99 };
  assert.equal(verifyLedger(ledger2).brokenAt, 2);
});

test('verifyLedger detects a broken link even when the event hash was recomputed', () => {
  const ledger = sample(4);
  ledger[2].prevHash = 'f'.repeat(64);
  ledger[2].hash = eventHash(ledger[2]);
  const r = verifyLedger(ledger);
  assert.equal(r.ok, false);
  assert.equal(r.brokenAt, 3);
  assert.equal(r.reason, 'Event #3 does not link to event #2');
});

test('verifyLedger detects a sequence gap when an event is deleted', () => {
  const ledger = sample(4);
  ledger.splice(1, 1);
  const r = verifyLedger(ledger);
  assert.equal(r.ok, false);
  assert.equal(r.brokenAt, 2);
  assert.equal(r.reason, 'Sequence gap: expected #2, found #3');
});

test('verifyLedger detects tail truncation and HMAC mismatch against an anchor (review M2)', () => {
  const full = sample(4);
  const head = full[3];
  const hmacKey = 'anchor-secret-key';
  const anchor = { seq: head.seq, headHash: head.hash, hmac: anchorSignature(head.seq, head.hash, hmacKey) };

  assert.equal(verifyLedger(full, anchor, { hmacKey }).ok, true);

  const truncated = full.slice(0, 2);
  const r = verifyLedger(truncated, anchor, { hmacKey });
  assert.equal(r.ok, false);
  assert.match(r.reason, /truncated/i);

  const badHmac = verifyLedger(full, { ...anchor, hmac: '0'.repeat(64) }, { hmacKey });
  assert.equal(badHmac.ok, false);
  assert.match(badHmac.reason, /HMAC/);
});
