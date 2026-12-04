# Requirements: Séance approval gate

## Introduction

A platform engineer at a small company lets AI coding agents (Kiro, CI bots, support bots) call tools that touch production: deploys, customer emails, table drops, secret rotation. Today the human safeguard is a yes/no confirmation prompt. That prompt is not bound to the arguments the agent finally runs, it can be reused, the agent's own session can click it, and nothing records who approved what in a way that survives tampering.

Séance is a standalone approval gate. An agent asks for a **pact** describing the exact action. Policy rates the risk. Named humans sign the SHA-256 hash of that exact action. The executor redeems the pact, once, with an identical action, or the pact breaks. Every step is written to a hash-chained ledger.

Source material: section 8 (approval policy), section 9 (idempotency, durable state) and section 2 ("no fake completion", "human control") of `FDE_Agentic_Workforce_Architecture_and_Implementation_Guide.docx`. Séance is the governance slice of that blueprint, built as a product on its own.

Behavioural scenarios live in OpenSpec format:

- #[[file:openspec/specs/approval-gate/spec.md]]
- #[[file:openspec/specs/audit-ledger/spec.md]]
- #[[file:openspec/specs/agent-integration/spec.md]]

## Glossary

- **Action**: `{tool, target, environment, args}`. The thing an agent wants to do.
- **Action hash**: SHA-256 of the canonical JSON (sorted keys) of the action.
- **Pact**: a request for one action plus its risk, signatures and status.
- **Reviewer**: a named human who signs or rejects pacts.
- **Executor**: the code that actually runs the action. It must redeem the pact first.
- **Ledger**: append-only, hash-chained list of events.

## Requirements

### Requirement 1: Request a pact

**User story:** As an agent, I want to describe the exact action I intend to run, so that a human can approve that action and nothing else.

#### Acceptance criteria

1. WHEN an authenticated agent submits an action with a justification THEN the system SHALL create a pact with a unique id, the action hash, the risk level, the matched rule ids and the number of approvals required.
2. IF `tool`, `target`, `environment`, `args` or `justification` is missing or malformed THEN the system SHALL reject the request with HTTP 400 and name the invalid field.
3. IF `args` exceeds 32 KB in canonical form THEN the system SHALL reject the request.
4. WHEN two actions differ only in object key order THEN the system SHALL compute the same action hash.
5. IF the request has no valid agent key THEN the system SHALL respond with HTTP 401.

### Requirement 2: Classify risk with deterministic policy

**User story:** As a platform engineer, I want risk decided by rules I can read and edit, so that the model never decides how much oversight it gets.

#### Acceptance criteria

1. WHEN a pact is requested THEN the system SHALL evaluate every rule in `config/policy.json` against tool, target and environment.
2. WHEN several rules match THEN the system SHALL apply the highest risk among them.
3. WHEN no rule matches THEN the system SHALL apply `defaultRisk` (shipped as `high`, so unknown tools need a human).
4. WHEN the risk needs zero approvals (default: low and medium) THEN the system SHALL seal the pact immediately with actor `policy` and log it.
4a. The system SHALL normalise tool names (camelCase and separators to snake_case) before matching, and SHALL let rules match the canonical JSON of `args`, so `run_shell {"command":"rm -rf /"}` is critical.
4b. IF a policy rule has an unknown match key or a duplicate id THEN the system SHALL refuse to start.
5. WHEN the risk is high THEN the system SHALL require one named reviewer; WHEN critical THEN two distinct named reviewers (defaults).
6. IF the policy file is invalid THEN the system SHALL refuse to start and print which rule is wrong.

### Requirement 3: Humans sign or reject

**User story:** As a reviewer, I want to see the full action and sign its hash, so that my approval cannot be stretched to cover something else.

#### Acceptance criteria

1. WHEN a reviewer approves a pending pact THEN the system SHALL record the reviewer, time, note and the action hash being signed.
2. WHEN the number of distinct signatures reaches the required count THEN the system SHALL set the status to `approved` and start the redemption window (default 15 minutes).
3. IF the reviewer name equals the requesting agent's name (case-insensitive) THEN the system SHALL refuse with `self_approval`.
4. IF the same reviewer signs twice THEN the system SHALL refuse with `duplicate_reviewer`.
5. WHEN a reviewer rejects THEN the system SHALL require a note of at least 3 characters and close the pact as `rejected`.
6. IF the pact is not pending THEN the system SHALL refuse any decision with `not_pending`.
7. IF the caller has an agent key but no reviewer key THEN the system SHALL refuse with HTTP 401.
8. WHERE keys are configured as `name:key` pairs THEN the system SHALL take the reviewer identity from the key, not from the request body.

### Requirement 4: Redeem exactly once with the exact action

**User story:** As a platform engineer, I want the executor to prove it is running the approved action, so that an agent cannot get approval for 3 replicas and deploy 30.

#### Acceptance criteria

1. WHEN the requesting agent redeems an approved pact with an action whose hash matches THEN the system SHALL mark it `redeemed` and return success.
2. IF the hash differs THEN the system SHALL mark the pact `broken`, record the changed paths, and respond with HTTP 409 `pact_broken` listing each changed field with before and after values.
3. IF the pact is already redeemed THEN the system SHALL refuse with `already_redeemed`.
4. IF the pact is pending, rejected, expired or broken THEN the system SHALL refuse with `pact_<status>`.
5. IF a different agent tries to redeem THEN the system SHALL refuse with `wrong_agent`.

### Requirement 5: Expire stale pacts

**User story:** As a reviewer, I want old approvals to lapse, so that a signature from this morning cannot authorise an action tonight.

#### Acceptance criteria

1. WHEN a pending pact passes `pendingTtlMinutes` THEN the system SHALL mark it `expired`.
2. WHEN an approved pact is not redeemed within `redeemTtlMinutes` THEN the system SHALL mark it `expired`.
3. The system SHALL check expiry before every read or write and at least every 15 seconds.

### Requirement 6: Tamper-evident ledger

**User story:** As an auditor, I want to know if anyone edited the approval history, so that the record can be trusted.

#### Acceptance criteria

1. WHEN any pact transition happens THEN the system SHALL append an event containing seq, time, type, actor, pact id, data, previous hash and its own hash.
2. The ledger SHALL store action hashes and changed field paths, not raw argument values.
3. WHEN verification runs THEN the system SHALL report `ok` with length and head hash, or the first broken event and why (sequence gap, broken link, altered content).
4. The system SHALL persist each change atomically before responding.
5. IF the data file is unreadable at startup THEN the system SHALL refuse to start rather than begin a new empty ledger.

### Requirement 7: Agent integrations

**User story:** As an agent developer, I want to use Séance from Kiro and from my own scripts, so that adoption takes minutes.

#### Acceptance criteria

1. The system SHALL provide an MCP stdio server with tools `seance_request_pact`, `seance_pact_status`, `seance_wait_for_pact`, `seance_redeem_pact`, `seance_verify_ledger`.
2. WHEN a Séance call fails THEN the MCP tool SHALL return `isError: true` with the error code and message.
3. The system SHALL provide a JavaScript client whose `guard(action, fn)` runs `fn` only after approval and successful redemption, and passes `fn` a frozen copy of the approved args.

### Requirement 8: Reviewer web UI

**User story:** As a reviewer, I want one screen that shows what is waiting for me and why, so that I can decide in seconds.

#### Acceptance criteria

1. The UI SHALL group pacts into Review queue, Protected actions, and Stopped actions, with counts and plain-language status labels.
2. Each pact card SHALL show tool, target, environment, justification, requester, risk reasons, time remaining, approval progress, exact action and hash, with “Approve exact action” and “Block action” as the primary decisions.
3. WHEN pact state changes THEN the UI SHALL refresh within 1 second through a server-sent change stream.
4. The UI SHALL render all agent-supplied text as text, never as HTML.
5. WHERE demo mode is on THEN the UI SHALL show a warning banner, prefill demo keys, offer “Load demo scenario”, and offer “Test exact-action lock” on approved pacts.
6. The UI SHALL show audit-ledger status in the header and a full ledger view with a verify button.
7. The UI SHALL provide a command-center overview with waiting, critical, observed-agent and protected-decision counts derived from real pact state.
8. The UI SHALL visualize the real protection path (agent request → policy classification → human decision → exact execution) and SHALL NOT display fake activity.
9. WHEN requests are waiting THEN the hero SHALL explain the most urgent request in plain language and offer a direct “Review actions now” path to the queue.
10. WHEN a sidebar tab is activated by pointer or keyboard THEN the UI SHALL reveal, focus and scroll to its associated panel; tabs and panels SHALL be connected with `aria-controls` and `aria-labelledby`, and arrow/Home/End keys SHALL navigate the tab list.

### Requirement 9: Live agent runs

**User story:** As a judge or a prospective user, I want to watch real agents ask for, misuse and finally use one approval, so that I can see what the binding prevents.

Scenarios: #[[file:openspec/specs/live-agent-runs/spec.md]]

#### Acceptance criteria

1. The system SHALL run a multi-agent workflow (planner, release, QA, audit) that calls Séance over HTTP with a separate key per agent.
2. The engine SHALL be switchable between the built-in orchestrator and Agent Force; reasoning SHALL be switchable between scripted (labelled "no LLM") and a live OpenAI-compatible or Bedrock Mantle provider.
3. Model output SHALL be validated against a fixed demo action schema before it can become a pact.
4. WHEN a human approves THEN the audit agent's redemption SHALL be refused (`wrong_agent`); WHEN the drift test is on THEN the changed redemption SHALL break the pact; the replay after execution SHALL be refused (`already_redeemed`).
5. The protected adapter SHALL write at most one local artifact per pact, only after a successful redemption, and SHALL report its SHA-256.
6. IF Séance accepts an attempt it should refuse THEN the run SHALL fail with a security failure.
7. Only one run SHALL be active at a time; starting and cancelling SHALL require a reviewer key.

### Requirement 10: Enforcing gateway

**User story:** As a platform engineer, I want the agent to reach my real MCP server only through the gate, so that skipping the approval request is not possible.

Scenarios: #[[file:openspec/specs/gateway/spec.md]]

#### Acceptance criteria

1. The gateway SHALL proxy a stdio MCP server and gate every `tools/call` on an approved, redeemed pact for the exact tool, target, environment and arguments.
2. The gateway SHALL forward a message rebuilt from the approved values, never the raw line.
3. IF the gate is unreachable, the pact is not approved, or the arguments cannot be hashed exactly THEN the call SHALL be blocked and report that nothing was executed.
4. An identical retry after a timeout SHALL reuse the same pact.
5. The upstream process SHALL NOT inherit Séance, Bedrock, Agent Force or OpenAI credentials.

### Requirement 11: Portable receipts

**User story:** As an auditor, I want a proof of one approval that I can check without trusting the server, so that I can rely on it after the fact.

Scenarios: #[[file:openspec/specs/receipts/spec.md]]

#### Acceptance criteria

1. `GET /api/pacts/:id/receipt` SHALL return the pact summary and the ledger slice to the head, without raw arguments.
2. `scripts/verify-receipt.js` SHALL verify chain integrity, signatures, sealing and single redemption offline, and SHALL optionally check a supplied action and a pinned head hash.
3. The UI SHALL offer "View proof" on pacts that are approved, redeemed, broken or rejected.

### Requirement 12: Use a hosted server without cloning

**User story:** As someone trying the live demo, I want to connect my own agent in minutes without cloning the repository or editing a host name, so that I can see it work with my tools.

#### Acceptance criteria

1. The server SHALL serve `/seance-mcp.mjs` and `/seance-client.mjs`, built from `src/mcp.js` and `src/client.js`, and SHALL serve no other source file.
2. The served files SHALL default to the address they were downloaded from (`SEANCE_PUBLIC_URL` when set, otherwise the request's host, assuming https for public names) and SHALL NOT contain `localhost:6660`.
3. A downloaded bridge run with no `SEANCE_URL` SHALL reach the server it came from.
4. The home page SHALL build its connection snippets from the page's own address and, in demo mode only, show the published demo agent key.
5. The repository's own defaults SHALL remain `http://localhost:6660` for local development.

### Non-functional requirements

- **Zero dependencies:** Node.js 20+ standard library only, so `node src/server.js` works after cloning.
- **Security headers:** strict CSP (`script-src 'self'`), `nosniff`, `frame-ancestors 'none'`.
- **Limits:** request body 64 KB; 60 writes per IP per minute; 1000 pacts per store (configurable).
- **Accessibility:** keyboard reachable controls, visible focus, `prefers-reduced-motion` respected.
- **Credentials:** `.env` SHALL remain gitignored; `.env.example` SHALL contain placeholders only; secure local scripts SHALL use Node's native `--env-file` support without adding a dependency.

### Out of scope (v1)

- Running the action itself. Séance authorises; the executor executes.
- SSO / OAuth for reviewers. Named keys are the v1 identity mechanism.
- Multi-tenant isolation and a database backend.
