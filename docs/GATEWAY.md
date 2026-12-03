# Séance gateway

`src/gateway.js` is an MCP proxy that makes the gate **enforcing** instead of advisory.

```
agent (MCP client)  <-- stdio -->  Séance gateway  <-- stdio -->  your real MCP server
                                        |
                                        +-- HTTP --> Séance gate  <-- human reviewer
```

## Why it exists

The Séance MCP bridge (`src/mcp.js`) asks the agent to request a pact before acting. That depends on the agent behaving. If it holds the real tool, it can skip the request.

With the gateway, the agent is configured with the gateway only. The real server runs as a child process that the agent cannot reach, and it does not inherit Séance, Bedrock, OpenAI or Agent Force credentials. Every `tools/call` goes through the gate or does not happen.

## What it does on each `tools/call`

1. Builds the action: tool name, target (`args.target` when it is a string, otherwise `SEANCE_GATEWAY_TARGET`), environment (`SEANCE_GATEWAY_ENVIRONMENT`) and the exact `arguments`.
2. Requests a pact. The policy decides: read-only tools can pass automatically, anything unknown or consequential needs a named human.
3. Holds the call until the pact is decided, up to `SEANCE_GATEWAY_WAIT_SECONDS`.
4. Redeems the pact with those same values. A mismatch or a replay is refused by the gate.
5. Forwards a message rebuilt from what was approved (`name` and `arguments` only), not the raw line the agent sent.
6. Returns anything that went wrong as `isError: true` with "Nothing was executed" and the reason.

Other MCP methods (`initialize`, `tools/list`, `ping`, notifications) are forwarded unchanged.

## Behaviour worth knowing

- **Fail closed.** If the gate is unreachable, the pact is rejected, or the arguments cannot be hashed exactly (for example integers above 2^53), the call is blocked.
- **Slow humans.** If nobody decides within the wait, the agent gets a retryable error. An identical retry reuses the same pact, so a late approval is not wasted.
- **One approval, one call.** Repeating an executed call needs a new approval. A call with changed arguments is a different action and needs its own approval.
- **Redeem happens before forwarding.** If the upstream tool then fails, the approval is already spent. Séance authorises; it cannot make the upstream idempotent.
- **Not a sandbox.** If the agent can also run arbitrary shell commands or hold the upstream's credentials elsewhere, it can bypass the gateway. Remove those paths for the gateway to mean anything.
- **stdio upstreams only.** HTTP/SSE MCP servers are not proxied yet.

## Configure

```json
{
  "mcpServers": {
    "payments": {
      "command": "node",
      "args": ["--env-file=.env", "src/gateway.js"],
      "env": {
        "SEANCE_GATEWAY_UPSTREAM": "[\"node\",\"path/to/real-mcp-server.js\"]",
        "SEANCE_GATEWAY_ENVIRONMENT": "production",
        "SEANCE_URL": "http://127.0.0.1:6660"
      }
    }
  }
}
```

Replace the real server entry with this one. Do not leave both configured.

| Variable | Default | Meaning |
| --- | --- | --- |
| `SEANCE_GATEWAY_UPSTREAM` | required | JSON array: command and arguments of the real MCP server |
| `SEANCE_GATEWAY_ENVIRONMENT` | `production` | Environment recorded on pacts and used by policy rules |
| `SEANCE_GATEWAY_TARGET` | `upstream-mcp` | Target when a call has no string `target` argument |
| `SEANCE_GATEWAY_WAIT_SECONDS` | 100 | How long one call waits for a human |
| `SEANCE_GATEWAY_POLL_MS` | 1000 | Poll interval |
| `SEANCE_URL`, `SEANCE_AGENT_KEY`, `SEANCE_AGENT_NAME` | as for the MCP bridge | The gateway's agent identity |

## Try it

```
npm run start:env            # terminal 1
npm run demo:gateway         # terminal 2; approve and block in the browser
npm run demo:gateway -- --auto   # rehearsal: the script approves and blocks for you
```

The demo upstream (`examples/demo-upstream-mcp.js`) has one consequential tool that writes a file. Nothing is deployed.

## Policy note

Policy words match anywhere in a tool name after normalisation, so `get_release_status` is rated high risk because it contains `release`. That is the policy being cautious. Name read-only tools clearly (`get_service_status`) or add a rule to `config/policy.json`.
