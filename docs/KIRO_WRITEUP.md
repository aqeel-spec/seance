# Séance: Kiroween 2026 write-up (draft)

**This is a Costume Contest project.** The séance theme is the interface to real state. A *pact* is an approval, an *omen* is a risk level, a *broken pact* is an argument mismatch, and the *Book of the Dead* is a hash-chained audit ledger.

## The problem

A platform engineer lets AI agents deploy, email customers and change databases. Their only safeguard is a confirmation prompt. The prompt isn't bound to the arguments that run, it can be clicked from the agent's own session, and it leaves no tamper-evident record. Séance binds each human signature to the SHA-256 of `{tool, target, environment, args}`. The signature is valid for one execution, and any change breaks it.

Human approval for agents is not new: HumanLayer, MCP gateways such as TrueFoundry's and the Google Workspace MCP servers all do versions of it. See [COMPARISON.md](COMPARISON.md). Séance's narrow difference is that an approval is specific: it covers the exact tool, target, environment and arguments, can be used once by one agent, and leaves a receipt that anyone can verify offline. The gateway makes that enforcing by putting the real tool behind the gate.

Origin: we started from an internal blueprint, the *FDE Agentic Workforce Architecture & Implementation Guide*. Its governance rules (section 8: "approval must bind to the exact proposed action… if any material argument changes, require a new approval"; section 2: "no fake completion") are the part we built as a product.

What is proven and what is not: every property above is tested (`npm test`, `npm run test:browser`). Nobody outside the team has used it, and no customer has said they would pay.

## How we used Kiro

> Fill in your own screenshots and timings. Everything below is in the repo.

### Spec-driven development
`.kiro/specs/seance-approval-gate/` has 8 requirements written as EARS acceptance criteria, a design with a decision table (for example, "highest risk wins" over "first match wins", and "mismatch breaks the pact" over "reject and keep usable"), and a task list that traces back to the criteria. `requirements.md` pulls in the OpenSpec scenario files through `#[[file:openspec/specs/...]]`, so a single behaviour contract drives both Kiro and reviewers.

### Steering
- `product.md` keeps Kiro from adding features that weaken the binding, such as "approve all".
- `tech.md` covers zero dependencies, the stable error codes, and a rule that only the `Seance` class mutates state.
- `security.md` requires `textContent` rendering, no raw args in the ledger, and fail-closed behaviour. It also tells Kiro to get a pact before destructive commands.
- `ui.md` is a `fileMatch` steering file that loads only for `public/**` and carries the palette and omen vocabulary.

### Agent hooks
- **Syntax check on save** (`PostFileSave`, `\.(js|json)$`) runs `npm run lint`, which checks every JS file and compiles the risk policy.
- **Ledger integrity on stop** (`Stop`) runs `node scripts/verify-ledger.js --hook`. If a change corrupted the chain, it exits 1 and keeps Kiro working.
- **Pact before risky shell commands** (`PreToolUse` on shell and delete tools) makes Kiro govern itself with Séance.

### MCP
Two MCP servers ship in the repo. `src/gateway.js` proxies any stdio MCP server and holds every `tools/call` for an approval of its exact arguments; the upstream process never receives Séance or provider credentials. `src/mcp.js` is the lighter option that gives an agent the pact tools.

`src/mcp.js` exposes Séance to Kiro as five tools. Kiro can then ask a human before acting, wait, and redeem with the identical command. A confirmation prompt can't do this: the approval is bound to the arguments, it's single use, and it's audited. _Add a real example from your session of Kiro requesting a pact over MCP._

### Vibe coding
_Add the conversation you found most effective and the most impressive generation._

## Demo video outline (3 min)
1. **0:00–0:20.** "Your agent asked to deploy 3 replicas. It deployed 30. Who approved that?"
2. **0:20–1:30.** Summon spirits, sign the deploy, test the binding with replicas changed to 30 so the pact breaks, then two-person sign-off on `drop_table` and a refused self-approval.
3. **1:30–2:30.** Show the spec, the steering, the Stop hook firing, and Kiro calling `seance_request_pact` over MCP.
4. **2:30–3:00.** Next steps: Slack approve buttons, SSO, a hosted ledger, and per-environment policy.
