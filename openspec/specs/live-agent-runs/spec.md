# Live agent runs

## Purpose

Show, with separate agent identities against the live gate, that an approval covers one exact action, for one agent, once.

## Requirements

### Requirement: Switchable engine and reasoning
The system SHALL offer a built-in orchestrator and an Agent Force engine, and SHALL offer scripted reasoning and a live LLM provider, each reporting why it is unavailable.

#### Scenario: Agent Force not configured
- **WHEN** `AGENT_FORCE_ACCESS_TOKEN` or `AGENT_FORCE_PROJECT_ID` is unset or a `CHANGE_ME` placeholder
- **THEN** `GET /api/orchestrator` lists the Agent Force engine as unavailable with that reason
- **AND** starting a run with `engine: "agent-force"` returns 400 `engine_unavailable`

#### Scenario: Scripted reasoning is labelled
- **WHEN** a run uses scripted reasoning
- **THEN** the run's provider label is "Scripted agents (no LLM)" and `live` is false

#### Scenario: Live model fails
- **WHEN** the live provider returns an error
- **THEN** the run fails with the provider's message and does not fall back to scripted output

### Requirement: Untrusted proposals
The system SHALL only turn a proposal into a pact when it is `deploy_demo_release` in `demo` with a bounded argument set.

#### Scenario: Model proposes production
- **WHEN** the release agent proposes environment `production`
- **THEN** the proposal is rejected before any pact is requested

### Requirement: Real refusals
The system SHALL drive Séance through its HTTP API with a separate key per agent and SHALL fail the run if Séance accepts an attempt it should refuse.

#### Scenario: Full run
- **GIVEN** a human approves each pact in the review queue
- **WHEN** the run completes
- **THEN** the timeline shows refusals `wrong_agent`, `pact_broken` and `already_redeemed` in that order
- **AND** exactly one artifact exists, named after the redeemed pact, whose SHA-256 equals the reported checksum
- **AND** the first pact is `broken` and the second is `redeemed`

#### Scenario: Human blocks
- **WHEN** the reviewer rejects the pact
- **THEN** the run completes with outcome `stopped_rejected` and no artifact is written

### Requirement: One run at a time
#### Scenario: Concurrent start
- **GIVEN** a run is running or waiting for a human
- **WHEN** another run is started
- **THEN** the response is 409 `run_active`
