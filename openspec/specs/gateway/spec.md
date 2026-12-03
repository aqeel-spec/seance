# Gateway

## Purpose

Make the gate enforcing: the agent can only reach a real MCP server through Séance.

## Requirements

### Requirement: Every tool call is gated
The gateway SHALL turn each `tools/call` into a pact for the exact tool, target, environment and arguments, and SHALL forward the call upstream only after that pact has been approved and redeemed with identical values.

#### Scenario: Consequential call waits for a human
- **GIVEN** the agent calls `deploy_demo_release` with `replicas: 3`
- **WHEN** no human has decided
- **THEN** the upstream server has executed nothing
- **WHEN** a reviewer approves the pact
- **THEN** the call is forwarded and the pact is `redeemed`

#### Scenario: Changed arguments are a different action
- **GIVEN** a pact approved for `replicas: 3`
- **WHEN** the agent calls the same tool with `replicas: 30`
- **THEN** a new pact is requested and the approved pact is not used
- **AND** if a reviewer blocks it, the upstream executes nothing

#### Scenario: Read-only call
- **WHEN** the agent calls a tool that policy rates low risk
- **THEN** it is sealed by policy and forwarded without a human

### Requirement: Fail closed
#### Scenario: Gate unreachable
- **WHEN** the gate cannot be reached
- **THEN** the call returns `isError` with "Nothing was executed" and is not forwarded

#### Scenario: Value that cannot be approved exactly
- **WHEN** an argument is an integer above 2^53
- **THEN** the call is blocked before any pact is requested

### Requirement: Retry without waste
#### Scenario: Slow human
- **GIVEN** the wait elapsed without a decision
- **THEN** the agent gets a retryable error naming the pact
- **WHEN** a reviewer approves and the agent retries the identical call
- **THEN** the same pact is redeemed and no second pact is created

### Requirement: Credential isolation
#### Scenario: Upstream environment
- **WHEN** the upstream process starts
- **THEN** it does not inherit `SEANCE_*`, `BEDROCK_*`, `AGENT_FORCE_*` or `OPENAI_*` variables
