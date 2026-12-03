# Project: Séance

## Purpose

Human approval for AI agent actions, bound to the exact action. An agent asks for a pact, named humans sign the SHA-256 hash of `{tool, target, environment, args}`, and the executor may run the action once, only with an identical action. Every step lands in a hash-chained ledger.

Derived from the governance sections (2, 8, 9) of `FDE_Agentic_Workforce_Architecture_and_Implementation_Guide.docx`.

## Users

- **Platform engineer** who lets agents touch production and owns the policy file.
- **Reviewer** (team lead, on-call, finance) who signs or rejects pacts.
- **Agent / executor**: Kiro over MCP, CI bots and scripts via the SDK.
- **Auditor** who verifies the ledger.

## Tech stack

- Node.js 20+, ES modules, standard library only. No npm dependencies.
- Persistence: one JSON file, atomic writes.
- UI: static HTML, CSS, vanilla JS. Strict CSP.
- MCP: stdio JSON-RPC 2.0 bridge to the HTTP API.

## Conventions

- Domain logic lives in `src/core/` and never touches HTTP.
- Expected failures throw `GateError(status, code, message, details)`.
- Every state transition appends a ledger event and persists before responding.
- Agent-supplied text is untrusted: validate at the boundary, render with `textContent`.

## Capabilities

| Capability | Spec |
| --- | --- |
| Approval gate | `specs/approval-gate/spec.md` |
| Audit ledger | `specs/audit-ledger/spec.md` |
| Agent integration | `specs/agent-integration/spec.md` |
