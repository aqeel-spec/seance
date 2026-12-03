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
const serverEnv = { ...process.env, PORT: String(serverPort), HOST: '127.0.0.1', SEANCE_DATA_FILE: path.join(tempDir, 'seance.json') };
delete serverEnv.SEANCE_AGENT_KEYS;
delete serverEnv.SEANCE_REVIEWER_KEYS;

const server = spawn(process.execPath, ['src/server.js'], { cwd: root, env: serverEnv, stdio: ['ignore', 'pipe', 'pipe'] });
let serverOutput = '';
server.stdout.on('data', (chunk) => (serverOutput += chunk));
server.stderr.on('data', (chunk) => (serverOutput += chunk));
let browser;
let cdp;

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
