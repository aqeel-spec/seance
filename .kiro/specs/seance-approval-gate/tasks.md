# Implementation plan: Séance approval gate

- [x] 1. Canonical hashing and diffing
  - `src/core/canonical.js`: sorted-key canonical JSON, `sha256`, `actionHash`, `diffPaths`
  - _Requirements: 1.4, 4.2_

- [x] 2. Risk policy engine
  - `src/core/policy.js` + `config/policy.json`; highest-risk-wins; strict compile-time validation
  - _Requirements: 2.1–2.6_

- [x] 3. Hash-chained ledger
  - `src/core/ledger.js`: `appendEvent`, `verifyLedger` with gap / link / content checks
  - _Requirements: 6.1–6.3_

- [x] 4. Atomic persistence
  - `src/core/store.js`: temp file + rename, fail closed on corrupt file
  - _Requirements: 6.4, 6.5_

- [x] 5. Input validation
  - `src/core/validate.js`: `GateError`, action and name validation, 32 KB args cap
  - _Requirements: 1.2, 1.3_

- [x] 6. Séance domain service
  - [x] 6.1 `requestPact` with policy auto-seal for zero-approval risks
  - [x] 6.2 `decide` with self-approval, duplicate signer and not-pending guards
  - [x] 6.3 `redeem` with hash match, broken-on-mismatch, replay and wrong-agent guards
  - [x] 6.4 `sweepExpired` for both TTLs
  - _Requirements: 1.1, 2.4, 2.5, 3.1–3.6, 4.1–4.5, 5.1–5.3_

- [x] 7. HTTP server
  - `src/server.js`: named-key auth, routes, SSE change pings, CSP, rate limit, demo seeding
  - _Requirements: 1.5, 3.7, 3.8, 8.3, NFRs_

- [x] 8. Agent integrations
  - [x] 8.1 `src/client.js` SDK with `guard()`
  - [x] 8.2 `src/mcp.js` stdio MCP server with five tools
  - [x] 8.3 `examples/guarded-deploy.js` (normal and `--tamper`)
  - _Requirements: 7.1–7.3_

- [x] 9. Reviewer UI
  - `public/index.html`, `styles.css`, `app.js`: modern AI action command center with control rail, live protection path, real-state metrics, recent signals, plain-language review cards, approve/block dialog, binding test and ledger view
  - The most urgent request is summarized in the hero with a direct path to the review queue; no decorative fake activity
  - Responsive layout, visible focus and reduced-motion behavior verified
  - Sidebar tabs focus and scroll to their associated panels, expose complete ARIA relationships, and support arrow/Home/End navigation
  - _Requirements: 8.1–8.10_

- [x] 10. Kiro wiring and local credentials
  - Steering, hooks (syntax check on save, ledger check on stop, pact reminder before shell commands), MCP config template in `docs/mcp.example.json`
  - `.env.example`, ignored generated `.env`, `start:env` and `mcp:env` scripts keep real keys out of Git
  - Kiro denied automatic edits to `.kiro/settings/mcp.json`; copy the safe template there manually
  - _Requirements: 7.1, credential NFR_

- [x] 10a. Live browser smoke test
  - `scripts/browser-smoke.js` drives real Edge/Chrome UI interactions over CDP with no dependencies
  - Covers demo requests, every sidebar focus/scroll target, browser approval, SSE count updates and audit-ledger rendering

- [x] 11. Committed automated tests (`npm test`, 96 tests) covering the acceptance criteria and review regressions
- [x] 11a. Code review (`docs/REVIEW.md`) and fixes for C1, H1–H4, M1, M3, M4, M7 and most low findings
- [x] 11b. Remaining review items: M2 external ledger anchor, M5 rate limiter & pagination, M6 save rollback, L8 SSE caps, L10 SDK base path & timeout
- [ ] 12. Deploy a public demo instance (`render.yaml` ready; host deployment pending account sign-in) and record the URL in README
- [x] 12a. Live agent runs (`src/orchestrator/`, `docs/ORCHESTRATION.md`)
  - [x] Built-in orchestrator with planner, release, QA and audit agents using separate keys over HTTP
  - [x] Providers: scripted (no LLM), Bedrock Mantle, OpenAI-compatible; no silent fallback
  - [x] Agent Force engine (CEO goal decomposition) behind the same gate; switchable per run
  - [x] Protected adapter: redeem-then-write, one artifact per pact, SHA-256 evidence
  - [x] UI tab with timeline, provider/engine badges, human callout and artifact card
  - [x] 10 orchestrator tests and a browser run approved through the UI
  - _Requirements: 9.1–9.7_
- [x] 12d. Enforcing gateway (`src/gateway.js`, `examples/demo-upstream-mcp.js`, `scripts/gateway-demo.js`, `docs/GATEWAY.md`)
  - [x] 9 tests: passthrough, policy-allowed reads, hold-until-approval, changed args need a new approval, slow-human retry reuses the pact, single use, fail closed, unhashable values, bad config
  - _Requirements: 10.1–10.5_
- [x] 12e. Portable receipts (`Seance.receipt`, `GET /api/pacts/:id/receipt`, `scripts/verify-receipt.js`, "View proof" dialog)
  - [x] 4 tests: no raw args, offline verification incl. `--action` and `--head`, tamper detection, voided-pact proof
  - _Requirements: 11.1–11.3_
- [x] 12f. Honest positioning: `docs/COMPARISON.md`, README and write-up no longer claim novelty
- [x] 12g. Hosted use without cloning: `/seance-mcp.mjs` and `/seance-client.mjs`, address-aware snippets on the How it works tab, `docs/mcp.live.json`
  - [x] 6 tests, including a downloaded bridge reaching the server it came from with no URL configured
  - _Requirements: 12.1–12.5_
- [x] 12b. Verify a live Bedrock run end to end (`npm run check:bedrock` + live 12-step run across Mistral, Qwen3-Coder, and DeepSeek v3.1 passed)
- [ ] 12c. Verify the Agent Force engine against a running Agent Force instance
- [ ] 13. Per-environment policies and Slack/Teams approval buttons
- [ ] 14. SQLite / Postgres store behind the `Store` interface
