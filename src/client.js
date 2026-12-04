// Séance client SDK for agents and executors.
//
//   const seance = new SeanceClient({ baseUrl, agentKey, agentName });
//   await seance.guard(action, async (args) => doTheRealThing(args));
//
// guard() requests a pact, waits for the human decision, redeems the pact with the
// exact same action, and only then runs your function with a frozen copy of the
// approved args. If anything differs or is refused, your function never runs.

export class SeanceError extends Error {
  constructor(status, body) {
    super(body?.error?.message || `Séance request failed with HTTP ${status}`);
    this.status = status;
    this.code = body?.error?.code || 'http_error';
    this.details = body?.error?.details;
  }
}

const deepFreeze = (v) => {
  if (v && typeof v === 'object') {
    Object.values(v).forEach(deepFreeze);
    Object.freeze(v);
  }
  return v;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class SeanceClient {
  constructor({ baseUrl = 'http://localhost:6660', agentKey, agentName = 'agent', fetchImpl = globalThis.fetch, requestTimeoutMs = 30_000 } = {}) {
    if (!agentKey) throw new Error('SeanceClient needs an agentKey');
    this.baseUrl = baseUrl;
    this.agentKey = agentKey;
    this.agentName = agentName;
    this.fetch = fetchImpl;
    this.requestTimeoutMs = requestTimeoutMs;
  }

  async #call(method, path, body) {
    const base = this.baseUrl.endsWith('/') ? this.baseUrl : `${this.baseUrl}/`;
    const url = new URL(path.replace(/^\/+/, ''), base);
    const signal = this.requestTimeoutMs > 0 && typeof AbortSignal?.timeout === 'function'
      ? AbortSignal.timeout(this.requestTimeoutMs)
      : undefined;
    const res = await this.fetch(url, {
      method,
      headers: {
        'content-type': 'application/json',
        'x-seance-agent-key': this.agentKey,
        'x-seance-agent': this.agentName,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { error: { code: 'bad_response', message: text.slice(0, 200) } };
    }
    if (!res.ok) throw new SeanceError(res.status, data);
    return data;
  }

  async requestPact({ tool, target, environment, args, justification }) {
    return (await this.#call('POST', '/api/pacts', { tool, target, environment, args, justification })).pact;
  }

  async getPact(id) {
    return (await this.#call('GET', `/api/pacts/${encodeURIComponent(id)}`)).pact;
  }

  async waitForDecision(id, { timeoutMs = 120_000, intervalMs = 2_000 } = {}) {
    const deadline = Date.now() + timeoutMs;
    let pact = await this.getPact(id);
    while (pact.status === 'pending' && Date.now() < deadline) {
      await sleep(Math.min(intervalMs, Math.max(deadline - Date.now(), 0)));
      pact = await this.getPact(id);
    }
    return pact;
  }

  async redeem(id, { tool, target, environment, args }) {
    return (await this.#call('POST', `/api/pacts/${encodeURIComponent(id)}/redeem`, { tool, target, environment, args })).pact;
  }

  async verifyLedger() {
    return this.#call('GET', '/api/ledger/verify');
  }

  async guard(action, fn, { timeoutMs, intervalMs, onPending } = {}) {
    const approvedAction = structuredClone({
      tool: action.tool,
      target: action.target,
      environment: action.environment,
      args: action.args,
    });
    let pact = await this.requestPact({ ...approvedAction, justification: action.justification });
    if (pact.status === 'pending') {
      onPending?.(pact);
      pact = await this.waitForDecision(pact.id, { timeoutMs, intervalMs });
    }
    if (pact.status !== 'approved') {
      throw new SeanceError(403, {
        error: { code: `pact_${pact.status}`, message: `Pact ${pact.id} is ${pact.status}; the action was not run` },
      });
    }
    const redeemed = await this.redeem(pact.id, approvedAction);
    return fn(deepFreeze(structuredClone(approvedAction.args)), redeemed);
  }
}
