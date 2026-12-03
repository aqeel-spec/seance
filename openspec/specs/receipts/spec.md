# Receipts

## Purpose

Give an auditor or counterparty a portable proof of one approval that can be checked offline.

## Requirements

### Requirement: Receipt contents
`GET /api/pacts/:id/receipt` SHALL return the pact summary and the contiguous ledger slice from the pact's first event to the current head, and SHALL NOT include raw arguments.

#### Scenario: No raw arguments
- **WHEN** a receipt is generated for a pact with `replicas: 3`
- **THEN** the receipt contains the action hash but not the argument values

### Requirement: Offline verification
`scripts/verify-receipt.js` SHALL verify a receipt without a server, key or network, and SHALL exit 0 only when every check passes.

#### Scenario: Genuine receipt
- **WHEN** a receipt for a redeemed pact is verified
- **THEN** the hash chain is intact, the signatures and seal reference the action hash, and the pact was redeemed exactly once

#### Scenario: Edited receipt
- **WHEN** an event actor, an event sequence or the action hash is changed
- **THEN** verification fails with exit code 1

#### Scenario: Prove the covered action
- **WHEN** the holder supplies the action with `--action`
- **THEN** verification passes only if its canonical hash equals the approved action hash

#### Scenario: Voided pact
- **WHEN** the receipt is for a pact broken by a changed argument
- **THEN** verification reports that a different action voided it and lists the changed path

### Requirement: Limits are stated
A receipt proves the integrity and order of its slice, not that earlier history is untouched. A verifier SHOULD pin the head hash (`--head`) from an independent source.
