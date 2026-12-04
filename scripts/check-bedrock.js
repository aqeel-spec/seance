// Check whether BEDROCK_API_KEY works against Bedrock Mantle (models list + role chat completions).
// Usage:
//   npm run check:bedrock                  (reads .env)
//   npm run check:bedrock:demo             (reads .env.demo)
//   node scripts/check-bedrock.js --key <BEDROCK_API_KEY>
//   node --env-file=.env scripts/check-bedrock.js --quick
import fs from 'node:fs';
import path from 'node:path';

const DEFAULTS = {
  planner: 'mistral.mistral-large-3-675b-instruct',
  release: 'qwen.qwen3-coder-480b-a35b-instruct',
  qa: 'deepseek.v3.1',
};

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const quick = args.includes('--quick');

if (flag('--env')) {
  const envPath = path.resolve(flag('--env'));
  if (!fs.existsSync(envPath)) {
    console.error(`Env file not found: ${envPath}`);
    process.exit(2);
  }
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq > 0) {
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim();
      if (!(k in process.env)) process.env[k] = v;
    }
  }
}

const key = (flag('--key') ?? process.env.BEDROCK_API_KEY ?? '').trim();
const baseRaw = (flag('--base') ?? process.env.BEDROCK_BASE_URL ?? 'https://bedrock-mantle.us-east-1.api.aws').trim();
const base = baseRaw.replace(/\/+$/, '').replace(/\/v1$/, '') + '/v1';
const timeoutMs = Number(process.env.LLM_TIMEOUT_MS) || 30_000;

if (!key || key.startsWith('CHANGE_ME')) {
  console.error('✗ BEDROCK_API_KEY is missing or still a placeholder.');
  console.error('  Pass --key <token>, --env .env.demo, or set BEDROCK_API_KEY in .env.');
  process.exit(1);
}

const masked = key.length > 10 ? `${key.slice(0, 8)}… (${key.length} chars)` : `(${key.length} chars)`;
console.log(`Endpoint: ${base}`);
console.log(`Key:      ${masked}\n`);

async function requestJson(url, init = {}) {
  const started = Date.now();
  const res = await fetch(url, {
    ...init,
    headers: { authorization: `Bearer ${key}`, ...(init.headers || {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { ok: res.ok, status: res.status, json, text, ms: Date.now() - started };
}

function errorMessage(res) {
  return res.json?.error?.message || res.json?.message || res.text.slice(0, 200) || `HTTP ${res.status}`;
}

// 1. Check /v1/models
let modelsRes;
try {
  modelsRes = await requestJson(`${base}/models`);
} catch (err) {
  console.error(`✗ Network error reaching ${base}/models: ${err.message}`);
  process.exit(1);
}

if (!modelsRes.ok) {
  console.error(`✗ GET /v1/models failed (HTTP ${modelsRes.status}, ${modelsRes.ms} ms): ${errorMessage(modelsRes)}`);
  process.exit(1);
}

const modelCount = Array.isArray(modelsRes.json?.data) ? modelsRes.json.data.length : 0;
console.log(`✓ GET /v1/models succeeded (HTTP 200, ${modelsRes.ms} ms, ${modelCount} models available)`);

// 2. Check role models via /v1/chat/completions
const roles = quick ? ['planner'] : ['planner', 'release', 'qa'];
let allOk = true;

for (const role of roles) {
  const model = (
    process.env[`LLM_MODEL_${role.toUpperCase()}`] ||
    process.env.LLM_MODEL_DEFAULT ||
    DEFAULTS[role]
  ).trim();

  try {
    const res = await requestJson(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        temperature: 0,
        max_tokens: 20,
        messages: [{ role: 'user', content: 'Reply with exactly: ok' }],
      }),
    });
    if (!res.ok) {
      allOk = false;
      console.error(`✗ ${role.padEnd(7)} (${model}): HTTP ${res.status} (${res.ms} ms) — ${errorMessage(res)}`);
    } else {
      const reply = res.json?.choices?.[0]?.message?.content?.trim()?.slice(0, 40) ?? '';
      console.log(`✓ ${role.padEnd(7)} (${model}): HTTP 200 (${res.ms} ms) — "${reply}"`);
    }
  } catch (err) {
    allOk = false;
    console.error(`✗ ${role.padEnd(7)} (${model}): ${err.message}`);
  }
}

console.log(allOk ? '\nBedrock API key is WORKING.' : '\nBedrock API key check FAILED.');
process.exit(allOk ? 0 : 1);
