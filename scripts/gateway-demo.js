// Gateway demo: an "agent" talks MCP to the Séance gateway, which guards a demo upstream server.
//   npm run start:env                 (terminal 1, the gate and the review page)
//   npm run demo:gateway              (terminal 2, you approve in the browser)
//   npm run demo:gateway -- --auto    approve and block automatically with a reviewer key (for rehearsal and CI)
//
// What it proves: the agent holds no credentials for the upstream tool and cannot reach it
// except through the gate, so an approval for 3 replicas cannot become 30.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const BASE = process.env.SEANCE_URL || 'http://127.0.0.1:6660';
const AUTO = process.argv.includes('--auto');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seance-gateway-demo-'));
const say = (m) => console.log(`\n${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function reviewer() {
  const spec = process.env.SEANCE_REVIEWER_KEYS;
  if (!spec) return { name: 'Morticia', key: 'demo-reviewer-key' };
  const entry = spec.split(',')[0].trim();
  return { name: entry.slice(0, entry.indexOf(':')), key: entry.slice(entry.indexOf(':') + 1) };
}
const human = reviewer();
const gate = (p, init = {}) =>
  fetch(new URL(p, BASE), { ...init, headers: { 'content-type': 'application/json', 'x-seance-reviewer-key': human.key } }).then((r) => r.json());

const child = spawn(process.execPath, ['src/gateway.js'], {
  env: {
    ...process.env,
    SEANCE_GATEWAY_UPSTREAM: JSON.stringify([process.execPath, 'examples/demo-upstream-mcp.js']),
    SEANCE_GATEWAY_ENVIRONMENT: 'demo',
    SEANCE_GATEWAY_WAIT_SECONDS: '600',
    SEANCE_GATEWAY_POLL_MS: '300',
    DEMO_UPSTREAM_DIR: dir,
  },
  stdio: ['pipe', 'pipe', 'inherit'],
});
const waiting = new Map();
readline.createInterface({ input: child.stdout }).on('line', (line) => {
  const m = JSON.parse(line);
  waiting.get(m.id)?.(m);
  waiting.delete(m.id);
});
let nextId = 0;
const rpc = (method, params) =>
  new Promise((resolve) => {
    const id = ++nextId;
    waiting.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
const callTool = (name, args) => rpc('tools/call', { name, arguments: args });
const textOf = (r) => r.result?.content?.[0]?.text ?? JSON.stringify(r.error);

async function pendingPact(tool) {
  for (let i = 0; i < 600; i++) {
    const { pacts } = await gate('/api/pacts?status=pending');
    const found = pacts?.find((p) => p.tool === tool);
    if (found) return found;
    await sleep(300);
  }
  throw new Error('No pending pact appeared');
}

try {
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'demo-agent', version: '1' } });
  const tools = (await rpc('tools/list', {})).result.tools.map((t) => t.name);
  say(`1. The agent connects to the gateway and sees the upstream tools: ${tools.join(', ')}`);

  say('2. Read-only call: policy lets it through without a human.');
  console.log(`   ${textOf(await callTool('get_service_status', { target: 'checkout-demo' }))}`);

  say('3. The upstream process cannot see the agent’s credentials:');
  console.log(`   ${textOf(await callTool('get_runtime_info', {}))}`);

  say('4. The agent asks to deploy 3 replicas. The gateway holds the call.');
  const first = callTool('deploy_demo_release', { target: 'checkout-demo', version: 'demo-1', replicas: 3 });
  const p1 = await pendingPact('deploy_demo_release');
  console.log(`   Waiting for a human. Pact ${p1.id.slice(5, 13)} is in the review queue (${BASE}).`);
  if (AUTO) {
    await sleep(800);
    await gate(`/api/pacts/${p1.id}/decision`, { method: 'POST', body: JSON.stringify({ decision: 'approve', reviewer: human.name, note: 'gateway demo' }) });
    console.log(`   (auto) ${human.name} approved it.`);
  }
  console.log(`   Result: ${textOf(await first)}`);
  console.log(`   Upstream has executed ${fs.readdirSync(dir).length} release.`);

  say('5. The agent now asks for 30 replicas. The earlier approval does not apply: a new request is needed.');
  const second = callTool('deploy_demo_release', { target: 'checkout-demo', version: 'demo-1', replicas: 30 });
  await sleep(500);
  const p2 = (await pendingPact('deploy_demo_release'));
  console.log(`   New pact ${p2.id.slice(5, 13)} (different from ${p1.id.slice(5, 13)}). Block it in the review queue.`);
  if (AUTO) {
    await sleep(800);
    await gate(`/api/pacts/${p2.id}/decision`, { method: 'POST', body: JSON.stringify({ decision: 'reject', reviewer: human.name, note: '30 replicas is not what was reviewed' }) });
    console.log(`   (auto) ${human.name} blocked it.`);
  }
  console.log(`   Result: ${textOf(await second)}`);

  const executed = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  say(`6. Evidence: the upstream executed ${executed.length} release (${executed.join(', ')}). The 30-replica call never reached it.`);
  const ledger = await gate('/api/ledger/verify');
  console.log(`   Ledger: ${ledger.ok ? `intact, ${ledger.length} events` : 'BROKEN'}.`);
  console.log(`   Proof for the approved pact: ${BASE}/api/pacts/${p1.id}/receipt`);
  process.exitCode = executed.length === 1 && ledger.ok ? 0 : 1;
} catch (err) {
  console.error(`Demo failed: ${err.message}`);
  process.exitCode = 1;
} finally {
  child.kill();
  await sleep(300);
  fs.rmSync(dir, { recursive: true, force: true });
}
