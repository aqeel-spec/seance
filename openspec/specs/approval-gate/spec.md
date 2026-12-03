# Approval gate

## Purpose

Decide how much human sign-off an agent action needs, collect it, and make sure the action that runs is the action that was approved.

## Requirements

### Requirement: Risk classification
The system SHALL classify every requested action with the rules in `config/policy.json`, applying the highest risk among all matching rules, and `defaultRisk` (shipped as `high`) when none match. Tool names are normalised to snake_case before matching, and rules may also match the canonical JSON of `args`.

#### Scenario: Unknown tool fails safe
- **WHEN** an agent requests `frobnicate_widget` in `staging`
- **THEN** the pact risk is `high` and one reviewer must sign

#### Scenario: Destructive shell command is critical
- **WHEN** an agent requests `run_shell` with `args: {command: "rm -rf /"}`
- **THEN** the pact risk is `critical` via rule `destructive-args`

#### Scenario: Production deploy is high risk
- **WHEN** an agent requests `deploy_service` on `checkout-web` in `production`
- **THEN** the pact risk is `high`
- **AND** `approvalsRequired` is 1
- **AND** `riskReasons` include "Changes what is running for users"

#### Scenario: Destructive production action is critical
- **WHEN** an agent requests `drop_table` in `production`
- **THEN** the pact risk is `critical`
- **AND** `approvalsRequired` is 2

#### Scenario: Read in production is sealed by policy
- **WHEN** an agent requests `read_logs` in `production`
- **THEN** the pact risk is `low`
- **AND** the status is `approved` immediately with ledger actor `policy`

### Requirement: Named human signatures
The system SHALL accept approvals only from reviewer keys, SHALL refuse a reviewer whose name matches the requesting agent, and SHALL require distinct reviewers when more than one signature is needed.

#### Scenario: Agent tries to approve itself
- **GIVEN** a pending pact requested by `kiro-agent`
- **WHEN** a reviewer named `Kiro-Agent` approves
- **THEN** the response is 403 `self_approval`

#### Scenario: Critical pact needs two different people
- **GIVEN** a pending critical pact signed by `Gomez`
- **WHEN** `gomez` signs again
- **THEN** the response is 409 `duplicate_reviewer`
- **WHEN** `Wednesday` signs
- **THEN** the status becomes `approved`

#### Scenario: Rejection needs a reason
- **WHEN** a reviewer rejects without a note
- **THEN** the response is 400
- **WHEN** the reviewer rejects with "not on a Friday"
- **THEN** the status is `rejected`

### Requirement: Exact-action redemption
The system SHALL let only the requesting agent redeem an approved pact, only once, and only with an action whose canonical hash equals the approved hash.

#### Scenario: Same action, different key order
- **GIVEN** an approved pact for `args: {version: "1", replicas: 3}`
- **WHEN** the agent redeems with `args: {replicas: 3, version: "1"}`
- **THEN** the status becomes `redeemed`

#### Scenario: Agent changes an argument
- **GIVEN** an approved pact for `replicas: 3`
- **WHEN** the agent redeems with `replicas: 30`
- **THEN** the response is 409 `pact_broken` with change `args.replicas: 3 → 30`
- **AND** the pact status is `broken` permanently

#### Scenario: Replay
- **GIVEN** a redeemed pact
- **WHEN** the agent redeems it again
- **THEN** the response is 409 `already_redeemed`

#### Scenario: Redeem before approval
- **GIVEN** a pending pact
- **WHEN** the agent redeems it
- **THEN** the response is 409 `pact_pending`

### Requirement: Expiry
The system SHALL expire pending pacts after `pendingTtlMinutes` and approved pacts after `redeemTtlMinutes`.

#### Scenario: Stale approval
- **GIVEN** a pact approved 16 minutes ago with `redeemTtlMinutes` 15
- **WHEN** anything reads or writes the store
- **THEN** the pact status is `expired` and a `pact.expired` event exists
