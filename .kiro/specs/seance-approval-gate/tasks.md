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
  - _Requirements: 8.1–8.9_

- [x] 10. Kiro wiring
  - Steering, hooks (syntax check on save, ledger check on stop, pact reminder before shell commands), MCP config template in `docs/mcp.example.json` (copy to `.kiro/settings/mcp.json`)
  - _Requirements: 7.1_

- [x] 11. Committed automated tests (`npm test`, 68 tests) covering the acceptance criteria and review regressions
- [x] 11a. Code review (`docs/REVIEW.md`) and fixes for C1, H1–H4, M1, M3, M4, M7 and most low findings
- [ ] 11b. Remaining review items: M5 rate limiter, M6 save rollback, L8 SSE caps, external ledger anchor
- [ ] 12. Deploy a public demo instance (Render / Fly / Railway) and record the URL in README
- [ ] 13. Per-environment policies and Slack/Teams approval buttons
- [ ] 14. SQLite / Postgres store behind the `Store` interface
