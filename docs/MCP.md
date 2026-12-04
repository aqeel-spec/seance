# Séance MCP bridge

`src/mcp.js` is an MCP server that lets an MCP host (Kiro, Claude Desktop and others) ask a human for a pact before a risky action. It is a thin client of the Séance HTTP server: it holds no state and never writes the data file. The HTTP server must be running (`npm start`) for the tools to work.

- Transport: stdio, JSON-RPC 2.0, one JSON message per line.
- stdout carries protocol messages only. Diagnostics go to stderr (for example `[seance-mcp] ready; gate at http://localhost:6660`).
- Methods handled: `initialize`, `ping`, `tools/list`, `tools/call`. Other requests get JSON-RPC error `-32601`.
- Notifications (messages without an `id`, or with `id: null`) never get a response, whatever their method.
- A line that parses as JSON but is not an object (an array, a number, a string or `null`) gets error `-32600` with `id: null`. Batches are therefore not supported.
- Run demo mode by hand with `npm run mcp`. Run secure local mode with `npm run mcp:env`, which loads the ignored root `.env` file. `package.json` also declares it as the `seance-mcp` bin.

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `SEANCE_URL` | `http://localhost:6660` | Base URL of the Séance HTTP server. Also returned to the agent as `reviewUrl`. |
| `SEANCE_AGENT_KEY` | `demo-agent-key` | Sent as `x-seance-agent-key`. |
| `SEANCE_AGENT_NAME` | `kiro-agent` | Sent as `x-seance-agent`. Only used in demo mode; with configured keys the server takes the name bound to the key. |

The server is in demo mode when it has no keys configured. With configured keys on the server, set `SEANCE_AGENT_KEY` to the key of a named agent from `SEANCE_AGENT_KEYS`. The default demo key is rejected (`unauthorized`) once the server runs with configured keys.

## Use a hosted server without cloning the repository

Any running Séance server serves the bridge and the SDK as two single files, with its own address filled in as the default `SEANCE_URL`:

```
curl -O https://seance.scribeflow.tech/seance-mcp.mjs -O https://seance.scribeflow.tech/seance-client.mjs
```

Keep both files in the same folder; the bridge imports the SDK file next to it. Then point your MCP host at the full path of `seance-mcp.mjs`, as in [`mcp.live.json`](mcp.live.json). Set `SEANCE_AGENT_NAME` to something unique to you. On the public demo the key is the published `demo-agent-key`; on a server with named keys, use the agent key its administrator gave you.

The served files come from the repository's `src/mcp.js` and `src/client.js` with the default address swapped. Set `SEANCE_PUBLIC_URL` on the server to pin that address; otherwise it is taken from the request, and a public host name is assumed to be https.

The repository's own defaults stay `http://localhost:6660`, because someone running from a clone is almost always running the server on the same machine.

## Configure in Kiro

Kiro reads MCP servers from `.kiro/settings/mcp.json` in the workspace, or from `~/.kiro/settings/mcp.json` for all workspaces. The template is `docs/mcp.example.json`:

```json
{
  "mcpServers": {
    "seance": {
      "command": "node",
      "args": ["--env-file=.env", "src/mcp.js"],
      "disabled": false,
      "autoApprove": ["seance_pact_status", "seance_verify_ledger"]
    }
  }
}
```

Steps:

1. Copy `.env.example` to `.env`, generate unique values for every `CHANGE_ME` key, and keep `.env` uncommitted. This workspace already has an ignored local `.env` with generated development keys.
2. Start the secure gate: `npm run start:env`.
3. Copy `docs/mcp.example.json` to `.kiro/settings/mcp.json`, or merge the `seance` entry into an existing file. This session was not permitted to edit that Kiro settings file automatically.
4. If Séance lives in another workspace, replace `.env` and `src/mcp.js` with absolute paths. Relative paths only work when the MCP process starts in this repository root.

The env-file approach keeps `SEANCE_AGENT_KEY` out of committed MCP configuration. Production deployments should use the platform secret store instead of a file.

`autoApprove` only skips Kiro's own confirmation prompt for the two read-only tools. It has no effect on pact approval, which always happens in Séance.

## Expected agent workflow

The `initialize` response includes this instruction for the host: before any destructive, production, financial, credential or external-communication action, call `seance_request_pact`, wait for approval, then call `seance_redeem_pact` with identical arguments, and never run the action if the pact was not redeemed.

1. `seance_request_pact` with the exact action.
2. If `status` is `pending`, call `seance_wait_for_pact` (repeat if it is still `pending` after the timeout).
3. If `status` is `approved`, call `seance_redeem_pact` with the same `tool`, `target`, `environment` and `args`.
4. Run the action only if the redeem result has `mayProceed: true`.

## Tool result format

Every pact tool returns a summary of the pact as JSON text:

```json
{
  "id": "pact_3f1c2a9e-8b7d-4c3a-9f10-2b6e5d4c3a21",
  "status": "pending",
  "risk": "high",
  "riskReasons": ["Changes something in production", "Changes what is running for users"],
  "approvals": "0/1",
  "actionHash": "9b0e...64 hex chars",
  "expiresAt": "2026-12-03T11:00:00.000Z",
  "reviewUrl": "http://localhost:6660"
}
```

`rejection` (`{reviewer, note, at}`) is added when the pact was rejected and `breach` (`{at, attemptedHash, changes}`) when it was broken.

When the HTTP call fails, the tool result has `isError: true` and the text is `<code>: <message>`, followed by the error `details` as JSON when present. The codes are the HTTP API error codes listed in [API.md](API.md#error-codes). If the server cannot be reached (the underlying network error is `ECONNREFUSED`, `ENOTFOUND`, `ETIMEDOUT`, `ECONNRESET` or `EAI_AGAIN`), the message ends with `(is the Séance server running at <url>? Check SEANCE_URL)`, where `<url>` is the configured `SEANCE_URL`.

## Tools

### seance_request_pact

Ask a human to approve an action before running it. With the shipped policy, low and medium risk actions are approved by policy immediately; high and critical ones wait for named reviewers. A tool that no policy rule recognises is high risk and needs one reviewer (see [POLICY.md](POLICY.md)).

Input schema:

```json
{
  "type": "object",
  "properties": {
    "tool": { "type": "string", "description": "Name of the action you intend to run, e.g. deploy_service, send_email, drop_table, run_shell" },
    "target": { "type": "string", "description": "What the action touches: service, table, recipient list, file path, branch" },
    "environment": { "type": "string", "description": "Where it runs: local, staging, production" },
    "args": { "type": "object", "description": "The exact arguments you will use. Approval is bound to these values." },
    "justification": { "type": "string", "description": "Why this action is needed, for the reviewer" }
  },
  "required": ["tool", "target", "environment", "args", "justification"]
}
```

Calls `POST /api/pacts`. The server validates the fields (see [API.md](API.md#post-apipacts)).

Example call:

```json
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"seance_request_pact","arguments":{"tool":"deploy_service","target":"checkout-web","environment":"production","args":{"version":"2026.12.03-rc2","replicas":3},"justification":"Ship the checkout timeout fix."}}}
```

Example response (the `text` field holds the summary shown above):

```json
{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"{\n  \"id\": \"pact_3f1c2a9e-...\",\n  \"status\": \"pending\",\n  \"risk\": \"high\",\n  ...\n}"}]}}
```

### seance_pact_status

Check the current status of a pact (`pending`, `approved`, `redeemed`, `rejected`, `expired`, `broken`). Calls `GET /api/pacts/:id`.

Input schema:

```json
{ "type": "object", "properties": { "id": { "type": "string" } }, "required": ["id"] }
```

Example call:

```json
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"seance_pact_status","arguments":{"id":"pact_3f1c2a9e-8b7d-4c3a-9f10-2b6e5d4c3a21"}}}
```

Example response text:

```json
{ "id": "pact_3f1c2a9e-...", "status": "approved", "risk": "high", "approvals": "1/1", "...": "..." }
```

### seance_wait_for_pact

Wait for a human to decide a pending pact, then return its status. It polls `GET /api/pacts/:id` every 2 seconds until the status is no longer `pending` or the timeout passes. On timeout it returns the summary with `status: "pending"`; it does not raise an error.

Input schema:

```json
{
  "type": "object",
  "properties": {
    "id": { "type": "string" },
    "timeoutSeconds": { "type": "number", "minimum": 1, "maximum": 120 }
  },
  "required": ["id"]
}
```

`timeoutSeconds` defaults to 60 and is clamped to 1-120.

Example call:

```json
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"seance_wait_for_pact","arguments":{"id":"pact_3f1c2a9e-8b7d-4c3a-9f10-2b6e5d4c3a21","timeoutSeconds":120}}}
```

Example response text after a rejection:

```json
{
  "id": "pact_3f1c2a9e-...",
  "status": "rejected",
  "risk": "high",
  "approvals": "0/1",
  "...": "...",
  "rejection": { "reviewer": "alice", "note": "Wait for the change freeze to end", "at": "2026-12-03T10:02:00.000Z" }
}
```

### seance_redeem_pact

Redeem an approved pact immediately before running the action. Send exactly the same `tool`, `target`, `environment` and `args`. If anything differs, the pact breaks and a new one is needed. Each pact authorises one execution. Calls `POST /api/pacts/:id/redeem`.

Input schema:

```json
{
  "type": "object",
  "properties": {
    "id": { "type": "string" },
    "tool": { "type": "string" },
    "target": { "type": "string" },
    "environment": { "type": "string" },
    "args": { "type": "object" }
  },
  "required": ["id", "tool", "target", "environment", "args"]
}
```

(`tool`, `target`, `environment` and `args` carry the same descriptions as in `seance_request_pact`.)

Example call:

```json
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"seance_redeem_pact","arguments":{"id":"pact_3f1c2a9e-8b7d-4c3a-9f10-2b6e5d4c3a21","tool":"deploy_service","target":"checkout-web","environment":"production","args":{"version":"2026.12.03-rc2","replicas":3}}}}
```

Example response text on success:

```json
{ "id": "pact_3f1c2a9e-...", "status": "redeemed", "risk": "high", "approvals": "1/1", "...": "...", "mayProceed": true }
```

Example response when `args.replicas` was changed to 30 (`isError: true`):

```
pact_broken: The action differs from what was approved. The pact is void; request a new one.
{
  "changes": [
    { "path": "args.replicas", "change": "changed", "before": 3, "after": 30 }
  ]
}
```

### seance_verify_ledger

Verify the hash chain of the audit ledger and report whether any past event was altered. Calls `GET /api/ledger/verify`.

Input schema:

```json
{ "type": "object", "properties": {} }
```

Example call:

```json
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"seance_verify_ledger","arguments":{}}}
```

Example response text:

```json
{ "ok": true, "length": 42, "headHash": "..." }
```

or, if tampered:

```json
{ "ok": false, "length": 42, "brokenAt": 17, "reason": "Event #17 content was altered after it was written" }
```

## Protocol errors

These are JSON-RPC errors, not tool results:

| Code | When |
| --- | --- |
| `-32700` | A line is not valid JSON (`id` is `null`) |
| `-32600` | The message is valid JSON but not an object (`id` is `null`) |
| `-32601` | Unknown method in a request |
| `-32602` | `tools/call` with an unknown tool name |
| `-32603` | Unexpected failure inside the bridge while handling a request |

Notifications never produce any of these.

## Quick manual test

With the server running:

```sh
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | node src/mcp.js
```

`initialize` replies with `serverInfo: {"name":"seance","version":"1.0.0"}`, the `tools` capability and the instruction text. The protocol version echoes the one the client sent, or `2025-06-18` if none was sent.
