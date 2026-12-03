// Shared test helpers: temp dirs, free ports, spawning the HTTP server, a tiny HTTP client.
// Never uses port 6660 and never touches the repository's data/ directory.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const POLICY_FILE = path.join(ROOT, 'config', 'policy.json');
export const AGENT_KEY = 'demo-agent-key';
export const REVIEWER_KEY = 'demo-reviewer-key';

export function tempDir(prefix = 'seance-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeDir(dir) {
  // Only ever remove directories we created under the OS temp dir.
  if (dir && path.resolve(dir).startsWith(path.resolve(os.tmpdir()))) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => (port === 6660 ? freePort().then(resolve, reject) : resolve(port)));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Spawns src/server.js on a random port with a temp data file. Resolves once /api/health answers.
export async function startServer({ dataFile, env = {} } = {}) {
  const dir = dataFile ? null : tempDir();
  const file = dataFile ?? path.join(dir, 'seance.json');
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      SEANCE_DATA_FILE: file,
      SEANCE_POLICY_FILE: POLICY_FILE,
      SEANCE_WRITE_LIMIT: '100000',
      SEANCE_AGENT_KEYS: '',
      SEANCE_REVIEWER_KEYS: '',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const baseUrl = `http://127.0.0.1:${port}`;

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode}):\n${output}`);
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) break;
    } catch {
      /* not up yet */
    }
    await sleep(100);
  }
  if (Date.now() >= deadline) {
    child.kill();
    throw new Error(`server did not become healthy:\n${output}`);
  }

  return {
    baseUrl,
    port,
    dataFile: file,
    child,
    output: () => output,
    async stop() {
      if (child.exitCode === null) {
        const exited = new Promise((r) => child.once('exit', r));
        child.kill();
        await exited;
      }
      removeDir(dir);
    },
  };
}

// Runs a script to completion and returns { code, stdout, stderr }.
export function runToExit(args, env = {}, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`process did not exit within ${timeoutMs} ms:\n${stdout}${stderr}`));
    }, timeoutMs);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

export function api(baseUrl) {
  return async function call(method, pathname, { body, headers = {}, raw } = {}) {
    const init = { method, headers: { ...headers } };
    if (raw !== undefined) init.body = raw;
    else if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers['content-type'] ??= 'application/json';
    }
    const res = await fetch(new URL(pathname, baseUrl), init);
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* static files */
    }
    return { status: res.status, headers: res.headers, json, text };
  };
}

export const agentHeaders = (name = 'kiro-agent', key = AGENT_KEY) => ({ 'x-seance-agent-key': key, 'x-seance-agent': name });
export const reviewerHeaders = (key = REVIEWER_KEY) => ({ 'x-seance-reviewer-key': key });

export const DEPLOY = Object.freeze({
  tool: 'deploy_service',
  target: 'checkout-web',
  environment: 'production',
  args: { version: '1', replicas: 3 },
  justification: 'Ship the checkout timeout fix.',
});
