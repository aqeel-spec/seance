// Verify a Séance pact receipt offline. No server, no keys, no network.
//   node scripts/verify-receipt.js receipt.json
//   node scripts/verify-receipt.js receipt.json --action action.json   also prove the receipt covers this exact action
//   node scripts/verify-receipt.js receipt.json --head <hash>          also compare with a ledger head you saved elsewhere
//
// A receipt carries a contiguous slice of the hash-chained ledger, from the pact's first event
// to the ledger head when the receipt was made. It proves the order and integrity of that slice,
// not that earlier history is untouched; pin the head hash somewhere you control for that.
import fs from 'node:fs';
import { actionHash } from '../src/core/canonical.js';
import { eventHash } from '../src/core/ledger.js';

const [file, ...flags] = process.argv.slice(2);
if (!file) {
  console.error('Usage: node scripts/verify-receipt.js receipt.json [--action action.json] [--head <hash>]');
  process.exit(2);
}
const flag = (name) => {
  const i = flags.indexOf(name);
  return i >= 0 ? flags[i + 1] : undefined;
};

const checks = [];
const check = (ok, label, detail = '') => checks.push({ ok: Boolean(ok), label, detail });

let receipt;
try {
  receipt = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (err) {
  console.error(`Cannot read ${file}: ${err.message}`);
  process.exit(2);
}

const pact = receipt?.pact;
const chain = receipt?.chain;
const events = chain?.events;
if (receipt?.kind !== 'seance-pact-receipt' || !pact || !Array.isArray(events) || events.length === 0) {
  console.error('This is not a Séance pact receipt.');
  process.exit(2);
}

// 1. The chain slice is intact and ends at the stated head.
let prev = chain.anchorPrevHash;
let intact = true;
for (let i = 0; i < events.length; i++) {
  const e = events[i];
  const reasons = [];
  if (e.seq !== chain.fromSeq + i) reasons.push('sequence gap');
  if (e.prevHash !== prev) reasons.push('does not link to the previous event');
  if (eventHash(e) !== e.hash) reasons.push('content was altered');
  if (reasons.length) {
    intact = false;
    check(false, `Event #${e.seq}`, reasons.join(', '));
    break;
  }
  prev = e.hash;
}
if (intact) check(true, `Hash chain intact across ${events.length} events (#${events[0].seq} to #${events.at(-1).seq})`);
const last = events.at(-1);
check(last.hash === chain.headHash && last.seq === chain.headSeq, 'Slice ends at the stated ledger head', `head #${chain.headSeq} ${String(chain.headHash).slice(0, 16)}…`);

// 2. The pact's own story is consistent with the signed events.
const mine = events.filter((e) => e.pactId === pact.id);
const requested = mine.find((e) => e.type === 'pact.requested');
check(requested?.data?.actionHash === pact.actionHash, 'Request event commits to the receipt’s action hash');
const sealed = mine.find((e) => e.type === 'pact.sealed');
const signed = mine.filter((e) => e.type === 'pact.signed');
if (pact.approvalsRequired > 0) {
  const names = new Set(signed.map((e) => e.actor.trim().toLowerCase()));
  check(
    signed.length >= pact.approvalsRequired && names.size >= pact.approvalsRequired && signed.every((e) => e.data?.actionHash === pact.actionHash),
    `${pact.approvalsRequired} distinct human signature(s) recorded against this action hash`,
    `signed by ${[...names].join(', ') || 'nobody'}`,
  );
}
if (['approved', 'redeemed'].includes(pact.status) || sealed) {
  check(sealed?.data?.actionHash === pact.actionHash, 'Pact was sealed against this action hash', sealed ? `by ${sealed.actor}` : 'no sealed event');
}
if (pact.status === 'redeemed') {
  const redeemed = mine.find((e) => e.type === 'pact.redeemed');
  check(redeemed?.data?.actionHash === pact.actionHash, 'Redeemed with the same action hash', redeemed ? `by ${redeemed.actor}` : 'no redeemed event');
  check(mine.filter((e) => e.type === 'pact.redeemed').length === 1, 'Redeemed exactly once');
}
if (pact.status === 'broken') {
  const broken = mine.find((e) => e.type === 'pact.broken');
  check(broken && broken.data.approvedHash === pact.actionHash && broken.data.attemptedHash !== pact.actionHash, 'Pact was voided by a different action', broken ? `changed ${broken.data.changedPaths?.join(', ')}` : 'no broken event');
}

// 3. Optional: prove this receipt covers the exact action the caller holds.
if (flag('--action')) {
  try {
    const a = JSON.parse(fs.readFileSync(flag('--action'), 'utf8'));
    const hash = actionHash({ tool: a.tool, target: a.target, environment: a.environment, args: a.args });
    check(hash === pact.actionHash, 'Supplied action matches the approved action hash', hash === pact.actionHash ? '' : `supplied ${hash.slice(0, 16)}… vs approved ${pact.actionHash.slice(0, 16)}…`);
  } catch (err) {
    check(false, 'Supplied action could be read', err.message);
  }
}

// 4. Optional: compare with a head hash the verifier saved from somewhere else.
if (flag('--head')) check(flag('--head') === chain.headHash, 'Head hash matches the one you pinned');

for (const c of checks) console.log(`${c.ok ? '✓' : '✗'} ${c.label}${c.detail ? `  (${c.detail})` : ''}`);
const valid = checks.every((c) => c.ok);
console.log(`\nPact ${pact.id}: ${pact.tool} on ${pact.target} (${pact.environment}), status ${pact.status}`);
console.log(valid ? 'Receipt VALID' : 'Receipt INVALID');
process.exit(valid ? 0 : 1);
