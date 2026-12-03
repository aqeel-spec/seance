# Agent integration

## Purpose

Make the gate usable from Kiro and any MCP host, and from ordinary scripts, with minimal code.

## Requirements

### Requirement: MCP server
The system SHALL expose an MCP stdio server with tools `seance_request_pact`, `seance_pact_status`, `seance_wait_for_pact`, `seance_redeem_pact` and `seance_verify_ledger`, forwarding to the HTTP API.

#### Scenario: Handshake
- **WHEN** a host sends `initialize` then `tools/list`
- **THEN** the server returns `serverInfo.name = "seance"` and the five tools with input schemas

#### Scenario: Gate refuses
- **WHEN** the agent calls `seance_redeem_pact` on a pending pact
- **THEN** the tool result has `isError: true` and text starting with `pact_pending`

#### Scenario: Server not running
- **WHEN** the HTTP server is unreachable
- **THEN** the tool result has `isError: true` and suggests checking `SEANCE_URL`

### Requirement: SDK guard
The client SHALL offer `guard(action, fn)` that requests a pact, waits for a decision, redeems with the identical action, and only then calls `fn` with a deep-frozen copy of the approved args.

#### Scenario: Approved deploy
- **GIVEN** `examples/guarded-deploy.js` is waiting
- **WHEN** a reviewer signs the pact
- **THEN** the script prints "Pact redeemed. Deploying checkout-web …"

#### Scenario: Rejected deploy
- **WHEN** a reviewer rejects the pact
- **THEN** `guard` throws `pact_rejected` and `fn` never runs

### Requirement: Kiro dogfooding
The repository SHALL ship an MCP config for the server (`docs/mcp.example.json`, copied to `.kiro/settings/mcp.json`) and steer Kiro to request a pact before destructive or production commands.

#### Scenario: Kiro wants to force-push
- **WHEN** Kiro is about to run a destructive shell command in this workspace
- **THEN** the PreToolUse hook reminds it to call `seance_request_pact` first
