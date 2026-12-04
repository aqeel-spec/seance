# Séance: Kiroween 2026 write-up (draft)

**This is a Costume Contest project.** The séance theme is the interface to real state. A *pact* is an approval, an *omen* is a risk level, a *broken pact* is an argument mismatch, and the *Book of the Dead* is a hash-chained audit ledger.

## The problem

A platform engineer lets AI agents deploy, email customers and change databases. Their only safeguard is a confirmation prompt. The prompt isn't bound to the arguments that run, it can be clicked from the agent's own session, and it leaves no tamper-evident record. Séance binds each human signature to the SHA-256 of `{tool, target, environment, args}`. The signature is valid for one execution, and any change breaks it.

Human approval for agents is not new: HumanLayer, MCP gateways such as TrueFoundry's and the Google Workspace MCP servers all do versions of it. See [COMPARISON.md](COMPARISON.md). Séance's narrow difference is that an approval is specific: it covers the exact tool, target, environment and arguments, can be used once by one agent, and leaves a receipt that anyone can verify offline. The gateway makes that enforcing by putting the real tool behind the gate.

Origin: we started from an internal blueprint, the *FDE Agentic Workforce Architecture & Implementation Guide*. Its governance rules (section 8: "approval must bind to the exact proposed action… if any material argument changes, require a new approval"; section 2: "no fake completion") are the part we built as a product.

What is proven and what is not: every property above is tested (`npm test`, `npm run test:browser`). Nobody outside the team has used it, and no customer has said they would pay.

## How we used Kiro

### Spec-driven development
`.kiro/specs/seance-approval-gate/` holds 11 requirements written as EARS acceptance criteria (`requirements.md`), a design with explicit trade-off tables (`design.md` — for example, "highest risk wins" over "first match wins", and "argument mismatch breaks the pact permanently" over "reject and keep usable"), and a tracked `tasks.md` linking each implementation piece to its criteria. `requirements.md` pulls in the OpenSpec scenario files (`openspec/specs/`) so a single behavioural contract drives both code and verification tests (`test/*.test.js`).

### Steering
- `product.md` keeps every change aligned with the exact-action promise ("no agent acts without a signed pact, and a pact covers one exact action, once") and blocks features like "approve all" that weaken the SHA-256 binding.
- `tech.md` enforces zero npm dependencies (Node.js 20+ standard library only), stable snake_case `GateError` codes, and the rule that only `Seance` (`src/core/seance.js`) mutates pact state.
- `security.md` mandates `textContent`-only DOM rendering, no raw arguments in the audit ledger, strict CSP (`script-src 'self'`), fail-closed startup on invalid policy or broken/truncated ledgers, and self-governance before destructive shell commands.
- `ui.md` uses `fileMatch` (`public/**`) to keep the spooky-yet-functional command-center palette and omen vocabulary (`Whisper`, `Murmur`, `Howl`, `Banshee`) isolated to frontend files.

### Agent hooks
- **Syntax check on save** (`.kiro/hooks/syntax-check-on-save.json`, `PostFileSave` on `\.(js|json)$`) runs `npm run lint --silent`, checking every JS file and compiling `config/policy.json` automatically on every edit.
- **Ledger integrity on stop** (`.kiro/hooks/ledger-integrity-on-stop.json`, `Stop`) runs `node scripts/verify-ledger.js --hook` at the end of every agent turn and exits 1 if any change corrupted or truncated the hash-chained ledger.
- **Pact before risky shell commands** (`.kiro/hooks/pact-before-risky-shell.json`, `PreToolUse` on `execute_pwsh|control_pwsh_process|delete_file`) instructs the coding agent to request and redeem a Séance pact over MCP before deleting files, force-pushing, or deploying.

### MCP
Two MCP servers ship in the repository:
1. `src/gateway.js` proxies any stdio MCP server (`examples/demo-upstream-mcp.js` in the demo), lets read-only calls pass by policy, holds consequential `tools/call` requests until a human approves the exact `{tool, target, environment, args}` payload, rebuilds the forwarded request from the approved values, and blocks modified arguments (such as `replicas: 3` → `30`) without ever exposing Séance or provider credentials to the upstream tool server.
2. `src/mcp.js` exposes five tools (`seance_request_pact`, `seance_wait_for_pact`, `seance_redeem_pact`, `seance_pact_status`, `seance_verify_ledger`) directly to Kiro via `.kiro/settings/mcp.json`.

Concrete MCP call flow (`docs/RECORDING.md` & `test/mcp.test.js`):
1. Kiro calls `seance_request_pact` with `tool: "deploy_demo_release"`, `target: "kiro-demo"`, `environment: "demo"`, `args: {"version":"v1","replicas":3}`, and a justification.
2. Séance returns `{ id, status: "pending", risk: "high", approvals: "0/1", actionHash }` and surfaces the request in the Reviewer UI at `http://127.0.0.1:6661`.
3. A human clicks **Approve exact action** in the browser; Kiro then calls `seance_redeem_pact` with identical arguments and receives `{ status: "redeemed", mayProceed: true }`, whereas any changed argument returns an MCP `isError` with `pact_broken` and the exact field diff.

### Iterative review and hardening workflow
We paired spec-first generation with an adversarial self-audit (`docs/REVIEW.md`) that probed the codebase for security bypasses and documented 23 concrete findings (C1, H1–H5, M1–M7, L1–L10). Fixing them turned every finding into a named regression test across `test/` — from fail-safe unknown-tool defaults (`H1`), camelCase/separator policy normalisation (`H3`), and Unicode bidi/zero-width spoofing guards (`M7`), to atomic state rollback on disk write failure (`M6`), append-only ledger head anchors against tail truncation (`M2`), rate-limit window eviction and pagination (`M5`), and SSE connection caps (`L8`). Together those brought the zero-dependency test suite to 96 automated tests plus a real Edge/Chrome DevTools smoke test (`scripts/browser-smoke.js`).

## Demo video outline (3 min)
1. **0:00–0:20.** "Your agent asked to deploy 3 replicas. It deployed 30. Who approved that?"
2. **0:20–1:30.** Summon spirits, sign the deploy, test the binding with replicas changed to 30 so the pact breaks, then two-person sign-off on `drop_table` and a refused self-approval.
3. **1:30–2:30.** Show the spec, the steering, the Stop hook firing, and Kiro calling `seance_request_pact` over MCP.
4. **2:30–3:00.** Next steps: Slack approve buttons, SSO, a hosted ledger, and per-environment policy.
