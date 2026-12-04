# Séance

**No AI agent acts without a signed pact.**

Agents already get human approval from tools such as HumanLayer and MCP gateways ([comparison](docs/COMPARISON.md)). Séance makes that approval specific. A reviewer approves one exact action, meaning the tool, target, environment and arguments, as a SHA-256 hash. One agent can use it once. If any value changes, the pact is voided. Anyone can verify the result afterwards from a receipt, offline, without trusting the server.

What is in the box:

- **Gate and review page:** the approval service and the screen where a human approves or blocks.
- **Gateway** ([docs/GATEWAY.md](docs/GATEWAY.md)): an MCP proxy that hides the real tool, so an agent cannot skip the gate.
- **Receipts** (`scripts/verify-receipt.js`): a portable proof of one approval that verifies offline.
- **Live agent run:** planner, release, QA and audit agents with separate keys try to misuse an approval while Séance refuses them.

> **Category: Costume Contest.** The séance theme maps to real state: pacts are approvals, omens are risk levels, a *broken* pact is an argument mismatch, and the *Book of the Dead* is the hash-chained audit ledger.

## Who it is for, and what is unproven

The user is a platform or security engineer who lets agents call consequential tools. Whether teams will pay for this, or want it outside their CI and change-management systems, is **unvalidated**: no customer has used it. See [docs/PRODUCT_VALIDATION.md](docs/PRODUCT_VALIDATION.md) and [docs/COMPARISON.md](docs/COMPARISON.md) for what is proven, what is not, and where competitors are ahead.

## Use the live demo from your own agent

The public demo is at **https://seance.scribeflow.tech**. You do not need to clone this repository. The server hands out the MCP bridge and the SDK itself, and each file defaults to the server it came from.

```
curl -O https://seance.scribeflow.tech/seance-mcp.mjs -O https://seance.scribeflow.tech/seance-client.mjs
```

(In Windows PowerShell use `curl.exe`. Node.js 20 or newer. No npm install.)

**With Kiro or any MCP host:** add the entry from [`docs/mcp.live.json`](docs/mcp.live.json), with the full path to `seance-mcp.mjs` and your own agent name. Ask your agent to run something risky, for example "deploy checkout-web version 2026.12.03 to production with 3 replicas". It calls `seance_request_pact` and waits. Open the site, find the request in the review queue, and approve it as a reviewer whose name differs from your agent's. The agent then calls `seance_redeem_pact` with identical arguments.

**From a script:**

```js
import { SeanceClient } from './seance-client.mjs';
const seance = new SeanceClient({ baseUrl: 'https://seance.scribeflow.tech', agentKey: 'demo-agent-key', agentName: 'my-script' });
await seance.guard({ tool: 'deploy_service', target: 'checkout-web', environment: 'production', args: { version: '2026.12.03' }, justification: 'Ship the fix' }, async (args) => deploy(args));
```

The **How it works** tab on the site shows these snippets already filled in for the address you are visiting.

> **The demo is public.** Its keys are published, and anyone who opens the site can see and approve requests. Use a throwaway agent name and never send secrets or real arguments. For real use, run your own server with named keys ([docs/DEPLOY.md](docs/DEPLOY.md)).

## See the gateway in 60 seconds

```
npm start                          # terminal 1
npm run demo:gateway -- --auto     # terminal 2
```

An agent speaks MCP to the gateway, which guards a demo server. A read-only call passes. A deploy of 3 replicas waits for a human, then runs once. A deploy of 30 needs its own approval and is blocked. Drop `--auto` to approve and block in the browser yourself.

## Run it (Node.js 20+, no install step)

```
npm start                 # http://localhost:6660, demo mode
```

Open the page and click **Summon demo spirits**. Then try these:

1. Sign the `deploy_service` pact (one reviewer, *Howl*).
2. Open **Sealed pacts**, click **Test the binding** and change `replicas` from 3 to 30. The pact breaks and the UI shows `args.replicas: 3 → 30`.
3. Have two different names sign `drop_table` (*Banshee*, critical).
4. Try signing as `kiro-agent`. You get "The requesting agent cannot decide its own pact".
5. Open **Book of the Dead** and click **Verify the chain**.

Guarded script: `npm run example:deploy`, then approve it in the browser. Add `--tamper` to see the pact break: `node examples/guarded-deploy.js 1.0 --tamper`.

## Use it from Kiro (MCP)

Copy `docs/mcp.example.json` into `.kiro/settings/mcp.json`, or merge it into your user-level config. Then start the server. Kiro gets these tools: `seance_request_pact`, `seance_wait_for_pact`, `seance_redeem_pact`, `seance_pact_status` and `seance_verify_ledger`.

## Use it from code

```js
import { SeanceClient } from './src/client.js';
const seance = new SeanceClient({ agentKey: process.env.SEANCE_AGENT_KEY, agentName: 'release-script' });
await seance.guard(
  { tool: 'deploy_service', target: 'checkout-web', environment: 'production',
    args: { version: '2026.12.03', replicas: 3 }, justification: 'Ship the fix' },
  async (args) => deploy(args)  // runs only after approval + successful redemption
);
```

## Test it with AI agents

Press **Test with AI agents** on the home page (or open **Live agent run**). For a demo or a video, use recording mode, which signs in by itself and keeps secrets off screen:

```
npm run start:demo        # http://127.0.0.1:6661, no keys to type
```

Kiro can drive and record this with the Playwright MCP server. See [docs/RECORDING.md](docs/RECORDING.md).

## Live agent run

Open **Live agent run**, press **Start live run**, and approve twice in the review queue. Planner, release, QA and audit agents (each with its own key) plan a release, ask for a pact, and then try to misuse it. Séance refuses the wrong agent, the drifted arguments and the replay. The protected adapter writes exactly one local release plan with a SHA-256 checksum; nothing is deployed.

Choose the engine (built-in or Agent Force) and the reasoning (scripted, or a live Bedrock Mantle / OpenAI-compatible model) per run. See [docs/ORCHESTRATION.md](docs/ORCHESTRATION.md).

## Secure local credentials

The private credential file is `.env` in the repository root. It is ignored by Git. Generate it from `.env.example`, then run:

```
npm run start:env   # server reads .env
npm run mcp:env     # MCP bridge reads the same release-agent identity
```

The safe template `docs/mcp.example.json` uses `node --env-file=.env`, so no real agent key is stored in Git. Kiro blocked this session from editing `.kiro/settings/mcp.json`; replace that file with the template in the editor before connecting secure mode. Keep production credentials in the hosting platform's secret store, not in `.env`.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | 6660 | HTTP port |
| `SEANCE_AGENT_KEYS` | unset (demo) | `name:key,name:key`. The key fixes the agent's identity |
| `SEANCE_REVIEWER_KEYS` | unset (demo) | `alice:key,bob:key`. The key fixes the reviewer's identity |
| `HOST` | `127.0.0.1` in demo mode, `0.0.0.0` with keys | Bind address |
| `SEANCE_DATA_FILE` | `data/seance.json` | State and ledger |
| `SEANCE_POLICY_FILE` | `config/policy.json` | Risk rules |
| `SEANCE_MAX_PACTS` | 1000 | Maximum open pacts |
| `SEANCE_WRITE_LIMIT` | 60 | Writes per IP per minute |
| `SEANCE_READ_LIMIT` | 300 | Authenticated API reads per IP per minute |
| `SEANCE_TRUST_PROXY` | `false` | Trust `X-Forwarded-For` behind a reverse proxy |
| `SEANCE_LEDGER_ANCHOR_FILE` | `<dataFile>.anchor` | Append-only ledger head anchor (detects tail truncation) |
| `SEANCE_LEDGER_HMAC_KEY` | unset | Optional HMAC secret for anchor entries |
| `AGENT_FORCE_API_URL` | `http://127.0.0.1:8000` | Future live-demo adapter endpoint |
| `AGENT_FORCE_ACCESS_TOKEN` | unset | Future short-lived, demo-project-scoped bearer token |
| `AGENT_FORCE_PROJECT_ID` | unset | Future demo project identifier |
| `DEMO_ADAPTER_ENABLED` | `false` | Keeps the unimplemented adapter disabled |

Agent Force owns its Bedrock/OpenAI provider credentials. Do not duplicate model-provider keys in Séance. The Agent Force variables above are placeholders until the enforced demo adapter is implemented.

If neither key variable is set, Séance runs in demo mode on loopback with shared, published keys, and it says so in the UI, the startup log and `/api/config`. Setting only one of the two variables, short keys (under 16 characters), or a key reused across identities stops the server at startup. So does a tampered ledger.

## Tests

```
npm test                # 96 domain, HTTP, MCP, orchestrator, gateway and receipt tests
npm run test:browser    # real Edge/Chrome: tabs, focus, approval, SSE, ledger and a full live agent run
```

## Docs

[Recording the demo](docs/RECORDING.md) · [Gateway](docs/GATEWAY.md) · [Comparison](docs/COMPARISON.md) · [Self-audit](docs/SELF_AUDIT.md) · [API](docs/API.md) · [Live agent runs](docs/ORCHESTRATION.md) · [MCP](docs/MCP.md) · [Policy](docs/POLICY.md) · [Deploy](docs/DEPLOY.md) · [Code review and fixes](docs/REVIEW.md)

## Repository map

- `.kiro/specs/seance-approval-gate/` contains the Kiro spec (requirements, design, tasks).
- `openspec/` holds the OpenSpec project file and the behavioural scenarios for each capability.
- `.kiro/steering/` holds the product, tech, security and UI steering files (UI steering is loaded by fileMatch).
- `.kiro/hooks/` has three hooks: syntax check on save, ledger integrity on stop, and a pact reminder before risky shell commands.
- `src/core/` is the domain logic. `src/server.js` is the API and UI server, `src/mcp.js` the MCP bridge, `src/client.js` the SDK.
- `docs/KIRO_WRITEUP.md` is the submission write-up draft.

## Limits (v1)

Séance authorises actions but does not run them. The executor has to call `redeem` (the SDK's `guard` does this for you). State is kept in a single JSON file run by a single process. Identity comes from named keys; there is no SSO yet.
