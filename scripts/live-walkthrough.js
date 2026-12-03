// Visible, paced walkthrough of a live agent run against the RUNNING Séance server.
//   npm run start:env                         (terminal 1)
//   node --env-file=.env scripts/live-walkthrough.js   (terminal 2)
// Opens a headed Edge/Chrome window, signs in as a reviewer from SEANCE_REVIEWER_KEYS,
// starts a run, approves each pact through the UI, and leaves the window open.
// Options: WALKTHROUGH_REVIEWER (default reviewer-alice), WALKTHROUGH_PROVIDER (scripted|live),
//          WALKTHROUGH_ENGINE (local|agent-force), WALKTHROUGH_PAUSE_MS (default 1800).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const BASE = process.env.SEANCE_URL || 'http://127.0.0.1:6660';
const REVIEWER = process.env.WALKTHROUGH_REVIEWER || 'reviewer-alice';
const PROVIDER = process.env.WALKTHROUGH_PROVIDER || 'scripted';
const ENGINE = process.env.WALKTHROUGH_ENGINE || 'local';
const PAUSE = Number(process.env.WALKTHROUGH_PAUSE_MS) || 1800;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (msg) => console.log(`${new Date().toLocaleTimeString()}  ${msg}`);

function reviewerKey() {
  const spec = process.env.SEANCE_REVIEWER_KEYS;
  if (!spec) return { key: 'demo-reviewer-key', name: 'Morticia' }; // demo mode
  const entry = spec.split(',').map((s) => s.trim()).find((s) => s.startsWith(`${REVIEWER}:`));
  if (!entry) throw new Error(`${REVIEWER} is not in SEANCE_REVIEWER_KEYS`);
  return { key: entry.slice(entry.indexOf(':') + 1), name: REVIEWER };
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function browserPath() {
  const found = [
    process.env.BROWSER_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean).find((p) => fs.existsSync(p));
  if (!found) throw new Error('No Edge/Chrome found. Set BROWSER_PATH.');
  return found;
}

async function waitFor(fn, label, timeout = 30_000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (err) { last = err; }
    await sleep(150);
  }
  throw new Error(`Timed out: ${label}${last ? ` (${last.message})` : ''}`);
}

class Cdp {
  constructor(url) { this.ws = new WebSocket(url); this.id = 0; this.pending = new Map(); }
  async open() {
    await new Promise((res, rej) => { this.ws.addEventListener('open', res, { once: true }); this.ws.addEventListener('error', rej, { once: true }); });
    this.ws.addEventListener('message', ({ data }) => {
      const m = JSON.parse(data);
      const p = m.id && this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
    });
  }
  call(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async js(expression) {
    const r = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  }
}

const { key, name } = reviewerKey();
const api = async (p, init = {}) => {
  const res = await fetch(new URL(p, BASE), { ...init, headers: { 'content-type': 'application/json', 'x-seance-reviewer-key': key, ...(init.headers || {}) } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message || `HTTP ${res.status}`);
  return body;
};

// Fail early with a clear message if the server or the chosen options are not ready.
const cfg = await api('/api/orchestrator');
if (!cfg.enabled) throw new Error(`Live runs are disabled: ${cfg.reason}`);
const engine = cfg.engines.find((e) => e.id === ENGINE);
const provider = cfg.providers.find((p) => p.id === PROVIDER);
if (!engine?.available) throw new Error(`Engine ${ENGINE} unavailable: ${engine?.reason}`);
if (!provider?.available) throw new Error(`Provider ${PROVIDER} unavailable: ${provider?.reason}`);
const active = (await api('/api/runs')).runs.find((r) => ['running', 'waiting_human'].includes(r.status));
if (active) {
  say(`Cancelling an earlier unfinished run ${active.id.slice(4, 12)} so a fresh one can start`);
  await api(`/api/runs/${active.id}/cancel`, { method: 'POST', body: JSON.stringify({ reviewer: name }) });
  await waitFor(async () => !['running', 'waiting_human'].includes((await api(`/api/runs/${active.id}`)).run.status), 'earlier run to stop');
}

const port = await freePort();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'seance-walkthrough-'));
const browser = spawn(browserPath(), [
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
  '--window-size=1500,1000', '--window-position=40,20', 'about:blank',
], { detached: true, stdio: 'ignore' });
browser.unref();

const targets = await waitFor(async () => {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  return list.find((t) => t.type === 'page') ? list : null;
}, 'browser DevTools endpoint');
const cdp = new Cdp(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
await cdp.open();
await cdp.call('Page.enable');
await cdp.call('Runtime.enable');

say(`Opening ${BASE}`);
await cdp.call('Page.navigate', { url: BASE });
await waitFor(() => cdp.js("document.readyState === 'complete' && !!document.querySelector('#reviewer-key')"), 'page load');
await sleep(PAUSE);

say(`Signing in as ${name}`);
await cdp.js(`(() => {
  const n = document.querySelector('#reviewer-name'); n.value = ${JSON.stringify(name)}; n.dispatchEvent(new Event('input'));
  const k = document.querySelector('#reviewer-key'); k.value = ${JSON.stringify(key)}; k.dispatchEvent(new Event('change'));
})()`);
await waitFor(() => cdp.js("document.querySelector('#ledger-badge').classList.contains('ok')"), 'ledger badge to verify');
await sleep(PAUSE);

say('Opening the Live agent run tab');
await cdp.js("document.querySelector('#tab-run').click()");
await waitFor(() => cdp.js("!document.querySelector('#run-start').disabled"), 'run form to be ready');
await cdp.js(`(() => {
  for (const [id, v] of [['#run-engine', ${JSON.stringify(ENGINE)}], ['#run-provider', ${JSON.stringify(PROVIDER)}]]) {
    const s = document.querySelector(id); s.value = v; s.dispatchEvent(new Event('change'));
  }
})()`);
await sleep(PAUSE);

say(`Starting the run (engine ${ENGINE}, reasoning ${PROVIDER})`);
await cdp.js("document.querySelector('#run-start').click()");
const runId = await waitFor(async () => (await api('/api/runs')).runs[0]?.id, 'run to be created');

const approve = async (round) => {
  const pactId = await waitFor(async () => {
    const { run } = await api(`/api/runs/${runId}`);
    if (['failed', 'cancelled'].includes(run.status)) throw new Error(`Run ${run.status}: ${run.error}`);
    return run.status === 'waiting_human' ? run.waitingFor : null;
  }, `approval request ${round}`, 180_000);
  await waitFor(() => cdp.js("!!document.querySelector('.run-callout')"), 'decision callout');
  say(`Agents paused for human decision ${round} (pact ${pactId.slice(5, 13)})`);
  await cdp.js("document.querySelector('.run-callout').scrollIntoView({behavior:'smooth', block:'center'})");
  await sleep(PAUSE * 1.5);
  await cdp.js("document.querySelector('.run-callout button').click()");
  const card = `[data-pact-id="${pactId}"]`;
  await waitFor(() => cdp.js(`!!document.querySelector('${card} .approve')`), 'pact card in the review queue');
  await cdp.js(`document.querySelector('${card}').scrollIntoView({behavior:'smooth', block:'center'})`);
  await cdp.js(`document.querySelector('${card} details').open = true`);
  say('Reviewing the exact action on its card');
  await sleep(PAUSE * 1.5);
  await cdp.js(`document.querySelector('${card} .approve').click()`);
  await waitFor(() => cdp.js("document.querySelector('#decision-dialog').open"), 'approval dialog');
  await cdp.js(`document.querySelector('#decision-note').value = ${JSON.stringify(`Live walkthrough approval ${round}`)}`);
  await sleep(PAUSE);
  say(`Approving the exact action (${round})`);
  await cdp.js("document.querySelector('#decision-submit').click()");
  await waitFor(() => cdp.js("!document.querySelector('#decision-dialog').open"), 'dialog to close');
  await sleep(PAUSE);
  await cdp.js("document.querySelector('#tab-run').click()");
};

await approve(1);
const { run: mid } = await api(`/api/runs/${runId}`);
if (mid.includeDriftTest) await approve(2);

const final = await waitFor(async () => {
  const { run } = await api(`/api/runs/${runId}`);
  return ['completed', 'failed', 'cancelled'].includes(run.status) ? run : null;
}, 'run to finish', 180_000);
await sleep(PAUSE);
await cdp.js("(document.querySelector('.artifact-card') || document.querySelector('.run-summary')).scrollIntoView({behavior:'smooth', block:'center'})");

console.log('');
say(`Run ${final.status}${final.outcome ? ` (${final.outcome})` : ''}${final.error ? `: ${final.error}` : ''}`);
for (const s of final.steps) console.log(`   ${String(s.n).padStart(2)}. [${s.status.padEnd(7)}] ${s.agent.padEnd(13)} ${s.title}`);
if (final.artifact) say(`Artifact ${final.artifact.name}, sha256 ${final.artifact.checksum.slice(0, 16)}…`);
say('The browser window stays open. Close it when you are done.');
cdp.ws.close();
process.exit(final.status === 'completed' ? 0 : 1);
