#!/usr/bin/env node
// Séance MCP gateway: an enforcing proxy in front of any stdio MCP server.
//
//   agent (MCP client) <-stdio-> gateway <-stdio-> upstream MCP server
//
// The agent is configured with the gateway instead of the upstream server, so it has no
// path to the real tools. Every tools/call is turned into a Séance pact for the exact tool,
// target, environment and arguments. The call is forwarded upstream only after a human
// approval has been redeemed with those same values. Any failure blocks the call.
//
//   SEANCE_GATEWAY_UPSTREAM            required, JSON array: ["node","server.js"]
//   SEANCE_GATEWAY_ENVIRONMENT         environment recorded on pacts (default "production")
//   SEANCE_GATEWAY_TARGET              target when the call has no string args.target (default "upstream-mcp")
//   SEANCE_GATEWAY_WAIT_SECONDS        how long one call waits for a human (default 100)
//   SEANCE_GATEWAY_POLL_MS             poll interval (default 1000)
//   SEANCE_URL, SEANCE_AGENT_KEY, SEANCE_AGENT_NAME   same as the Séance MCP bridge
//
// Credentials for Séance and for AI providers are NOT passed to the upstream process.
// stdout carries protocol messages only; diagnostics go to stderr.
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { SeanceClient, SeanceError } from './client.js';
import { actionHash } from './core/canonical.js';

const env = process.env;
const BASE_URL = env.SEANCE_URL || 'http://localhost:6660';
const ENVIRONMENT = env.SEANCE_GATEWAY_ENVIRONMENT || 'production';
const DEFAULT_TARGET = env.SEANCE_GATEWAY_TARGET || 'upstream-mcp';
const WAIT_MS = (Number(env.SEANCE_GATEWAY_WAIT_SECONDS) || 100) * 1000;
const POLL_MS = Number(env.SEANCE_GATEWAY_POLL_MS) || 1000;

function fatal(message) {
  console.error(`[seance-gateway] ${message}`);
  process.exit(1);
}

function parseUpstream(spec) {
  let command;
  try {
    command = JSON.parse(spec);
  } catch {
    throw new Error('SEANCE_GATEWAY_UPSTREAM must be a JSON array such as ["node","server.js"]');
  }
  if (!Array.isArray(command) || command.length === 0 || command.some((part) => typeof part !== 'string' || !part)) {
    throw new Error('SEANCE_GATEWAY_UPSTREAM must be a non-empty JSON array of strings');
  }
  return command;
}

let upstreamCommand;
try {
  upstreamCommand = parseUpstream(env.SEANCE_GATEWAY_UPSTREAM || '');
} catch (err) {
  fatal(err.message);
}

const client = new SeanceClient({
  baseUrl: BASE_URL,
  agentKey: env.SEANCE_AGENT_KEY || 'demo-agent-key',
  agentName: env.SEANCE_AGENT_NAME || 'gateway-agent',
});

// The upstream process must not be able to impersonate the agent or reach the model providers.
const upstreamEnv = Object.fromEntries(
  Object.entries(env).filter(([key]) => !/^(SEANCE_|BEDROCK_|LLM_API_KEY|AGENT_FORCE_|OPENAI_)/.test(key)),
);
const upstream = spawn(upstreamCommand[0], upstreamCommand.slice(1), { stdio: ['pipe', 'pipe', 'inherit'], env: upstreamEnv });
upstream.on('error', (err) => fatal(`Could not start the upstream server: ${err.message}`));
upstream.on('exit', (code) => process.exit(code ?? 0));

const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const reply = (id, result) => write({ jsonrpc: '2.0', id, result });
const blockedResult = (id, text) => reply(id, { isError: true, content: [{ type: 'text', text }] });

class StillWaiting extends Error {
  constructor(pact) {
    super('Waiting for a human decision');
    this.pact = pact;
  }
}

// action key -> pact id, so an identical retry reuses the pact a human may already have approved.
const open = new Map();

async function authorize(params) {
  const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {};
  const action = {
    tool: params.name,
    target: typeof args.target === 'string' && args.target.trim() ? args.target : DEFAULT_TARGET,
    environment: ENVIRONMENT,
    args,
  };
  const key = actionHash(action); // throws on values that cannot be hashed exactly
  let pact = null;
  const known = open.get(key);
  if (known) pact = await client.getPact(known).catch(() => null);
  if (!pact || !['pending', 'approved'].includes(pact.status)) {
    pact = await client.requestPact({ ...action, justification: `The agent called ${params.name} through the Séance gateway` });
    open.set(key, pact.id);
  }
  if (pact.status === 'pending') pact = await client.waitForDecision(pact.id, { timeoutMs: WAIT_MS, intervalMs: POLL_MS });
  if (pact.status === 'pending') throw new StillWaiting(pact);
  if (pact.status !== 'approved') {
    open.delete(key);
    const why = pact.status === 'rejected' ? `${pact.rejection?.reviewer} blocked it: ${pact.rejection?.note}` : `the pact is ${pact.status}`;
    throw new Error(`Not allowed: ${why}.`);
  }
  await client.redeem(pact.id, action); // exact tool, target, environment and args, once
  open.delete(key);
  return { action, pact };
}

function explain(err, toolName) {
  if (err instanceof StillWaiting) {
    return `Nothing was executed. ${toolName} is waiting for a human to approve this exact call (pact ${err.pact.id}, risk ${err.pact.risk}). Review it at ${BASE_URL}, then retry the identical call.`;
  }
  if (err instanceof SeanceError) {
    const changes = err.details?.changes?.map((c) => `${c.path}: ${JSON.stringify(c.before)} -> ${JSON.stringify(c.after)}`).join('; ');
    return `Blocked by Séance (${err.code}): ${err.message}${changes ? ` Changed: ${changes}.` : ''} Nothing was executed.`;
  }
  const unreachable = ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN'].includes(err.cause?.code);
  if (unreachable) return `Blocked: the Séance gate is unreachable at ${BASE_URL} (check SEANCE_URL). Nothing was executed.`;
  return `Blocked: ${err.message} Nothing was executed.`;
}

const forward = (message) => upstream.stdin.write(`${JSON.stringify(message)}\n`);

async function handle(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    return write({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } });
  }
  if (message.method !== 'tools/call') return forward(message);

  const { id } = message;
  if (id === undefined || id === null) return; // a tools/call without an id is never forwarded
  const params = message.params && typeof message.params === 'object' ? message.params : {};
  try {
    const { action } = await authorize(params);
    // Forward a rebuilt message made only of what was approved, never the raw line.
    forward({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: action.tool, arguments: action.args } });
  } catch (err) {
    blockedResult(id, explain(err, String(params.name)));
  }
}

const upstreamLines = readline.createInterface({ input: upstream.stdout });
upstreamLines.on('line', (line) => process.stdout.write(`${line}\n`));

const clientLines = readline.createInterface({ input: process.stdin });
clientLines.on('line', (line) => {
  if (!line.trim()) return;
  handle(line).catch((err) => console.error('[seance-gateway]', err));
});
clientLines.on('close', () => {
  upstream.stdin.end();
  setTimeout(() => upstream.kill(), 500).unref();
});

console.error(`[seance-gateway] guarding ${upstreamCommand[0]} -> gate ${BASE_URL}, environment ${ENVIRONMENT}`);
