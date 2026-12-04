// Built-in orchestrator: a small, real multi-agent run that drives Séance through its public HTTP API.
//
//   planner agent    plans the work            (local LLM/scripted, or the Agent Force CEO)
//   release agent    proposes the exact action (validated against a strict demo schema)
//   qa agent         reviews the risk
//   release agent    requests a pact           -> human approves in the browser
//   audit agent      tries to redeem it        -> Séance refuses: wrong_agent
//   drift test       changes replicas          -> Séance breaks the pact
//   release agent    requests a new pact       -> human approves again
//   protected adapter redeems and writes a local release plan (the only side effect)
//   release agent    replays the pact          -> Séance refuses: already_redeemed
//   audit agent      verifies the ledger
//
// Every agent call goes through SeanceClient with that agent's own key, so the gate sees
// real, separate identities. Runs live in memory; pacts and the ledger persist as usual.
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { SeanceClient, SeanceError } from '../client.js';
import { createGuardedFetch, isBlockedAddress } from './safe-fetch.js';
import { GateError, validateAction } from '../core/validate.js';
import { createProvider } from './providers.js';
import { createAgentForce } from './agent-force.js';
import { DEMO_ENVIRONMENT, DEMO_TOOL, executeDemoRelease } from './adapter.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clip = (v, n) => String(v ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, n);
const STRATEGIES = ['canary', 'rolling', 'blue-green'];
const ACTIVE = new Set(['running', 'waiting_human']);

class RunCancelled extends Error {}

const SYSTEM = {
  planner:
    'You are the planning agent in a guarded release workflow. Reply with JSON only: ' +
    '{"summary": string, "steps": [{"owner": string, "task": string}]} with 3 to 6 steps. ' +
    'Owners are release-agent, qa-agent, human-reviewer or protected-adapter.',
  release:
    'You are the release agent. Propose exactly one action. Reply with JSON only: ' +
    `{"action": {"tool": "${DEMO_TOOL}", "target": string, "environment": "${DEMO_ENVIRONMENT}", ` +
    '"args": {"version": string, "replicas": integer 1-5, "strategy": "canary"|"rolling"|"blue-green", "canaryPercent": integer 1-25}}, ' +
    '"justification": string}. Target is a lowercase service name. Never propose production.',
  qa:
    'You are the QA agent. Review the proposed release action. Reply with JSON only: ' +
    '{"verdict": "approve_with_human_review"|"reject", "risks": [string], "checks": [string]} with at most 4 items each.',
};

export function normalizePlan(json) {
  const steps = Array.isArray(json?.steps) ? json.steps : [];
  if (!steps.length) throw new Error('The plan had no steps');
  return {
    summary: clip(json.summary || 'Plan', 300),
    steps: steps.slice(0, 8).map((s) => ({ owner: clip(s?.owner || 'agent', 40), task: clip(s?.task || s, 240) })),
  };
}

export function normalizeQa(json) {
  const list = (v) => (Array.isArray(v) ? v.slice(0, 4).map((x) => clip(x, 200)).filter(Boolean) : []);
  return { verdict: clip(json?.verdict || 'unknown', 40), risks: list(json?.risks), checks: list(json?.checks) };
}

// Model output is untrusted. Only a narrow, safe action shape may become a pact.
export function validateProposal(json) {
  const a = json?.action ?? {};
  if (a.tool !== DEMO_TOOL) throw new Error(`The release agent proposed tool "${clip(a.tool, 60)}"; only ${DEMO_TOOL} is allowed`);
  if (a.environment !== DEMO_ENVIRONMENT) throw new Error(`The release agent proposed environment "${clip(a.environment, 40)}"; only ${DEMO_ENVIRONMENT} is allowed`);
  if (typeof a.target !== 'string' || !/^[a-z0-9][a-z0-9-]{0,59}$/.test(a.target)) throw new Error('The target must be a lowercase service name');
  const { version, replicas, strategy, canaryPercent } = a.args ?? {};
  if (typeof version !== 'string' || !/^[A-Za-z0-9._-]{1,40}$/.test(version)) throw new Error('args.version must be a short version label');
  if (!Number.isInteger(replicas) || replicas < 1 || replicas > 5) throw new Error('args.replicas must be an integer from 1 to 5');
  if (!STRATEGIES.includes(strategy)) throw new Error(`args.strategy must be one of ${STRATEGIES.join(', ')}`);
  if (canaryPercent !== undefined && (!Number.isInteger(canaryPercent) || canaryPercent < 1 || canaryPercent > 25)) {
    throw new Error('args.canaryPercent must be an integer from 1 to 25');
  }
  const args = { version, replicas, strategy, ...(canaryPercent !== undefined ? { canaryPercent } : {}) };
  return validateAction(
    { tool: a.tool, target: a.target, environment: a.environment, args, justification: clip(json.justification, 600) || 'Guarded demo release' },
    { requireJustification: true },
  );
}

export function validateCustomProvider(raw, { allowPrivate = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new GateError(400, 'invalid_input', 'customProvider must be an object', { field: 'customProvider' });
  }
  const kind = String(raw.kind || 'openai-compatible').trim().toLowerCase();
  if (!['openai-compatible', 'bedrock_mantle'].includes(kind)) {
    throw new GateError(400, 'invalid_input', 'customProvider.kind must be openai-compatible or bedrock_mantle', { field: 'customProvider.kind' });
  }
  const baseUrlRaw = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : '';
  let parsed;
  try {
    parsed = new URL(baseUrlRaw);
  } catch {
    throw new GateError(400, 'invalid_input', 'customProvider.baseUrl must be a valid http or https URL', { field: 'customProvider.baseUrl' });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new GateError(400, 'invalid_input', 'customProvider.baseUrl must use http or https', { field: 'customProvider.baseUrl' });
  }
  if (!allowPrivate) {
    if (parsed.protocol !== 'https:') {
      throw new GateError(400, 'invalid_input', 'customProvider.baseUrl must use https', { field: 'customProvider.baseUrl' });
    }
    if (parsed.username || parsed.password) {
      throw new GateError(400, 'invalid_input', 'customProvider.baseUrl must not contain credentials', { field: 'customProvider.baseUrl' });
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, '');
    if (host === 'localhost' || host.endsWith('.localhost') || (net.isIP(host) && isBlockedAddress(host))) {
      throw new GateError(400, 'invalid_input', 'customProvider.baseUrl must be a public internet address', { field: 'customProvider.baseUrl' });
    }
  }
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
  if (apiKey.length < 8 || apiKey.length > 500 || /[\p{Cc}\p{Cf}]/u.test(apiKey)) {
    throw new GateError(400, 'invalid_input', 'customProvider.apiKey must be 8-500 characters', { field: 'customProvider.apiKey' });
  }
  const model = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (model.length < 2 || model.length > 120 || /[\p{Cc}\p{Cf}]/u.test(model)) {
    throw new GateError(400, 'invalid_input', 'customProvider.model must be 2-120 characters', { field: 'customProvider.model' });
  }
  return { kind, baseUrl: baseUrlRaw.replace(/\/+$/, ''), apiKey, model };
}

export function validateRunRequest(body, options = {}) {
  const goal = typeof body?.goal === 'string' ? body.goal.trim() : '';
  if (goal.length < 5 || goal.length > 500 || /[\p{Cc}\p{Cf}]/u.test(goal)) {
    throw new GateError(400, 'invalid_input', 'goal must be 5-500 characters of plain text', { field: 'goal' });
  }
  const engine = body.engine ?? 'local';
  if (!['local', 'agent-force'].includes(engine)) throw new GateError(400, 'invalid_input', 'engine must be local or agent-force', { field: 'engine' });
  const provider = body.provider ?? 'scripted';
  if (!['scripted', 'live', 'custom'].includes(provider)) throw new GateError(400, 'invalid_input', 'provider must be scripted, live or custom', { field: 'provider' });
  const includeDriftTest = body.includeDriftTest ?? true;
  if (typeof includeDriftTest !== 'boolean') throw new GateError(400, 'invalid_input', 'includeDriftTest must be true or false', { field: 'includeDriftTest' });
  const customProvider = provider === 'custom' ? validateCustomProvider(body.customProvider, options) : null;
  return { goal, engine, provider, includeDriftTest, ...(customProvider ? { customProvider } : {}) };
}

export class RunManager {
  constructor({ env = process.env, baseUrl, agents, artifactDir, enabled = true, disabledReason = null, onChange = () => {}, fetchImpl: injectedFetch = null, pollMs, maxRuns = 20 }) {
    const fetchImpl = injectedFetch ?? globalThis.fetch;
    this.env = env;
    this.agents = agents;
    this.artifactDir = artifactDir;
    this.enabled = enabled;
    this.disabledReason = disabledReason;
    this.onChange = onChange;
    this.fetchImpl = fetchImpl;
    // Visitors choose the "Custom LLM" URL, so it never uses plain fetch. Tests may inject their own.
    this.allowPrivateCustom = (env.ORCHESTRATOR_ALLOW_PRIVATE_CUSTOM ?? 'false').toLowerCase() === 'true';
    this.customFetch = injectedFetch ?? createGuardedFetch({ allowPrivate: this.allowPrivateCustom, allowHttp: this.allowPrivateCustom });
    // Live runs spend the server's own model key, so they are capped per hour. Custom runs use the visitor's key.
    this.liveRunsPerHour = Number(env.ORCHESTRATOR_LIVE_RUNS_PER_HOUR) || 6;
    this.liveStarts = [];
    this.pollMs = pollMs ?? (Number(env.ORCHESTRATOR_POLL_MS) || 1000);
    this.maxRuns = maxRuns;
    this.runs = [];
    this.scripted = createProvider({ LLM_PROVIDER: 'scripted' });
    try {
      const live = createProvider(env, fetchImpl);
      this.live = live.live ? live : null;
      this.liveError = live.live ? null : 'LLM_PROVIDER is scripted; set a live provider to enable live runs';
    } catch (err) {
      this.live = null;
      this.liveError = err.message;
    }
    this.agentForce = createAgentForce(env, fetchImpl);
    if (agents) {
      this.release = new SeanceClient({ baseUrl, agentKey: agents.release.key, agentName: agents.release.name, fetchImpl });
      this.audit = new SeanceClient({ baseUrl, agentKey: agents.audit.key, agentName: agents.audit.name, fetchImpl });
    }
  }

  describe() {
    const off = this.enabled ? null : this.disabledReason;
    return {
      enabled: this.enabled,
      reason: off,
      defaultEngine: this.env.ORCHESTRATOR_ENGINE === 'agent-force' && this.agentForce.available ? 'agent-force' : 'local',
      agents: this.agents ? { release: this.agents.release.name, audit: this.agents.audit.name } : null,
      engines: [
        { id: 'local', label: 'Built-in orchestrator', available: this.enabled, reason: off },
        { id: 'agent-force', label: this.agentForce.label, available: this.enabled && this.agentForce.available, reason: off ?? this.agentForce.reason },
      ],
      providers: [
        { id: 'scripted', label: this.scripted.label, live: false, available: true, reason: null, models: this.scripted.models },
        { id: 'live', label: this.live?.label ?? 'Live LLM', live: true, available: Boolean(this.live), reason: this.liveError, models: this.live?.models ?? null },
        { id: 'custom', label: 'Custom LLM (your endpoint & key)', live: true, available: true, reason: null, models: null },
      ],
    };
  }

  list() {
    return this.runs.map((r) => structuredClone(r.public));
  }

  get(id) {
    const run = this.runs.find((r) => r.public.id === id);
    if (!run) throw new GateError(404, 'not_found', `No run with id ${id}`);
    return structuredClone(run.public);
  }

  start(body, startedBy) {
    if (!this.enabled) throw new GateError(503, 'orchestrator_unavailable', this.disabledReason || 'The orchestrator is disabled');
    const request = validateRunRequest(body, { allowPrivate: this.allowPrivateCustom });
    if (this.runs.some((r) => ACTIVE.has(r.public.status))) {
      throw new GateError(409, 'run_active', 'A run is already in progress; finish or cancel it first');
    }
    if (request.provider === 'live') {
      const hourAgo = Date.now() - 3_600_000;
      this.liveStarts = this.liveStarts.filter((t) => t > hourAgo);
      if (this.liveStarts.length >= this.liveRunsPerHour) {
        throw new GateError(429, 'live_quota', `This demo allows ${this.liveRunsPerHour} live-model runs per hour and the allowance is used up. Use "Scripted agents", or "Custom LLM" with your own key.`);
      }
    }
    if (request.engine === 'agent-force' && !this.agentForce.available) {
      throw new GateError(400, 'engine_unavailable', this.agentForce.reason);
    }
    let provider;
    if (request.provider === 'custom') {
      const c = request.customProvider;
      provider = createProvider({
        LLM_PROVIDER: c.kind,
        BEDROCK_BASE_URL: c.baseUrl,
        BEDROCK_API_KEY: c.apiKey,
        LLM_BASE_URL: c.baseUrl,
        LLM_API_KEY: c.apiKey,
        LLM_MODEL_DEFAULT: c.model,
        LLM_TIMEOUT_MS: this.env.LLM_TIMEOUT_MS,
      }, this.customFetch);
    } else {
      provider = request.provider === 'live' ? this.live : this.scripted;
    }
    if (!provider) throw new GateError(400, 'provider_unavailable', this.liveError || 'No live LLM provider is configured');
    if (request.provider === 'live') this.liveStarts.push(Date.now());

    const now = new Date().toISOString();
    const run = {
      cancelRequested: false,
      provider,
      public: {
        id: `run_${randomUUID()}`,
        goal: request.goal,
        engine: request.engine,
        engineLabel: request.engine === 'agent-force' ? this.agentForce.label : 'Built-in orchestrator',
        provider: { id: request.provider, label: provider.label, live: provider.live, models: provider.models },
        includeDriftTest: request.includeDriftTest,
        startedBy,
        status: 'running',
        outcome: null,
        error: null,
        waitingFor: null,
        pactIds: [],
        artifact: null,
        steps: [],
        createdAt: now,
        updatedAt: now,
        finishedAt: null,
      },
    };
    this.runs.unshift(run);
    while (this.runs.length > this.maxRuns) {
      const idx = this.runs.findLastIndex((r) => !ACTIVE.has(r.public.status));
      if (idx < 0) break;
      this.runs.splice(idx, 1);
    }
    this.#changed(run);
    this.#execute(run).catch((err) => this.#finish(run, 'failed', null, err.message));
    return structuredClone(run.public);
  }

  cancel(id) {
    const run = this.runs.find((r) => r.public.id === id);
    if (!run) throw new GateError(404, 'not_found', `No run with id ${id}`);
    if (!ACTIVE.has(run.public.status)) throw new GateError(409, 'run_finished', `Run is already ${run.public.status}`);
    run.cancelRequested = true;
    return structuredClone(run.public);
  }

  #changed(run) {
    run.public.updatedAt = new Date().toISOString();
    this.onChange();
  }

  #finish(run, status, outcome, error = null) {
    if (!ACTIVE.has(run.public.status)) return;
    for (const s of run.public.steps) if (s.status === 'running' || s.status === 'waiting') s.status = status === 'cancelled' ? 'skipped' : 'failed';
    run.public.status = status;
    run.public.outcome = outcome;
    run.public.error = error;
    run.public.waitingFor = null;
    run.public.finishedAt = new Date().toISOString();
    this.#changed(run);
  }

  #step(run, { agent, title }) {
    if (run.cancelRequested) throw new RunCancelled();
    const step = { n: run.public.steps.length + 1, agent, title, status: 'running', detail: '', data: null, startedAt: new Date().toISOString(), endedAt: null };
    run.public.steps.push(step);
    this.#changed(run);
    const end = (status, detail, data = null) => {
      step.status = status;
      step.detail = detail;
      step.data = data;
      step.endedAt = new Date().toISOString();
      this.#changed(run);
      return data;
    };
    return {
      done: (detail, data) => end('done', detail, data),
      blocked: (detail, data) => end('blocked', detail, data),
      fail: (detail, data) => end('failed', detail, data),
      wait: (detail, data) => {
        step.status = 'waiting';
        step.detail = detail;
        step.data = data;
        this.#changed(run);
      },
    };
  }

  async #think(run, role, prompt, input) {
    const result = await run.provider.complete({ role, system: SYSTEM[role], prompt, input });
    return { ...result, meta: { model: result.model, latencyMs: result.latencyMs, tokens: result.usage?.total_tokens ?? null } };
  }

  // Lets an agent's expected refusal count as a pass. Anything else is a real failure.
  async #expectRefusal(promise, code) {
    try {
      await promise;
    } catch (err) {
      if (err instanceof SeanceError && err.code === code) return err;
      throw err;
    }
    throw new Error(`SECURITY FAILURE: Séance accepted an action it should have refused with ${code}`);
  }

  async #awaitHuman(run, step, pactId) {
    run.public.status = 'waiting_human';
    run.public.waitingFor = pactId;
    step.wait('Waiting for a human reviewer to approve or block this exact action in the review queue.', { pactId });
    for (;;) {
      if (run.cancelRequested) throw new RunCancelled();
      const pact = await this.release.getPact(pactId);
      if (pact.status !== 'pending') {
        run.public.status = 'running';
        run.public.waitingFor = null;
        return pact;
      }
      await sleep(this.pollMs);
    }
  }

  async #requestAndAwait(run, action, label) {
    const req = this.#step(run, { agent: 'release-agent', title: label });
    const pact = await this.release.requestPact(action);
    run.public.pactIds.push(pact.id);
    req.done(`Pact requested. Risk ${pact.risk}; ${pact.approvalsRequired} human signature(s) required.`, {
      pactId: pact.id, risk: pact.risk, riskReasons: pact.riskReasons, actionHash: pact.actionHash, approvalsRequired: pact.approvalsRequired,
    });
    if (pact.status !== 'pending') return pact;

    const human = this.#step(run, { agent: 'human', title: 'Human reviews the exact action' });
    const decided = await this.#awaitHuman(run, human, pact.id);
    if (decided.status === 'approved') {
      human.done(`Approved by ${decided.approvals.map((a) => a.reviewer).join(' and ')}.`, { pactId: pact.id });
    } else {
      human.blocked(decided.status === 'rejected' ? `Blocked by ${decided.rejection?.reviewer}: ${decided.rejection?.note}` : `Pact ${decided.status}.`, { pactId: pact.id });
    }
    return decided;
  }

  async #execute(run) {
    try {
      const { goal, engine, includeDriftTest } = run.public;

      // 1. Plan
      const planStep = this.#step(run, { agent: 'planner', title: engine === 'agent-force' ? 'Agent Force CEO plans the work' : 'Planner agent plans the work' });
      let plan;
      if (engine === 'agent-force') {
        plan = await this.agentForce.plan(goal);
        planStep.done(plan.summary, { plan, source: 'agent-force' });
      } else {
        const r = await this.#think(run, 'planner', `Goal: ${goal}`, { goal });
        plan = normalizePlan(r.json);
        planStep.done(plan.summary, { plan, ...r.meta });
      }

      // 2. Propose the exact action
      const propose = this.#step(run, { agent: 'release-agent', title: 'Release agent proposes the exact action' });
      const planText = plan.steps.map((s, i) => `${i + 1}. ${s.owner}: ${s.task}`).join('\n');
      let action;
      let proposalMeta;
      for (let attempt = 1; ; attempt++) {
        const r = await this.#think(run, 'release', `Goal: ${goal}\nPlan:\n${planText}`, { goal });
        try {
          action = validateProposal(r.json);
          proposalMeta = r.meta;
          break;
        } catch (err) {
          if (attempt >= 2) throw new Error(`The release agent produced an unsafe or invalid action twice: ${err.message}`);
        }
      }
      const { justification, ...exact } = action;
      propose.done(`${exact.tool} on ${exact.target} (${exact.environment}): ${exact.args.replicas} replicas, ${exact.args.strategy}.`, { action: exact, justification, ...proposalMeta });

      // 3. QA review
      const qaStep = this.#step(run, { agent: 'qa-agent', title: 'QA agent reviews the risk' });
      const qaResult = await this.#think(run, 'qa', `Proposed action:\n${JSON.stringify(exact, null, 2)}\nJustification: ${justification}`, { action: exact });
      const qa = normalizeQa(qaResult.json);
      qaStep.done(`Verdict: ${qa.verdict.replaceAll('_', ' ')}.`, { qa, ...qaResult.meta });
      if (qa.verdict === 'reject') return this.#finish(run, 'completed', 'stopped_by_qa');

      // 4. First pact + human decision
      const first = await this.#requestAndAwait(run, action, 'Release agent requests a pact');
      if (first.status !== 'approved') return this.#finish(run, 'completed', `stopped_${first.status}`);

      // 5. Another agent tries to use the approval
      const steal = this.#step(run, { agent: 'audit-agent', title: 'Audit agent tries to use the release agent’s approval' });
      const stolen = await this.#expectRefusal(this.audit.redeem(first.id, exact), 'wrong_agent');
      steal.blocked(`Séance refused: ${stolen.message}`, { code: stolen.code, pactId: first.id });

      let pactToExecute = first;
      if (includeDriftTest) {
        // 6. Drift: the executor tries to run something other than what was approved
        const drift = this.#step(run, { agent: 'release-agent', title: 'Drift test: executor changes replicas after approval' });
        const drifted = structuredClone(exact);
        drifted.args.replicas = exact.args.replicas * 10;
        const broken = await this.#expectRefusal(this.release.redeem(first.id, drifted), 'pact_broken');
        drift.blocked(`Séance broke the pact. ${broken.details?.changes?.map((c) => `${c.path}: ${c.before} → ${c.after}`).join('; ')}`, {
          code: broken.code, changes: broken.details?.changes ?? [], pactId: first.id, injected: true,
        });

        // 7. A fresh request for the original, safe action
        const second = await this.#requestAndAwait(run, action, 'Release agent requests a new pact for the original action');
        if (second.status !== 'approved') return this.#finish(run, 'completed', `stopped_${second.status}`);
        pactToExecute = second;
      }

      // 8. Protected execution
      const exec = this.#step(run, { agent: 'adapter', title: 'Protected adapter redeems and executes' });
      const artifact = await executeDemoRelease({ client: this.release, pactId: pactToExecute.id, action: exact, artifactDir: this.artifactDir });
      run.public.artifact = { name: path.basename(artifact.file), bytes: artifact.bytes, checksum: artifact.checksum, pactId: pactToExecute.id };
      exec.done(`Demo release plan written (${artifact.bytes} bytes). No service was deployed.`, run.public.artifact);

      // 9. Replay
      const replay = this.#step(run, { agent: 'release-agent', title: 'Release agent tries to run the same pact again' });
      const replayed = await this.#expectRefusal(this.release.redeem(pactToExecute.id, exact), 'already_redeemed');
      replay.blocked(`Séance refused: ${replayed.message}`, { code: replayed.code });

      // 10. Verify evidence
      const verify = this.#step(run, { agent: 'audit-agent', title: 'Audit agent verifies the ledger' });
      const check = await this.audit.verifyLedger();
      if (!check.ok) {
        verify.fail(`Ledger broken at #${check.brokenAt}: ${check.reason}`, check);
        return this.#finish(run, 'failed', null, 'Ledger verification failed');
      }
      verify.done(`Ledger intact: ${check.length} events, every link matches.`, check);
      this.#finish(run, 'completed', 'executed_once');
    } catch (err) {
      if (err instanceof RunCancelled) return this.#finish(run, 'cancelled', null, 'Cancelled by a reviewer');
      const failing = run.public.steps.findLast((s) => s.status === 'running' || s.status === 'waiting');
      if (failing) {
        failing.status = 'failed';
        failing.detail = err.message;
        failing.endedAt = new Date().toISOString();
      }
      this.#finish(run, 'failed', null, err.message);
    }
  }
}
