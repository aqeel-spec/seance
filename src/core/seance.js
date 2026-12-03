// The Séance gate: the domain service that owns pact state transitions.
//
//   pending --approve (enough distinct reviewers)--> approved --redeem (same hash)--> redeemed
//      |                                               |   \--redeem (different hash)--> broken
//      +--reject--> rejected                           +--ttl--> expired
//      +--ttl-----> expired
//
// Every transition appends a hash-chained ledger event and is persisted before
// the caller gets a response.
import { randomUUID } from 'node:crypto';
import { actionHash, diffPaths } from './canonical.js';
import { classify } from './policy.js';
import { appendEvent, verifyLedger } from './ledger.js';
import { GateError, identityKey, validateAction, validateName } from './validate.js';

const MINUTE = 60_000;
const OPEN_STATUSES = new Set(['pending', 'approved']);
export const PACT_STATUSES = ['pending', 'approved', 'redeemed', 'rejected', 'expired', 'broken'];

const clone = (v) => structuredClone(v);
const sameName = (a, b) => identityKey(a) === identityKey(b);

export class Seance {
  constructor({ store, policy, clock = () => new Date(), onChange = () => {}, maxPacts = 1000 }) {
    this.store = store;
    this.policy = policy;
    this.clock = clock;
    this.onChange = onChange;
    this.maxPacts = maxPacts;
  }

  get #pacts() {
    return this.store.state.pacts;
  }

  get #ledger() {
    return this.store.state.ledger;
  }

  #record(type, actor, pactId, data, now) {
    appendEvent(this.#ledger, { type, actor, pactId, data }, now);
  }

  #commit() {
    this.store.save();
    this.onChange();
  }

  #find(id) {
    const pact = this.#pacts.find((p) => p.id === id);
    if (!pact) throw new GateError(404, 'not_found', `No pact with id ${id}`);
    return pact;
  }

  // Moves open pacts past their deadline to "expired". Returns how many changed.
  sweepExpired() {
    const now = this.clock();
    let changed = 0;
    for (const pact of this.#pacts) {
      if (OPEN_STATUSES.has(pact.status) && new Date(pact.expiresAt) <= now) {
        const from = pact.status;
        pact.status = 'expired';
        pact.closedAt = now.toISOString();
        this.#record('pact.expired', 'system', pact.id, { from }, now);
        changed++;
      }
    }
    if (changed) this.#commit();
    return changed;
  }

  listPacts({ status } = {}) {
    this.sweepExpired();
    if (status && !PACT_STATUSES.includes(status)) {
      throw new GateError(400, 'invalid_input', `status must be one of ${PACT_STATUSES.join(', ')}`);
    }
    return this.#pacts
      .filter((p) => !status || p.status === status)
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(clone);
  }

  getPact(id) {
    this.sweepExpired();
    return clone(this.#find(id));
  }

  requestPact(input, requestedBy) {
    const action = validateAction(input, { requireJustification: true });
    const agent = validateName(requestedBy, 'agent');
    this.sweepExpired();
    // Only open pacts count, so closed history can never lock the gate.
    const open = this.#pacts.filter((p) => OPEN_STATUSES.has(p.status)).length;
    if (open >= this.maxPacts) {
      throw new GateError(507, 'capacity', `This gate holds at most ${this.maxPacts} open pacts`);
    }

    const now = this.clock();
    const verdict = classify(this.policy, action);
    const required = this.policy.approvalsRequired[verdict.risk];
    const hash = actionHash(action);
    const autoApproved = required === 0;
    const ttl = autoApproved ? this.policy.redeemTtlMinutes : this.policy.pendingTtlMinutes;

    const pact = {
      id: `pact_${randomUUID()}`,
      tool: action.tool,
      target: action.target,
      environment: action.environment,
      args: action.args,
      justification: action.justification,
      requestedBy: agent,
      risk: verdict.risk,
      riskReasons: verdict.reasons,
      ruleIds: verdict.ruleIds,
      actionHash: hash,
      approvalsRequired: required,
      approvals: [],
      rejection: null,
      breach: null,
      status: autoApproved ? 'approved' : 'pending',
      createdAt: now.toISOString(),
      approvedAt: autoApproved ? now.toISOString() : null,
      expiresAt: new Date(now.getTime() + ttl * MINUTE).toISOString(),
      closedAt: null,
    };
    this.#pacts.push(pact);

    // The ledger stores the hash, not the raw args, so sensitive values stay out of the audit trail.
    this.#record('pact.requested', agent, pact.id, {
      tool: pact.tool,
      target: pact.target,
      environment: pact.environment,
      risk: pact.risk,
      ruleIds: pact.ruleIds,
      actionHash: hash,
      approvalsRequired: required,
    }, now);
    if (autoApproved) {
      this.#record('pact.sealed', 'policy', pact.id, { actionHash: hash, by: 'policy', risk: pact.risk }, now);
    }
    this.#commit();
    return clone(pact);
  }

  decide(id, { decision, reviewer, note }) {
    this.sweepExpired();
    const pact = this.#find(id);
    const name = validateName(reviewer, 'reviewer');
    if (decision !== 'approve' && decision !== 'reject') {
      throw new GateError(400, 'invalid_input', 'decision must be "approve" or "reject"', { field: 'decision' });
    }
    const cleanNote = typeof note === 'string' ? note.trim().slice(0, 500) : '';
    if (decision === 'reject' && cleanNote.length < 3) {
      throw new GateError(400, 'invalid_input', 'A rejection needs a note of at least 3 characters', { field: 'note' });
    }
    if (pact.status !== 'pending') {
      throw new GateError(409, 'not_pending', `Pact is ${pact.status}; only pending pacts can be decided`);
    }
    if (sameName(name, pact.requestedBy)) {
      throw new GateError(403, 'self_approval', 'The requesting agent cannot decide its own pact');
    }
    // A reviewer who already signed may still reject (change of mind), but never sign twice.
    if (decision === 'approve' && pact.approvals.some((a) => sameName(a.reviewer, name))) {
      throw new GateError(409, 'duplicate_reviewer', `${name} has already signed this pact; a different reviewer must sign`);
    }

    const now = this.clock();
    if (decision === 'reject') {
      pact.status = 'rejected';
      pact.rejection = { reviewer: name, note: cleanNote, at: now.toISOString() };
      pact.closedAt = now.toISOString();
      this.#record('pact.rejected', name, pact.id, { actionHash: pact.actionHash, note: cleanNote }, now);
    } else {
      pact.approvals.push({ reviewer: name, note: cleanNote, at: now.toISOString(), actionHash: pact.actionHash });
      this.#record('pact.signed', name, pact.id, {
        actionHash: pact.actionHash,
        signature: pact.approvals.length,
        of: pact.approvalsRequired,
      }, now);
      if (pact.approvals.length >= pact.approvalsRequired) {
        pact.status = 'approved';
        pact.approvedAt = now.toISOString();
        pact.expiresAt = new Date(now.getTime() + this.policy.redeemTtlMinutes * MINUTE).toISOString();
        this.#record('pact.sealed', name, pact.id, {
          actionHash: pact.actionHash,
          reviewers: pact.approvals.map((a) => a.reviewer),
        }, now);
      }
    }
    this.#commit();
    return clone(pact);
  }

  redeem(id, input, redeemedBy) {
    this.sweepExpired();
    const pact = this.#find(id);
    const action = validateAction(input);
    const agent = validateName(redeemedBy, 'agent');

    if (!sameName(agent, pact.requestedBy)) {
      throw new GateError(403, 'wrong_agent', 'Only the agent that requested a pact can redeem it');
    }
    if (pact.status === 'redeemed') {
      throw new GateError(409, 'already_redeemed', 'This pact was already redeemed; each pact authorizes one execution');
    }
    if (pact.status !== 'approved') {
      throw new GateError(409, `pact_${pact.status}`, `Pact is ${pact.status}; it cannot authorize an action`);
    }

    const now = this.clock();
    const attempted = actionHash(action);
    if (attempted !== pact.actionHash) {
      const original = { tool: pact.tool, target: pact.target, environment: pact.environment, args: pact.args };
      const changes = diffPaths(original, action);
      pact.status = 'broken';
      pact.closedAt = now.toISOString();
      pact.breach = { at: now.toISOString(), attemptedHash: attempted, changes };
      this.#record('pact.broken', agent, pact.id, {
        approvedHash: pact.actionHash,
        attemptedHash: attempted,
        changedPaths: changes.map((c) => c.path),
      }, now);
      this.#commit();
      throw new GateError(409, 'pact_broken', 'The action differs from what was approved. The pact is void; request a new one.', {
        changes,
      });
    }

    pact.status = 'redeemed';
    pact.closedAt = now.toISOString();
    pact.redeemedAt = now.toISOString();
    this.#record('pact.redeemed', agent, pact.id, { actionHash: pact.actionHash }, now);
    this.#commit();
    return clone(pact);
  }

  // A portable proof for one pact: the pact's summary (without raw args) plus the contiguous
  // ledger slice from its first event to the current head. Verify it offline with
  // scripts/verify-receipt.js. Raw arguments stay out; the holder proves them via the action hash.
  receipt(id) {
    this.sweepExpired();
    const pact = this.#find(id);
    const first = this.#ledger.findIndex((e) => e.pactId === id);
    if (first < 0) throw new GateError(404, 'not_found', `No ledger events for ${id}`);
    const slice = this.#ledger.slice(first);
    const head = slice[slice.length - 1];
    return clone({
      version: 1,
      kind: 'seance-pact-receipt',
      generatedAt: this.clock().toISOString(),
      note: 'Raw arguments are not included. Prove an action with: node scripts/verify-receipt.js receipt.json --action action.json',
      pact: {
        id: pact.id,
        tool: pact.tool,
        target: pact.target,
        environment: pact.environment,
        risk: pact.risk,
        riskReasons: pact.riskReasons,
        status: pact.status,
        actionHash: pact.actionHash,
        requestedBy: pact.requestedBy,
        approvalsRequired: pact.approvalsRequired,
        approvals: pact.approvals.map(({ reviewer, at }) => ({ reviewer, at })),
        createdAt: pact.createdAt,
        redeemedAt: pact.redeemedAt ?? null,
      },
      chain: { fromSeq: slice[0].seq, anchorPrevHash: slice[0].prevHash, headSeq: head.seq, headHash: head.hash, events: slice },
    });
  }

  ledger({ limit = 100, offset = 0 } = {}) {
    this.sweepExpired();
    const all = this.#ledger;
    const lim = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const off = Math.max(Number(offset) || 0, 0);
    const newestFirst = all.slice().reverse().slice(off, off + lim);
    return { total: all.length, events: clone(newestFirst) };
  }

  verifyLedger() {
    return verifyLedger(this.#ledger);
  }

  stats() {
    const counts = Object.fromEntries(PACT_STATUSES.map((s) => [s, 0]));
    for (const p of this.#pacts) counts[p.status]++;
    return counts;
  }
}
