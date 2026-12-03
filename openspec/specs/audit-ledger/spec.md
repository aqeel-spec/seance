# Audit ledger

## Purpose

Keep a tamper-evident record of every request, signature, rejection, redemption, breach and expiry.

## Requirements

### Requirement: Hash-chained events
The system SHALL append one event per transition with `seq`, `at`, `type`, `actor`, `pactId`, `data`, `prevHash` and `hash`, where `hash` is SHA-256 of the canonical form of the other fields and `prevHash` of the first event is 64 zeros.

#### Scenario: Approval trail
- **WHEN** a high-risk pact is requested, signed and redeemed
- **THEN** the ledger gains `pact.requested`, `pact.signed`, `pact.sealed`, `pact.redeemed` in order
- **AND** each event's `prevHash` equals the previous event's `hash`

### Requirement: No raw arguments in the ledger
The ledger SHALL record action hashes and changed field paths, never raw argument values.

#### Scenario: Broken pact event
- **WHEN** a pact breaks because `args.replicas` changed
- **THEN** the `pact.broken` event holds `approvedHash`, `attemptedHash` and `changedPaths: ["args.replicas"]`
- **AND** it does not contain the values 3 or 30

### Requirement: Verification
The system SHALL verify the chain on demand and report the first broken event with a reason.

#### Scenario: Edited history
- **GIVEN** someone edits the `actor` of event #5 in the data file
- **WHEN** `node scripts/verify-ledger.js` runs
- **THEN** it exits 1 with "Event #5 content was altered after it was written"

#### Scenario: Intact history
- **WHEN** `GET /api/ledger/verify` runs on an untouched store
- **THEN** it returns `{ok: true, length, headHash}`

### Requirement: Fail closed on corrupt storage
The system SHALL refuse to start when the data file cannot be parsed.

#### Scenario: Corrupt file
- **GIVEN** `data/seance.json` contains invalid JSON
- **WHEN** the server starts
- **THEN** it exits with an error naming the file, and does not create a new ledger
