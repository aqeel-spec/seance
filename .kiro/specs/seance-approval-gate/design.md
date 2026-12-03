# Design: Séance approval gate

## Overview

```
 Kiro / CI bot / script                    Reviewer (browser)
        |                                         |
   MCP stdio (src/mcp.js)                         |
   or SDK (src/client.js)                         |
        |  x-seance-agent-key                     | x-seance-reviewer-key
        v                                         v
 +--------------------------- src/server.js ------------------------+
 |  auth (named keys)  ->  routes  ->  Seance domain (core/seance.js) |
 |                                   |        |          |            |
 |                       policy.js classify  canonical.js  ledger.js    |
 |                                   |                                   |
 |                             store.js (atomic JSON file)               |
 |  /api/stream  <- "changed" pings (no data)                            |
 +-----------------------------------------------------------------------+
```

The HTTP server is the only writer of state. The MCP bridge and SDK are thin HTTP clients. This avoids two processes writing the same file and lets a hosted gate serve agents on many machines.

## Key decisions

| Decision | Chosen | Alternatives considered | Why |
| --- | --- | --- | --- |
| What a human signs | SHA-256 of canonical `{tool,target,environment,args}` | Sign the pact id only | An id says nothing about content. A hash makes "approve X, run Y" detectable. |
| Justification in hash? | No | Include it | Rewording the reason does not change what runs. |
| Mismatch handling | Pact becomes `broken`, permanently | Reject but keep pact usable | An agent that tries different arguments has shown intent; force a new request and a new human look. Matches FDE guide section 8: "If any material argument changes, require a new approval." |
| Multiple matching rules | Highest risk wins | First match wins | Rule order mistakes then fail safe. |
| Ledger content | Hashes and changed paths only | Full args | Args may hold secrets or personal data; the hash still commits to them (FDE guide 8.2: never log secrets). |
| Persistence | JSON file, temp-file + rename | SQLite, Postgres | Zero setup for judges. `node:sqlite` is still experimental. The `Store` class is the seam for a database later. |
| Identity | `name:key` pairs in env; demo keys otherwise | OAuth | Fits the deadline; named keys still make self-approval and duplicate-signer checks meaningful. |
| Live updates | SSE that sends only "changed" pings | WebSocket, polling | EventSource cannot send headers, so the stream carries no data; the client re-fetches with its key. |
| MCP transport | Hand-written newline JSON-RPC over stdio | `@modelcontextprotocol/sdk` | Keeps zero dependencies; the five methods needed are small. |
| Dependencies | None | Express, React | Faster cold start, nothing to audit, works offline. |

## Data model

```ts
Pact {
  id: `pact_${uuid}`
  tool, target, environment: string
  args: object
  justification: string
  requestedBy: string
  risk: 'low'|'medium'|'high'|'critical'
  riskReasons: string[]; ruleIds: string[]
  actionHash: hex64
  approvalsRequired: number
  approvals: { reviewer, note, at, actionHash }[]
  rejection: { reviewer, note, at } | null
  breach: { at, attemptedHash, changes: {path, change, before?, after?}[] } | null
  status: 'pending'|'approved'|'redeemed'|'rejected'|'expired'|'broken'
  createdAt, approvedAt, expiresAt, closedAt, redeemedAt?: ISO string
}

LedgerEvent {
  seq: number            // 1-based, no gaps
  at: ISO string
  type: 'pact.requested'|'pact.signed'|'pact.sealed'|'pact.rejected'|'pact.redeemed'|'pact.broken'|'pact.expired'
  actor: string          // agent, reviewer, 'policy' or 'system'
  pactId: string|null
  data: object|null
  prevHash: hex64        // GENESIS = 64 zeros
  hash: hex64            // sha256(canonical(all fields above))
}
```

## State machine

```
pending --sign x N--> approved --redeem(same hash)--> redeemed
   |                     |---redeem(other hash)----> broken
   |--reject------------>|rejected
   |--ttl--> expired     |--ttl--> expired
```

Only `Seance` (core/seance.js) mutates pacts. Each public method: sweep expiry, validate, check state, mutate, append ledger event(s), `store.save()`, `onChange()`, return a clone.

## API

| Method | Path | Role | Notes |
| --- | --- | --- | --- |
| GET | /api/health | none | liveness |
| GET | /api/config | none | demo flag, policy summary, demo keys in demo mode only |
| GET | /api/whoami | any key | role + bound name |
| GET | /api/pacts?status= | any key | newest first, plus status counts |
| POST | /api/pacts | agent | 201 `{pact}` |
| GET | /api/pacts/:id | any key | |
| POST | /api/pacts/:id/decision | reviewer | `{decision, reviewer, note}` |
| POST | /api/pacts/:id/redeem | agent | `{tool,target,environment,args}`; 409 `pact_broken` with `details.changes` |
| GET | /api/ledger?limit&offset | any key | newest first |
| GET | /api/ledger/verify | any key | `{ok,length,headHash}` or `{ok:false,brokenAt,reason}` |
| GET | /api/stream | none | SSE pings only |
| POST | /api/demo/summon | any key, demo only | seeds 5 realistic pacts |

Errors are always `{error:{code,message,details?}}`.

## Error handling

- `GateError(status, code, message, details)` for every expected failure; anything else is logged server-side and returned as a generic 500.
- Corrupt data file or invalid policy: process exits at startup (fail closed).
- MCP: failures become `isError: true` tool results so the agent sees the reason; `ECONNREFUSED` adds a hint that the server is not running.

## Security

- Untrusted input validated at the HTTP boundary (`core/validate.js`), with regex allowlists for tool and environment.
- Keys compared via SHA-256 digests and `timingSafeEqual`.
- Static files served from an allowlist; no path joining with request input.
- CSP blocks inline scripts; the UI builds DOM with `textContent` only.
- Rate limit on writes; capacity cap on pacts.
- Demo mode is explicit in `/api/config`, in the UI banner and in the startup log.

## Testing strategy

Verified during the build with a throwaway end-to-end script against a running server (25 checks: auth, self-approval, duplicate signer, redemption match with reordered keys, replay, tamper, critical two-signer, validation, ledger integrity, CSP) and an MCP stdio session (initialize, tools/list, each tool, unknown method). A committed automated suite is the first follow-up task.

## Reviewer experience

The reviewer UI uses a modern AI action command-center layout. A persistent control rail separates the review queue, protected actions, stopped actions, audit ledger and explanation. The top overview answers four questions before showing detail: what needs me, what is critical, which agents are active, and how many decisions are protected.

A real-state flow visualizes `agent request → policy classification → human decision → exact execution`. Counts come only from loaded pact state; the UI does not simulate agent activity. The hero summarizes the highest-risk pending pact and links directly to the queue. Review cards then present consequence before implementation detail: requester, requested operation, target/environment, justification, policy reason, approval progress, exact payload and action hash. Primary actions use plain language: **Approve exact action** and **Block action**.

The visual language uses dark operational surfaces, cyan for the human-control action, green for verified state, and the existing four risk colors. The séance terms remain secondary risk labels (Whisper, Murmur, Howl, Banshee), always paired with the plain risk level. All agent text is still built through the `h()` helper and `textContent`; CSP, keyboard focus and reduced-motion behavior remain unchanged.

### Navigation and live-browser verification

Sidebar tabs use complete tab relationships (`id`, `aria-controls`, `aria-labelledby`, roving `tabindex`). Activating any tab reveals its panel, transfers programmatic focus to that panel and scrolls it to the top of the viewport, with reduced-motion behavior respected. Arrow keys move between adjacent tabs; Home and End select the first and last tab.

`scripts/browser-smoke.js` starts an isolated demo server and a real installed Edge/Chrome process through the DevTools Protocol. It verifies demo requests, all five tab focus/scroll destinations, a browser approval, the resulting SSE count update, and ledger rendering. It uses Node built-ins and a temporary browser profile only.

### Local credential files

The root `.env` is ignored and holds generated local keys for `release-agent`, `audit-agent`, `reviewer-alice` and `reviewer-bob`. `.env.example` is the committed contract and contains placeholders only. `npm run start:env` and `npm run mcp:env` use Node's native `--env-file` flag, so no dotenv dependency or custom parser is needed. Production hosts must use their secret store.
