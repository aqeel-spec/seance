# Séance HTTP API

The Séance server (`src/server.js`) is the only writer of pact state. Agents, the MCP bridge (`src/mcp.js`), the SDK (`src/client.js`) and the web UI all go through this API.

- Base URL: `https://seance.scribeflow.tech` for the public demo, or `http://localhost:6660` when you run it yourself (set with `PORT`). The curl examples use a shell variable, so set it once: `export SEANCE=https://seance.scribeflow.tech` (PowerShell: `$SEANCE="https://seance.scribeflow.tech"`). In demo mode the server binds to `127.0.0.1` unless `HOST` is set; with configured keys it binds to `0.0.0.0` (see [DEPLOY.md](DEPLOY.md)).
- All request and response bodies are JSON. Requests with a body must send `Content-Type: application/json`.
- A request body must be a JSON object. `null`, an array or a bare value returns `400 invalid_input` with `details.field` set to `body`. An empty body is read as `{}`.
- Maximum request body: 64 KiB. A larger body returns `413 too_large`; the server keeps reading the rest of the upload so the client receives the response. Maximum canonical `args` size: 32 KiB.
- Every JSON response carries `Cache-Control: no-store` and the security headers (strict CSP, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`).

The curl examples use the demo keys `demo-agent-key` and `demo-reviewer-key`, which only work while the server runs in demo mode, that is, with no keys configured (see [DEPLOY.md](DEPLOY.md)). They are written for a POSIX shell; in Windows `cmd`, replace the single quotes around JSON with double quotes and escape the inner ones.

## Authentication and identity

| Header | Role | Used by |
| --- | --- | --- |
| `x-seance-agent-key` | agent | requesting and redeeming pacts |
| `x-seance-agent` | agent name (demo mode only) | identifies the agent when keys are shared |
| `x-seance-reviewer-key` | reviewer | deciding pacts |

Keys are compared through SHA-256 digests with `timingSafeEqual`.

How the name of the caller is decided depends on the mode:

| Mode | Agent name | Reviewer name |
| --- | --- | --- |
| Configured keys (`SEANCE_AGENT_KEYS` and `SEANCE_REVIEWER_KEYS` set) | The name bound to the key. `x-seance-agent` is ignored. | The name bound to the key. `reviewer` in the body is ignored. |
| Demo mode (no keys configured) | `x-seance-agent` header, default `agent` | `reviewer` field in the decision body |

Names must be 1 to 64 characters from letters, digits, space, `_ . @ -`. Surrounding whitespace is trimmed and inner runs of whitespace become one space before the name is stored.

Name comparisons (self-approval, duplicate signers, redemption by the requesting agent, and the agent filter on `GET /api/pacts`) normalise both names first: they are lowercased, and every run of spaces, `_`, `.` and `-` is treated as one separator. So `Gomez  Addams`, `gomez-addams` and `Gomez_Addams` are the same person, and `kiro_agent` equals `kiro-agent`. `@` is not a separator.

"Any key" in the tables below means either a valid agent key or a valid reviewer key.

## Error envelope

Every expected failure returns the same shape:

```json
{
  "error": {
    "code": "invalid_input",
    "message": "tool must be 1-100 characters: letters, digits, _ . : / -",
    "details": { "field": "tool" }
  }
}
```

`details` is present only when the error has extra data. For `invalid_input` it is `{ "field": "<name>" }`. For a broken pact it is `{ "changes": [...] }`. Unexpected server errors are logged on the server and returned as HTTP 500 with code `internal` and no details.

### Error codes

| Code | HTTP | Meaning |
| --- | --- | --- |
| `unauthorized` | 401 | Missing or unrecognised key for the role the route needs |
| `invalid_input` | 400 | A field failed validation, or the body is not a JSON object; `details.field` names it |
| `invalid_json` | 400 | The body is not valid JSON |
| `unsupported_media_type` | 415 | `Content-Type` does not contain `application/json` |
| `too_large` | 413 | Body larger than 64 KiB |
| `rate_limited` | 429 | Exceeded `SEANCE_WRITE_LIMIT` (POST, default 60/min), `SEANCE_READ_LIMIT` (API GET, default 300/min), or SSE stream limits |
| `not_found` | 404 | Unknown route, unknown pact id, or `/api/demo/summon` when keys are configured |
| `capacity` | 507 | The gate already holds `SEANCE_MAX_PACTS` open (`pending` or `approved`) pacts (default 1000). Closed pacts do not count. |
| `not_pending` | 409 | A decision was sent for a pact that is not `pending` |
| `self_approval` | 403 | The reviewer name equals the requesting agent's name (after normalisation) |
| `duplicate_reviewer` | 409 | This reviewer already signed this pact and tried to approve again |
| `wrong_agent` | 403 | A different agent tried to redeem the pact |
| `already_redeemed` | 409 | The pact was already redeemed once |
| `pact_pending` | 409 | Redeem attempted before the pact was approved |
| `pact_rejected` | 409 | Redeem attempted on a rejected pact |
| `pact_expired` | 409 | Redeem attempted on an expired pact |
| `pact_broken` | 409 | The redeemed action differs from the approved one (pact is now void), or the pact was already broken |
| `internal` | 500 | Unexpected server error |

The rate limit applies to every `POST` (including unknown POST routes) and is checked before anything else. It is a fixed one-minute window keyed on the TCP peer address.

## Pact state machine

```
pending --approve (enough distinct reviewers)--> approved --redeem (same hash)------> redeemed
   |                                                |------redeem (different hash)--> broken
   |--reject--> rejected                            |------TTL--> expired
   |--TTL-----> expired
```

| Status | Meaning | Terminal |
| --- | --- | --- |
| `pending` | Waiting for reviewers | no |
| `approved` | Enough signatures (or none needed by policy); may be redeemed once | no |
| `redeemed` | The agent redeemed it with the identical action | yes |
| `rejected` | A reviewer rejected it with a note | yes |
| `expired` | Its TTL passed while `pending` or `approved` | yes |
| `broken` | A redeem was attempted with a different action | yes |

Rules that drive the transitions:

- At request time the policy assigns a risk level and `approvalsRequired` (see [POLICY.md](POLICY.md)). If `approvalsRequired` is 0, the pact starts as `approved` (sealed by policy).
- A `pending` pact expires `pendingTtlMinutes` after creation. Once approved, `expiresAt` is reset to approval time plus `redeemTtlMinutes`.
- Expiry is applied by a sweep every 15 seconds and before every read, decision and redeem.
- One rejection closes the pact. Approvals accumulate until `approvals.length >= approvalsRequired`.
- Each reviewer can sign a pact once. A reviewer who already signed may still reject it while it is `pending`.

### Action hash

`actionHash` is the SHA-256 (hex) of the canonical JSON of `{tool, target, environment, args}`. Canonical JSON sorts object keys and drops `undefined` values, so key order in `args` does not matter, but every value does. `justification` is not part of the hash. Non-finite numbers are rejected. Integers outside the safe range (`Number.isSafeInteger`, about ±9.007e15) are rejected too, because `JSON.parse` has already rounded them; send such values as strings.

## The pact object

```json
{
  "id": "pact_3f1c2a9e-8b7d-4c3a-9f10-2b6e5d4c3a21",
  "tool": "deploy_service",
  "target": "checkout-web",
  "environment": "production",
  "args": { "version": "2026.12.03-rc2", "replicas": 3 },
  "justification": "Ship the checkout timeout fix.",
  "requestedBy": "kiro-agent",
  "risk": "high",
  "riskReasons": ["Changes something in production", "Changes what is running for users"],
  "ruleIds": ["production-write", "deploy"],
  "actionHash": "9b0e...64 hex chars",
  "approvalsRequired": 1,
  "approvals": [],
  "rejection": null,
  "breach": null,
  "status": "pending",
  "createdAt": "2026-12-03T10:00:00.000Z",
  "approvedAt": null,
  "expiresAt": "2026-12-03T11:00:00.000Z",
  "closedAt": null
}
```

- `approvals[]`: `{ reviewer, note, at, actionHash }`.
- `rejection`: `{ reviewer, note, at }` or `null`.
- `breach`: `{ at, attemptedHash, changes }` or `null`. Each change is `{ path, change, before?, after? }` where `change` is `changed`, `added` or `removed`. At most 20 changes are listed.
- `redeemedAt` appears only after redemption.

## Endpoints

| Method | Path | Auth |
| --- | --- | --- |
| GET | [`/api/health`](#get-apihealth) | none |
| GET | [`/api/config`](#get-apiconfig) | none |
| GET | [`/api/whoami`](#get-apiwhoami) | any key |
| GET | [`/api/stream`](#get-apistream) | none |
| GET | [`/api/pacts`](#get-apipacts) | any key |
| POST | [`/api/pacts`](#post-apipacts) | agent |
| GET | [`/api/pacts/:id`](#get-apipactsid) | any key |
| POST | [`/api/pacts/:id/decision`](#post-apipactsiddecision) | reviewer |
| POST | [`/api/pacts/:id/redeem`](#post-apipactsidredeem) | agent |
| GET | [`/api/ledger`](#get-apiledger) | any key |
| GET | [`/api/ledger/verify`](#get-apiledgerverify) | any key |
| POST | [`/api/demo/summon`](#post-apidemosummon) | any key, demo mode only |

`:id` must look like `pact_` followed by a 36-character UUID (`[0-9a-f-]`). Anything else does not match the route and returns `404 not_found` ("No route for ...").

Any other path under `/api/` returns `404 not_found`. Outside `/api/`, only `GET /`, `/index.html`, `/app.js`, `/styles.css` and `/favicon.svg` are served (the web UI); everything else is `404 not_found`.

---

### GET /api/health

Liveness check. No auth.

Response `200`:

```json
{ "ok": true }
```

Errors: none.

```sh
curl $SEANCE/api/health
```

---

### GET /api/config

Mode and policy summary. No auth.

Response `200`:

```json
{
  "demoMode": true,
  "identityBoundKeys": false,
  "policy": {
    "version": 2,
    "defaultRisk": "high",
    "approvalsRequired": { "low": 0, "medium": 0, "high": 1, "critical": 2 },
    "pendingTtlMinutes": 60,
    "redeemTtlMinutes": 15,
    "rules": [{ "id": "read-only", "risk": "low", "reason": "Read-only operation" }]
  },
  "demoKeys": { "agent": "demo-agent-key", "reviewer": "demo-reviewer-key" }
}
```

- `demoMode` is `true` when no keys are configured. `identityBoundKeys` is `true` when both `SEANCE_AGENT_KEYS` and `SEANCE_REVIEWER_KEYS` are set. The two are always opposite, because the server refuses to start with only one of the variables set.
- `demoKeys` is present only in demo mode and always holds the published demo keys. Configured keys are never returned.
- `policy.rules` lists only `id`, `risk` and `reason`, not the match patterns.

Errors: none.

```sh
curl $SEANCE/api/config
```

---

### GET /api/whoami

Returns the role and bound name for the key you send. If both headers are valid, the reviewer key wins.

Response `200`:

```json
{ "role": "reviewer", "name": "alice" }
```

`name` is `null` in demo mode, because demo keys are not bound to a name.

Errors: `401 unauthorized` (neither key recognised).

```sh
curl -H "x-seance-reviewer-key: demo-reviewer-key" $SEANCE/api/whoami
```

---

### GET /api/stream

Server-Sent Events stream. No auth, because `EventSource` cannot send headers. The stream carries no pact data, only a ping saying that something changed. Clients re-fetch with their key.

Response `200`, `Content-Type: text/event-stream`:

```
retry: 3000

data: {"type":"changed","at":"2026-12-03T10:00:00.000Z"}

: keep-alive
```

A `changed` event is sent after every state change. A `: keep-alive` comment is sent every 25 seconds.

Errors: none.

```sh
curl -N $SEANCE/api/stream
```

---

### GET /api/pacts

Lists pacts, newest first, plus a count per status. Expired pacts are swept before listing.

What you see depends on the key:

- Reviewer key: all pacts. If both headers are valid, the reviewer key wins.
- Agent key: only pacts whose `requestedBy` equals the caller's agent name (after normalisation). With configured keys that is the name bound to the key. In demo mode it is the `x-seance-agent` header (default `agent`), so the filter is not a security boundary there.

Query: `status` (optional), one of `pending`, `approved`, `redeemed`, `rejected`, `expired`, `broken`; `limit` (optional, default 200, clamped 1–500); `offset` (optional, default 0).

Response `200`:

```json
{
  "pacts": [ { "id": "pact_...", "status": "pending", "...": "..." } ],
  "total": 1,
  "limit": 200,
  "offset": 0,
  "stats": { "pending": 1, "approved": 0, "redeemed": 0, "rejected": 0, "expired": 0, "broken": 0 }
}
```

`stats` counts all pacts in the gate, regardless of the `status` filter and of the agent filter.

Errors: `401 unauthorized`, `400 invalid_input` (unknown `status`, or in demo mode an invalid `x-seance-agent` with an agent key).

```sh
curl -H "x-seance-reviewer-key: demo-reviewer-key" "$SEANCE/api/pacts?status=pending"
```

---

### POST /api/pacts

An agent asks for approval of one exact action.

Request body:

| Field | Type | Rules |
| --- | --- | --- |
| `tool` | string | 1-100 chars, letters, digits, `_ . : / -` |
| `target` | string | non-empty, at most 200 chars, no control or invisible formatting characters |
| `environment` | string | 1-40 chars, letters, digits, `_ . -` |
| `args` | object | JSON object (use `{}` for none), at most 32 KiB canonical, no non-finite numbers, no integers beyond `Number.isSafeInteger` (send them as strings), no control or invisible formatting characters in keys or string values |
| `justification` | string | 3-1000 chars after trimming |

"Control or invisible formatting characters" means Unicode categories `Cc` and `Cf`: for example NUL, ESC, zero-width spaces and bidi overrides, which could make a reviewer misread what they sign. Inside `args` string values, `\n`, `\r` and `\t` are allowed; in `target` and in `args` keys they are not. The error message names the offending path, for example `args.cmd contains control or invisible formatting characters`. An unsafe integer fails with `args cannot be hashed: Integers larger than 2^53 must be sent as strings`. `args` nested more than 32 levels deep is rejected by the same check.

Other fields are ignored.

Response `201`:

```json
{ "pact": { "id": "pact_...", "status": "pending", "risk": "high", "approvalsRequired": 1, "...": "..." } }
```

`status` is `approved` straight away when the policy requires 0 approvals for the assigned risk.

Errors, in the order they are checked:

| Code | HTTP | When |
| --- | --- | --- |
| `rate_limited` | 429 | too many writes this minute |
| `unauthorized` | 401 | missing or invalid `x-seance-agent-key` |
| `invalid_input` | 400 | demo mode only: invalid `x-seance-agent` (`details.field` is `x-seance-agent`) |
| `unsupported_media_type` | 415 | wrong `Content-Type` |
| `too_large` | 413 | body over 64 KiB |
| `invalid_json` | 400 | body is not JSON |
| `invalid_input` | 400 | `details.field` is `body` (not a JSON object), `tool`, `target`, `environment`, `args` or `justification` |
| `capacity` | 507 | `SEANCE_MAX_PACTS` open pacts already exist |

```sh
curl -X POST $SEANCE/api/pacts \
  -H "Content-Type: application/json" \
  -H "x-seance-agent-key: demo-agent-key" \
  -H "x-seance-agent: kiro-agent" \
  -d '{"tool":"deploy_service","target":"checkout-web","environment":"production","args":{"version":"2026.12.03-rc2","replicas":3},"justification":"Ship the checkout timeout fix."}'
```

---

### GET /api/pacts/:id

Returns one pact. Expiry is swept first, so the status is current.

Response `200`:

```json
{ "pact": { "id": "pact_...", "status": "approved", "...": "..." } }
```

Errors: `401 unauthorized`, `404 not_found` (no such pact, or malformed id).

```sh
curl -H "x-seance-agent-key: demo-agent-key" $SEANCE/api/pacts/pact_3f1c2a9e-8b7d-4c3a-9f10-2b6e5d4c3a21
```

---

### POST /api/pacts/:id/decision

A reviewer approves or rejects a pending pact.

Request body:

| Field | Type | Rules |
| --- | --- | --- |
| `decision` | string | `approve` or `reject` |
| `reviewer` | string | demo mode only: the reviewer's name (1-64 chars, letters, digits, space, `_ . @ -`). Ignored with configured keys. |
| `note` | string | optional for `approve`; at least 3 chars for `reject`. Trimmed and cut to 500 chars. |

Response `200` with the updated pact:

```json
{ "pact": { "id": "pact_...", "status": "approved", "approvals": [ { "reviewer": "alice", "note": "", "at": "...", "actionHash": "..." } ], "...": "..." } }
```

After an approval the pact stays `pending` until `approvals.length` reaches `approvalsRequired`, then becomes `approved` with a new `expiresAt`. A rejection sets `status` to `rejected` and fills `rejection`.

Errors, in the order they are checked:

| Code | HTTP | When |
| --- | --- | --- |
| `rate_limited` | 429 | too many writes this minute |
| `unsupported_media_type` | 415 | wrong `Content-Type` (the body is read before the key is checked) |
| `too_large` | 413 | body over 64 KiB |
| `invalid_json` | 400 | body is not JSON |
| `invalid_input` | 400 | body is not a JSON object (`field: body`) |
| `unauthorized` | 401 | missing or invalid `x-seance-reviewer-key` |
| `invalid_input` | 400 | demo mode: invalid `reviewer` (`details.field` is `reviewer`) |
| `not_found` | 404 | no such pact |
| `invalid_input` | 400 | `decision` is not `approve`/`reject` (`field: decision`), or a rejection note is shorter than 3 chars (`field: note`) |
| `not_pending` | 409 | pact is not `pending` (includes pacts that just expired) |
| `self_approval` | 403 | reviewer name equals `requestedBy` after normalisation (applies to approve and reject) |
| `duplicate_reviewer` | 409 | `approve` from a reviewer who already signed. A `reject` from that reviewer is accepted. |

```sh
curl -X POST $SEANCE/api/pacts/pact_3f1c2a9e-8b7d-4c3a-9f10-2b6e5d4c3a21/decision \
  -H "Content-Type: application/json" \
  -H "x-seance-reviewer-key: demo-reviewer-key" \
  -d '{"decision":"approve","reviewer":"alice","note":"Staging tests passed"}'
```

Reject:

```sh
curl -X POST $SEANCE/api/pacts/pact_3f1c2a9e-8b7d-4c3a-9f10-2b6e5d4c3a21/decision \
  -H "Content-Type: application/json" \
  -H "x-seance-reviewer-key: demo-reviewer-key" \
  -d '{"decision":"reject","reviewer":"alice","note":"Wait for the change freeze to end"}'
```

---

### POST /api/pacts/:id/redeem

The requesting agent redeems an approved pact immediately before it runs the action. The server hashes the submitted action and compares it with `actionHash`. A match moves the pact to `redeemed`. A mismatch moves it to `broken` permanently.

Request body: `tool`, `target`, `environment`, `args`, validated with the same rules as `POST /api/pacts`. `justification` is not needed and other fields are ignored.

Response `200`:

```json
{ "ok": true, "pact": { "id": "pact_...", "status": "redeemed", "redeemedAt": "...", "...": "..." } }
```

Mismatch response `409`:

```json
{
  "error": {
    "code": "pact_broken",
    "message": "The action differs from what was approved. The pact is void; request a new one.",
    "details": {
      "changes": [ { "path": "args.replicas", "change": "changed", "before": 3, "after": 30 } ]
    }
  }
}
```

Errors, in the order they are checked:

| Code | HTTP | When |
| --- | --- | --- |
| `rate_limited` | 429 | too many writes this minute |
| `unauthorized` | 401 | missing or invalid `x-seance-agent-key` |
| `invalid_input` | 400 | demo mode: invalid `x-seance-agent` |
| `unsupported_media_type` | 415 | wrong `Content-Type` |
| `too_large` | 413 | body over 64 KiB |
| `invalid_json` | 400 | body is not JSON |
| `invalid_input` | 400 | body is not a JSON object (`field: body`) |
| `not_found` | 404 | no such pact |
| `invalid_input` | 400 | invalid `tool`, `target`, `environment` or `args` |
| `wrong_agent` | 403 | caller is not `requestedBy` (after normalisation) |
| `already_redeemed` | 409 | pact already redeemed |
| `pact_pending`, `pact_rejected`, `pact_expired`, `pact_broken` | 409 | pact is in that status |
| `pact_broken` | 409 | action hash differs; `details.changes` lists the differences |

```sh
curl -X POST $SEANCE/api/pacts/pact_3f1c2a9e-8b7d-4c3a-9f10-2b6e5d4c3a21/redeem \
  -H "Content-Type: application/json" \
  -H "x-seance-agent-key: demo-agent-key" \
  -H "x-seance-agent: kiro-agent" \
  -d '{"tool":"deploy_service","target":"checkout-web","environment":"production","args":{"replicas":3,"version":"2026.12.03-rc2"}}'
```

(The `args` keys are in a different order from the request. That still matches, because the hash uses canonical JSON.)

---

### GET /api/ledger

Reads the hash-chained audit ledger, newest event first.

Query: `limit` (default 100, clamped to 1-500), `offset` (default 0).

Response `200`:

```json
{
  "total": 42,
  "events": [
    {
      "seq": 42,
      "at": "2026-12-03T10:05:00.000Z",
      "type": "pact.redeemed",
      "actor": "kiro-agent",
      "pactId": "pact_...",
      "data": { "actionHash": "..." },
      "prevHash": "...",
      "hash": "..."
    }
  ]
}
```

Event types and their `data`. Raw `args` are never stored in the ledger.

| Type | Actor | `data` |
| --- | --- | --- |
| `pact.requested` | agent | `tool, target, environment, risk, ruleIds, actionHash, approvalsRequired` |
| `pact.sealed` | `policy` (auto-approved) or the last reviewer | `{actionHash, by: "policy", risk}` or `{actionHash, reviewers}` |
| `pact.signed` | reviewer | `actionHash, signature` (count so far), `of` (required) |
| `pact.rejected` | reviewer | `actionHash, note` |
| `pact.redeemed` | agent | `actionHash` |
| `pact.broken` | agent | `approvedHash, attemptedHash, changedPaths` |
| `pact.expired` | `system` | `from` (previous status) |

Each `hash` is SHA-256 of the canonical JSON of `seq, at, type, actor, pactId, data, prevHash`. The first event's `prevHash` is 64 zeros.

Errors: `401 unauthorized`.

```sh
curl -H "x-seance-reviewer-key: demo-reviewer-key" "$SEANCE/api/ledger?limit=20&offset=0"
```

---

### GET /api/ledger/verify

Recomputes the whole hash chain.

Response `200` when intact:

```json
{ "ok": true, "length": 42, "headHash": "..." }
```

Response `200` when broken:

```json
{ "ok": false, "length": 42, "brokenAt": 17, "reason": "Event #17 content was altered after it was written" }
```

Other `reason` values: `Sequence gap: expected #N, found #M` and `Event #N does not link to event #N-1`.

The server runs the same check on the data file at startup and refuses to start if the ledger is broken. This endpoint checks the ledger the running server holds in memory.

Errors: `401 unauthorized`.

```sh
curl -H "x-seance-agent-key: demo-agent-key" $SEANCE/api/ledger/verify
```

---

### POST /api/demo/summon

Creates five sample pacts (`read_logs`, `update_ticket`, `deploy_service`, `send_email`, `drop_table`) from agents `kiro-agent` and `support-bot`. Only available in demo mode; with configured keys it returns `404 not_found`. No request body is read. With the shipped policy, `read_logs` (low) and `update_ticket` (medium) are approved by policy, `deploy_service` and `send_email` need one reviewer, and `drop_table` needs two.

Response `201`:

```json
{ "pacts": [ { "id": "pact_...", "tool": "read_logs", "status": "approved", "...": "..." } ] }
```

Errors, in the order they are checked: `429 rate_limited`, `404 not_found` (keys are configured), `401 unauthorized`, `507 capacity`. Pacts are created one by one, so a `capacity` error can arrive after some of the five were already created.

```sh
curl -X POST -H "x-seance-reviewer-key: demo-reviewer-key" $SEANCE/api/demo/summon
```

## End-to-end example

```sh
# 1. Agent requests a pact
curl -s -X POST $SEANCE/api/pacts \
  -H "Content-Type: application/json" -H "x-seance-agent-key: demo-agent-key" -H "x-seance-agent: kiro-agent" \
  -d '{"tool":"deploy_service","target":"checkout-web","environment":"production","args":{"replicas":3},"justification":"Ship the fix"}'
# -> 201, status "pending", risk "high", approvalsRequired 1

# 2. Reviewer approves (as someone other than kiro-agent)
curl -s -X POST $SEANCE/api/pacts/<id>/decision \
  -H "Content-Type: application/json" -H "x-seance-reviewer-key: demo-reviewer-key" \
  -d '{"decision":"approve","reviewer":"alice"}'
# -> 200, status "approved"

# 3. Agent redeems with the identical action, then runs it
curl -s -X POST $SEANCE/api/pacts/<id>/redeem \
  -H "Content-Type: application/json" -H "x-seance-agent-key: demo-agent-key" -H "x-seance-agent: kiro-agent" \
  -d '{"tool":"deploy_service","target":"checkout-web","environment":"production","args":{"replicas":3}}'
# -> 200, {"ok":true,...,"status":"redeemed"}
```

Séance only authorises. Running the action is the caller's job, after a successful redeem.
