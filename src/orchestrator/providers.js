// AI providers for the built-in orchestrator.
//
//   scripted           deterministic role outputs, no network. The UI labels it "Scripted agents (no LLM)".
//   openai-compatible  real Chat Completions call to any OpenAI-compatible gateway (LLM_BASE_URL, LLM_API_KEY).
//   bedrock_mantle     the same wire format, configured from BEDROCK_BASE_URL / BEDROCK_API_KEY.
//
// A live provider never falls back to scripted output: if the model fails, the run fails and says why.
// Error messages never include the API key.

const BEDROCK_DEFAULT_MODELS = {
  planner: 'mistral.mistral-large-3-675b-instruct',
  release: 'qwen.qwen3-coder-480b-a35b-instruct',
  qa: 'deepseek.v3.1',
};

export const ROLES = ['planner', 'release', 'qa'];

export function extractJson(text) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('The model returned no text');
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('The model reply did not contain a JSON object');
  try {
    return JSON.parse(body.slice(start, end + 1));
  } catch (err) {
    throw new Error(`The model reply was not valid JSON: ${err.message}`);
  }
}

function scriptedReply(role, input) {
  if (role === 'planner') {
    return {
      summary: `Plan a guarded canary release for: ${input.goal}`,
      steps: [
        { owner: 'release-agent', task: 'Draft the exact release action: version, replica count and canary size' },
        { owner: 'qa-agent', task: 'Review the action for blast radius and rollback readiness' },
        { owner: 'human-reviewer', task: 'Approve or block the exact action in Séance' },
        { owner: 'protected-adapter', task: 'Execute only the redeemed action and record evidence' },
      ],
    };
  }
  if (role === 'release') {
    return {
      action: {
        tool: 'deploy_demo_release',
        target: 'checkout-demo',
        environment: 'demo',
        args: { version: 'demo-1', replicas: 3, strategy: 'canary', canaryPercent: 10 },
      },
      justification: 'Ship the checkout timeout fix to 10% of demo traffic on 3 replicas, with rollback ready.',
    };
  }
  if (role === 'qa') {
    return {
      verdict: 'approve_with_human_review',
      risks: ['A canary above 25% would widen the blast radius', 'Replica counts above 5 exceed the demo capacity'],
      checks: ['Rollback plan names the previous version', 'Canary traffic starts at 10%'],
    };
  }
  throw new Error(`No scripted reply for role ${role}`);
}

function scriptedProvider() {
  return {
    kind: 'scripted',
    label: 'Scripted agents (no LLM)',
    live: false,
    models: { planner: 'scripted', release: 'scripted', qa: 'scripted' },
    async complete({ role, input }) {
      return { json: scriptedReply(role, input), model: 'scripted', usage: null, latencyMs: 0 };
    },
  };
}

function httpProvider({ kind, base, key, models, timeoutMs, fetchImpl }) {
  const host = new URL(base).host;
  return {
    kind,
    label: `Live LLM via ${host}`,
    live: true,
    models,
    async complete({ role, system, prompt }) {
      const model = models[role];
      const started = Date.now();
      let res;
      try {
        res = await fetchImpl(`${base}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
          body: JSON.stringify({
            model,
            temperature: 0.2,
            max_tokens: 900,
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: prompt },
            ],
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        throw new Error(`Could not reach ${host} for model ${model}: ${err.name === 'TimeoutError' ? 'timed out' : err.message}`);
      }
      const text = await res.text();
      if (!res.ok) {
        let reason = text.slice(0, 200);
        try {
          reason = JSON.parse(text)?.error?.message ?? reason;
        } catch {
          /* keep raw */
        }
        throw new Error(`Model ${model} returned HTTP ${res.status}: ${reason}`);
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error(`Model ${model} returned a non-JSON response`);
      }
      const content = data?.choices?.[0]?.message?.content;
      return { json: extractJson(content), model: data.model || model, usage: data.usage ?? null, latencyMs: Date.now() - started };
    },
  };
}

const withV1 = (url) => {
  const trimmed = url.replace(/\/+$/, '');
  return /\/v1$/.test(trimmed) ? trimmed : `${trimmed}/v1`;
};

export function createProvider(rawEnv = process.env, fetchImpl = globalThis.fetch) {
  // Template placeholders count as unset, so a copied .env.example never calls a real API.
  const env = Object.fromEntries(Object.entries(rawEnv).map(([k, v]) => [k, typeof v === 'string' && v.startsWith('CHANGE_ME') ? '' : v]));
  const kind = (env.LLM_PROVIDER || 'scripted').trim().toLowerCase();
  const timeoutMs = Number(env.LLM_TIMEOUT_MS) || 60_000;
  const pick = (role, defaults = {}) =>
    env[`LLM_MODEL_${role.toUpperCase()}`] || env.LLM_MODEL_DEFAULT || defaults[role];

  if (kind === 'scripted') return scriptedProvider();

  if (kind === 'openai-compatible' || kind === 'openai') {
    if (!env.LLM_BASE_URL || !env.LLM_API_KEY) throw new Error('LLM_PROVIDER=openai-compatible needs LLM_BASE_URL and LLM_API_KEY');
    const models = Object.fromEntries(ROLES.map((r) => [r, pick(r)]));
    if (ROLES.some((r) => !models[r])) throw new Error('Set LLM_MODEL_DEFAULT, or LLM_MODEL_PLANNER, LLM_MODEL_RELEASE and LLM_MODEL_QA');
    return httpProvider({ kind: 'openai-compatible', base: env.LLM_BASE_URL.replace(/\/+$/, ''), key: env.LLM_API_KEY, models, timeoutMs, fetchImpl });
  }

  if (kind === 'bedrock_mantle' || kind === 'bedrock-mantle') {
    if (!env.BEDROCK_BASE_URL || !env.BEDROCK_API_KEY) throw new Error('LLM_PROVIDER=bedrock_mantle needs BEDROCK_BASE_URL and BEDROCK_API_KEY');
    const models = Object.fromEntries(ROLES.map((r) => [r, pick(r, BEDROCK_DEFAULT_MODELS)]));
    return httpProvider({ kind: 'bedrock_mantle', base: withV1(env.BEDROCK_BASE_URL), key: env.BEDROCK_API_KEY, models, timeoutMs, fetchImpl });
  }

  throw new Error(`Unknown LLM_PROVIDER "${kind}". Use scripted, openai-compatible or bedrock_mantle.`);
}
