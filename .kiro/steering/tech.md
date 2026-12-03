# Tech and structure

- Node.js 20+, ES modules, **standard library only**. Do not add npm dependencies; if one seems necessary, propose it and explain why first.
- Run: `npm start` (port 6660). MCP bridge: `npm run mcp`. Check: `npm run lint` (node --check on all JS + policy compile).
- Layout:
  - `src/core/` domain logic, no HTTP: `canonical.js`, `policy.js`, `ledger.js`, `store.js`, `validate.js`, `seance.js`
  - `src/server.js` HTTP routes, auth, SSE, static files
  - `src/mcp.js` MCP stdio bridge; `src/client.js` SDK
  - `src/gateway.js` enforcing MCP proxy (uses `SeanceClient` over HTTP; forwards a message rebuilt from the approved values; upstream gets no credentials). `scripts/verify-receipt.js` verifies receipts offline and must not import server code beyond `core/ledger.js` and `core/canonical.js`.
  - `src/orchestrator/` live agent runs: `runs.js` (workflow), `providers.js` (scripted / Bedrock / OpenAI-compatible), `agent-force.js` (engine), `adapter.js` (the only side effect). The orchestrator must use the public HTTP API through `SeanceClient`, never `Seance` directly.
  - `public/` UI; `config/policy.json` risk rules; `data/` runtime state (gitignored)
- Only `Seance` methods mutate pacts. Every transition: validate, check state, mutate, append ledger event, `store.save()`, `onChange()`.
- Expected errors throw `GateError(status, code, message, details)`. Error codes are snake_case and stable; the UI and MCP rely on them.
- In `src/mcp.js`, stdout is protocol only. Log with `console.error`.
- Specs: `.kiro/specs/seance-approval-gate/` (Kiro) and `openspec/` (behaviour scenarios). Update both when behaviour changes.
