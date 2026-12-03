#!/usr/bin/env node
// Séance MCP server (stdio, JSON-RPC 2.0, newline-delimited).
// Lets any MCP host (Kiro, Claude Desktop, etc.) ask a human for a pact before a risky action.
// It talks to the Séance HTTP server, which is the single writer of pact state.
// stdout carries protocol messages only; diagnostics go to stderr.
import readline from 'node:readline';
import { SeanceClient } from './client.js';

const VERSION = '1.0.0';
const BASE_URL = process.env.SEANCE_URL || 'http://localhost:6660';
const client = new SeanceClient({
  baseUrl: BASE_URL,
  agentKey: process.env.SEANCE_AGENT_KEY || 'demo-agent-key',
  agentName: process.env.SEANCE_AGENT_NAME || 'kiro-agent',
});

const actionProperties = {
  tool: { type: 'string', description: 'Name of the action you intend to run, e.g. deploy_service, send_email, drop_table, run_shell' },
  target: { type: 'string', description: 'What the action touches: service, table, recipient list, file path, branch' },
  environment: { type: 'string', description: 'Where it runs: local, staging, production' },
  args: { type: 'object', description: 'The exact arguments you will use. Approval is bound to these values.' },
};

const summarize = (p) => ({
  id: p.id,
  status: p.status,
  risk: p.risk,
  riskReasons: p.riskReasons,
  approvals: `${p.approvals.length}/${p.approvalsRequired}`,
  actionHash: p.actionHash,
  expiresAt: p.expiresAt,
  reviewUrl: BASE_URL,
  ...(p.rejection ? { rejection: p.rejection } : {}),
  ...(p.breach ? { breach: p.breach } : {}),
});

const TOOLS = [
  {
    name: 'seance_request_pact',
    description:
      'Ask a human to approve an action BEFORE you run it. Returns a pact id and status. ' +
      'Low/medium risk actions may be approved by policy immediately; high and critical ones wait for named reviewers. ' +
      'Do not run the action until the pact is approved and you have redeemed it with identical arguments.',
    inputSchema: {
      type: 'object',
      properties: { ...actionProperties, justification: { type: 'string', description: 'Why this action is needed, for the reviewer' } },
      required: ['tool', 'target', 'environment', 'args', 'justification'],
    },
    handler: async (a) => summarize(await client.requestPact(a)),
  },
  {
    name: 'seance_pact_status',
    description: 'Check the current status of a pact (pending, approved, redeemed, rejected, expired, broken).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    handler: async ({ id }) => summarize(await client.getPact(id)),
  },
  {
    name: 'seance_wait_for_pact',
    description: 'Wait up to timeoutSeconds (max 120) for a human to decide a pending pact, then return its status.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, timeoutSeconds: { type: 'number', minimum: 1, maximum: 120 } },
      required: ['id'],
    },
    handler: async ({ id, timeoutSeconds = 60 }) => {
      const ms = Math.min(Math.max(Number(timeoutSeconds) || 60, 1), 120) * 1000;
      return summarize(await client.waitForDecision(id, { timeoutMs: ms }));
    },
  },
  {
    name: 'seance_redeem_pact',
    description:
      'Redeem an approved pact immediately before running the action. Send exactly the same tool, target, environment and args. ' +
      'If anything differs the pact breaks and you must request a new one. Each pact authorizes one execution.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, ...actionProperties },
      required: ['id', 'tool', 'target', 'environment', 'args'],
    },
    handler: async ({ id, ...action }) => ({ ...summarize(await client.redeem(id, action)), mayProceed: true }),
  },
  {
    name: 'seance_verify_ledger',
    description: 'Verify the hash chain of the audit ledger and report whether any past event was altered.',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => client.verifyLedger(),
  },
];

const write = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');
const reply = (id, result) => write({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => write({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return fail(null, -32600, 'Invalid request');
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  // Notifications (no id) never get a response.
  if (!isRequest) return;
  switch (method) {
    case 'initialize':
      return reply(id, {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'seance', version: VERSION },
        instructions:
          'Before any destructive, production, financial, credential or external-communication action, call seance_request_pact, ' +
          'wait for approval, then seance_redeem_pact with identical arguments. Never run the action if the pact is not redeemed.',
      });
    case 'ping':
      return reply(id, {});
    case 'tools/list':
      return reply(id, { tools: TOOLS.map(({ handler, ...t }) => t) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return fail(id, -32602, `Unknown tool: ${params?.name}`);
      try {
        const result = await tool.handler(params.arguments || {});
        return reply(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
      } catch (err) {
        const detail = err.details ? `\n${JSON.stringify(err.details, null, 2)}` : '';
        const unreachable = ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN'].includes(err.cause?.code);
        const hint = unreachable ? ` (is the Séance server running at ${BASE_URL}? Check SEANCE_URL)` : '';
        return reply(id, {
          content: [{ type: 'text', text: `${err.code || 'error'}: ${err.message}${hint}${detail}` }],
          isError: true,
        });
      }
    }
    default:
      return fail(id, -32601, `Method not found: ${method}`);
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return fail(null, -32700, 'Parse error');
  }
  handle(msg).catch((err) => {
    console.error('[seance-mcp]', err);
    if (msg && msg.id !== undefined && msg.id !== null) fail(msg.id, -32603, 'Internal error');
  });
});
console.error(`[seance-mcp] ready; gate at ${BASE_URL}`);
