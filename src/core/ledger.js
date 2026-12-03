// The Book of the Dead: an append-only, hash-chained audit ledger.
// Each event commits to the previous event's hash, so editing or deleting any
// past event breaks every hash after it and verifyLedger() reports where.
import { canonicalize, sha256 } from './canonical.js';

export const GENESIS_HASH = '0'.repeat(64);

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

export function verifyLedger(ledger) {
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
  return { ok: true, length: ledger.length, headHash: prevHash };
}
