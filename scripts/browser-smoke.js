// Live browser smoke test using Edge/Chrome DevTools Protocol and Node built-ins only.
// It verifies sidebar focus/scroll, a real browser approval, SSE-driven counts and ledger rendering.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const socket = net.createServer();
    socket.on('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const { port } = socket.address();
      socket.close(() => resolve(port));
    });
  });
}

function browserPath() {
  const candidates = [
    process.env.BROWSER_PATH,
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean);
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error('No Edge/Chrome binary found. Set BROWSER_PATH.');
  return found;
}

async function waitFor(fn, message, timeout = 12_000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) { lastError = error; }
    await sleep(100);
  }
  throw new Error(`${message}${lastError ? `: ${lastError.message}` : ''}`);
}

class Cdp {
  constructor(url) {
    this.socket = new WebSocket(url);
    this.nextId = 0;
    this.pending = new Map();
  }

  async open() {
    await new Promise((resolve, reject) => {
      this.socket.addEventListener('open', resolve, { once: true });
      this.socket.addEventListener('error', reject, { once: true });
    });
    this.socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (!message.id) return;
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message));
      else pending.resolve(message.result);
    });
  }

  call(method, params = {}) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const result = await this.call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  }

  close() { this.socket.close(); }
}

const serverPort = await freePort();
const debugPort = await freePort();
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seance-browser-'));
const serverEnv = {
  ...process.env,
  PORT: String(serverPort),
  HOST: '127.0.0.1',
  SEANCE_DATA_FILE: path.join(tempDir, 'seance.json'),
  DEMO_ADAPTER_ENABLED: 'true',
  DEMO_ARTIFACT_DIR: path.join(tempDir, 'artifacts'),
  LLM_PROVIDER: 'scripted',
  ORCHESTRATOR_POLL_MS: '200',
};
delete serverEnv.SEANCE_AGENT_KEYS;
delete serverEnv.SEANCE_REVIEWER_KEYS;

const server = spawn(process.execPath, ['src/server.js'], { cwd: root, env: serverEnv, stdio: ['ignore', 'pipe', 'pipe'] });
let serverOutput = '';
server.stdout.on('data', (chunk) => (serverOutput += chunk));
server.stderr.on('data', (chunk) => (serverOutput += chunk));
let browser;
let cdp;
let secureServer;

try {
  await waitFor(async () => (await fetch(`http://127.0.0.1:${serverPort}/api/health`)).ok, 'Séance server did not become healthy');

  browser = spawn(browserPath(), [
    '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions',
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${path.join(tempDir, 'browser')}`, 'about:blank',
  ], { stdio: 'ignore' });

  const pages = await waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
    const targets = await response.json();
    return targets.find((target) => target.type === 'page') ? targets : null;
  }, 'Browser DevTools endpoint did not become ready');

  cdp = new Cdp(pages.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await cdp.open();
  await cdp.call('Page.enable');
  await cdp.call('Runtime.enable');
  await cdp.call('Page.navigate', { url: `http://127.0.0.1:${serverPort}/` });
  await waitFor(() => cdp.evaluate("document.querySelector('#summon') && !document.querySelector('#summon').hidden"), 'Demo UI did not boot');

  await cdp.evaluate("document.querySelector('#summon').click()");
  await waitFor(() => cdp.evaluate("document.querySelector('#count-pending').textContent === '3'"), 'Demo requests did not arrive through the browser');
  console.log('✓ demo requests reached the live browser');

  for (const name of ['sealed', 'closed', 'ledger', 'how', 'pending']) {
    await cdp.evaluate(`document.querySelector('#tab-${name}').click()`);
    await waitFor(() => cdp.evaluate(`document.activeElement.id === 'panel-${name}' && !document.querySelector('#panel-${name}').hidden && document.querySelector('#panel-${name}').getBoundingClientRect().top >= 0 && document.querySelector('#panel-${name}').getBoundingClientRect().top < 120`), `${name} tab did not focus and scroll to its panel`);
  }
  console.log('✓ every sidebar tab focuses and scrolls to its detail panel');

  await cdp.evaluate("document.querySelector('.pact.risk-high .approve').click()");
  await waitFor(() => cdp.evaluate("document.querySelector('#decision-dialog').open"), 'Approval dialog did not open');
  await cdp.evaluate("document.querySelector('#decision-note').value='Browser smoke approval';document.querySelector('#decision-submit').click()");
  await waitFor(() => cdp.evaluate("!document.querySelector('#decision-dialog').open && document.querySelector('#count-pending').textContent === '2' && document.querySelector('#count-sealed').textContent === '3'"), 'Approval did not update the UI in real time');
  console.log('✓ human approval updated queue counts in real time');

  await cdp.evaluate("document.querySelector('#tab-ledger').click()");
  await waitFor(() => cdp.evaluate("document.querySelectorAll('#ledger-rows tr').length >= 9"), 'Ledger did not render new approval events');
  console.log('✓ audit ledger rendered the browser decision');

  await cdp.evaluate("document.querySelector('#list-sealed .proof').click()");
  await waitFor(() => cdp.evaluate("document.querySelector('#proof-dialog').open && document.querySelector('#proof-json').textContent.includes('seance-pact-receipt')"), 'Proof receipt did not open');
  await cdp.evaluate("document.querySelector('#proof-dialog').close()");
  console.log('✓ proof receipt opened from a pact card');

  // Full live agent run, approved by a human through the UI.
  const approveRunPact = async (reviewer) => {
    await cdp.evaluate(`document.querySelector('#reviewer-name').value=${JSON.stringify(reviewer)};document.querySelector('#reviewer-name').dispatchEvent(new Event('input'))`);
    await cdp.evaluate("document.querySelector('.run-callout button').click()");
    await waitFor(() => cdp.evaluate("[...document.querySelectorAll('#list-pending .pact')].some(c => c.getAttribute('aria-label').startsWith('deploy_demo_release'))"), 'Run pact did not reach the review queue');
    await cdp.evaluate("[...document.querySelectorAll('#list-pending .pact')].find(c => c.getAttribute('aria-label').startsWith('deploy_demo_release')).querySelector('.approve').click()");
    await waitFor(() => cdp.evaluate("document.querySelector('#decision-dialog').open"), 'Run approval dialog did not open');
    await cdp.evaluate("document.querySelector('#decision-submit').click()");
    await waitFor(() => cdp.evaluate("!document.querySelector('#decision-dialog').open"), 'Run approval dialog did not close');
    await cdp.evaluate("document.querySelector('#tab-run').click()");
  };

  await cdp.evaluate("document.querySelector('#tab-run').click()");
  await waitFor(() => cdp.evaluate("!document.querySelector('#run-start').disabled"), 'Run form did not become ready');
  await cdp.evaluate("document.querySelector('#run-start').click()");
  await waitFor(() => cdp.evaluate("!!document.querySelector('.run-callout')"), 'Run did not pause for the first human approval');
  console.log('✓ live run planned, proposed, reviewed and paused for a human');
  await approveRunPact('Morticia');
  await waitFor(() => cdp.evaluate("[...document.querySelectorAll('.run-step.blocked')].length === 2 && !!document.querySelector('.run-callout')"), 'Wrong-agent and drift refusals did not appear, or the run did not pause again');
  console.log('✓ Séance refused the wrong agent and the drifted arguments');
  await approveRunPact('Gomez');
  await waitFor(() => cdp.evaluate("document.querySelector('.run-status').textContent === 'Completed' && !!document.querySelector('.artifact-card') && document.querySelectorAll('.run-step.blocked').length === 3"), 'Run did not complete with an artifact and a refused replay', 20_000);
  console.log('✓ protected adapter wrote one artifact; replay refused; ledger verified');
  const artifacts = fs.readdirSync(path.join(tempDir, 'artifacts'));
  if (artifacts.length !== 1) throw new Error(`Expected exactly one artifact, found ${artifacts.length}`);
  // Secure mode with a stale demo key left in the browser: the page must ask for a key, not claim "all caught up".
  const securePort = await freePort();
  secureServer = spawn(process.execPath, ['src/server.js'], {
    cwd: root,
    env: {
      ...serverEnv,
      PORT: String(securePort),
      SEANCE_DATA_FILE: path.join(tempDir, 'secure.json'),
      SEANCE_AGENT_KEYS: 'release-agent:agent-key-000000000001,audit-agent:agent-key-000000000002',
      SEANCE_REVIEWER_KEYS: 'reviewer-zed:reviewer-key-0000000001',
    },
    stdio: 'ignore',
  });
  await waitFor(async () => (await fetch(`http://127.0.0.1:${securePort}/api/health`)).ok, 'Secure server did not become healthy');
  await cdp.call('Page.addScriptToEvaluateOnNewDocument', { source: "sessionStorage.setItem('seance.key','demo-reviewer-key');sessionStorage.setItem('seance.reviewer','Morticia')" });
  await cdp.call('Page.navigate', { url: `http://127.0.0.1:${securePort}/` });
  await waitFor(() => cdp.evaluate("!!document.querySelector('#list-pending .empty h3') && document.querySelector('#list-pending .empty h3').textContent.startsWith('Sign in')"), 'Secure mode did not ask for a key');
  if (await cdp.evaluate("document.querySelector('#list-pending').textContent.includes('all caught up')")) throw new Error('Signed-out page claimed "all caught up"');
  if ((await cdp.evaluate("document.querySelector('#reviewer-key').value")) !== '') throw new Error('The stale demo key was not cleared');
  console.log('✓ secure mode asks for a key and clears a stale demo key');
  await cdp.evaluate("(() => { const k = document.querySelector('#reviewer-key'); k.value = 'reviewer-key-0000000001'; k.dispatchEvent(new Event('change')); })()");
  await waitFor(() => cdp.evaluate("document.querySelector('#reviewer-name').value === 'reviewer-zed' && document.querySelector('#reviewer-name').readOnly && document.querySelector('#list-pending .empty h3').textContent.includes('caught up')"), 'Valid key did not sign in and bind the name');
  await cdp.evaluate("document.querySelector('#ai-test').click()");
  await waitFor(() => cdp.evaluate("document.activeElement.id === 'panel-run'"), 'Test with AI agents did not open the run tab');
  console.log('✓ a valid key signs in, binds the reviewer name, and the AI test button opens the run tab');
  console.log('Live browser smoke test passed.');
} catch (error) {
  console.error(error.message);
  if (serverOutput) console.error(serverOutput);
  process.exitCode = 1;
} finally {
  if (cdp) {
    try { await cdp.call('Browser.close'); } catch { /* browser may already be gone */ }
    cdp.close();
  }
  await sleep(300);
  if (browser?.exitCode === null) {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(browser.pid), '/T', '/F'], { stdio: 'ignore' });
    else browser.kill('SIGKILL');
  }
  if (server.exitCode === null) server.kill();
  if (secureServer && secureServer.exitCode === null) secureServer.kill();
  await sleep(300);
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
      break;
    } catch (error) {
      if (attempt === 19) console.warn(`Browser test passed, but temporary profile cleanup was deferred: ${error.code}`);
      else await sleep(200);
    }
  }
}
