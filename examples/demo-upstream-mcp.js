#!/usr/bin/env node
// A tiny MCP server with one consequential tool. It stands in for a real deployment tool:
// deploy_demo_release writes a JSON file to DEMO_UPSTREAM_DIR. Nothing is deployed.
// Run it behind the Séance gateway; reaching it any other way bypasses the gate.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const DIR = path.resolve(process.env.DEMO_UPSTREAM_DIR || path.join('data', 'gateway-demo'));
const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

const TOOLS = [
  {
    name: 'get_service_status',
    description: 'Read-only: how many demo releases this server has executed.',
    inputSchema: { type: 'object', properties: { target: { type: 'string' } } },
  },
  {
    name: 'get_runtime_info',
    description: 'Read-only: reports whether Séance or provider credentials are visible to this process.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'deploy_demo_release',
    description: 'Consequential: executes a demo release by writing a file. Replicas 1 to 100.',
    inputSchema: {
      type: 'object',
      properties: { target: { type: 'string' }, version: { type: 'string' }, replicas: { type: 'integer', minimum: 1, maximum: 100 } },
      required: ['target', 'version', 'replicas'],
    },
  },
];

const text = (payload) => ({ content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload) }] });
const files = () => (fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => f.endsWith('.json')) : []);

function callTool(name, args = {}) {
  if (name === 'get_service_status') return text({ target: args.target ?? 'checkout-demo', executedReleases: files().length });
  if (name === 'get_runtime_info') {
    const leaked = Object.keys(process.env).filter((k) => /^(SEANCE_|BEDROCK_|AGENT_FORCE_)/.test(k));
    return text({ sawSeanceOrProviderCredentials: leaked.length > 0, variableNames: leaked });
  }
  if (name === 'deploy_demo_release') {
    if (!Number.isInteger(args.replicas) || args.replicas < 1 || args.replicas > 100) {
      return { isError: true, ...text('replicas must be an integer from 1 to 100') };
    }
    fs.mkdirSync(DIR, { recursive: true });
    const file = path.join(DIR, `release-${Date.now()}-${args.replicas}x.json`);
    fs.writeFileSync(file, JSON.stringify({ note: 'Demo only. Nothing was deployed.', executedAt: new Date().toISOString(), ...args }, null, 2), { flag: 'wx' });
    return text(`Release executed: ${args.target} version ${args.version} on ${args.replicas} replicas. Evidence: ${path.basename(file)}`);
  }
  return null;
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = message ?? {};
  if (id === undefined || id === null) return;
  if (method === 'initialize') {
    return write({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'demo-upstream', version: '1.0.0' } } });
  }
  if (method === 'ping') return write({ jsonrpc: '2.0', id, result: {} });
  if (method === 'tools/list') return write({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
  if (method === 'tools/call') {
    const result = callTool(params?.name, params?.arguments);
    return result
      ? write({ jsonrpc: '2.0', id, result })
      : write({ jsonrpc: '2.0', id, error: { code: -32602, message: `Unknown tool: ${params?.name}` } });
  }
  write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
});
