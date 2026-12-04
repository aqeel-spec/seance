// The Book of the Dead: an append-only, hash-chained audit ledger.
// Each event commits to the previous event's hash, so editing or deleting any
// past event breaks every hash after it and verifyLedger() reports where.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { canonicalize, sha256 } from './canonical.js';

export const GENESIS_HASH = '0'.repeat(64);

export function anchorSignature(seq, headHash, hmacKey) {
  return createHmac('sha256', String(hmacKey)).update(`${seq}:${headHash}`).digest('hex');
}

export function eventHash(event) {
  return sha256(
    canonicalize({
      seq: event.seq,
      at: event.at,
      type: event.type,
      actor: event.actor,
      pactId: event.pactId ?? null,
      data: event.data ?? null,
      prevHash: event.prevHash,
    }),
  );
}

export function appendEvent(ledger, { type, actor, pactId = null, data = null }, now = new Date()) {
  const prev = ledger[ledger.length - 1];
  const event = {
    seq: prev ? prev.seq + 1 : 1,
    at: now.toISOString(),
    type,
    actor,
    pactId,
    data,
    prevHash: prev ? prev.hash : GENESIS_HASH,
  };
  event.hash = eventHash(event);
  ledger.push(event);
  return event;
}

export function verifyLedger(ledger, anchor = null, { hmacKey = null } = {}) {
  let prevHash = GENESIS_HASH;
  for (let i = 0; i < ledger.length; i++) {
    const event = ledger[i];
    if (event.seq !== i + 1) {
      return { ok: false, length: ledger.length, brokenAt: i + 1, reason: `Sequence gap: expected #${i + 1}, found #${event.seq}` };
    }
    if (event.prevHash !== prevHash) {
      return { ok: false, length: ledger.length, brokenAt: event.seq, reason: `Event #${event.seq} does not link to event #${event.seq - 1}` };
    }
    if (eventHash(event) !== event.hash) {
      return { ok: false, length: ledger.length, brokenAt: event.seq, reason: `Event #${event.seq} content was altered after it was written` };
    }
    prevHash = event.hash;
  }
  if (anchor) {
    if (hmacKey) {
      if (typeof anchor.hmac !== 'string' || !/^[0-9a-f]{64}$/i.test(anchor.hmac)) {
        return { ok: false, length: ledger.length, brokenAt: anchor.seq || 1, reason: 'Ledger anchor is missing a valid HMAC signature' };
      }
      const expected = anchorSignature(anchor.seq, anchor.headHash, hmacKey);
      if (!timingSafeEqual(Buffer.from(anchor.hmac, 'hex'), Buffer.from(expected, 'hex'))) {
        return { ok: false, length: ledger.length, brokenAt: anchor.seq || 1, reason: 'Ledger anchor HMAC verification failed' };
      }
    }
    if (anchor.seq > ledger.length) {
      return {
        ok: false,
        length: ledger.length,
        brokenAt: ledger.length + 1,
        reason: `Ledger was truncated: anchored at #${anchor.seq}, found ${ledger.length} event(s)`,
      };
    }
    if (anchor.seq > 0 && ledger[anchor.seq - 1].hash !== anchor.headHash) {
      return {
        ok: false,
        length: ledger.length,
        brokenAt: anchor.seq,
        reason: `Event #${anchor.seq} does not match the anchored head hash`,
      };
    }
  }
  return { ok: true, length: ledger.length, headHash: prevHash };
}
