# Review: Séance approval gate API (server, core, MCP bridge, SDK, policy)

Séance binds human approval to the SHA-256 of `{tool, target, environment, args}`. An agent can redeem a pact once, and only with an identical action. The binding mechanics are mostly sound: canonical hashing, one-shot redemption, a permanent `broken` state on mismatch, and identity taken from named keys in configured mode. The weak points are around the hash. The shipped policy auto-approves anything it does not recognise. Several risky tool names slip through the regexes. `SEANCE_DEMO=1` publishes real keys. Redemption has one crash path that lets an agent try a mismatched action without breaking the pact.

Watch for: real keys leaked by `/api/config` when `SEANCE_DEMO=1` is combined with configured keys (confirmed). Fail-open default risk: `git_push_force`, `rm`, `run_shell {"command":"rm -rf /"}` are all auto-sealed (confirmed). Read-verb prefixes such as `query` and `get_or_create_user` count as low risk even in production (confirmed). A redeem with an extra `constructor` key returns 500 and leaves the pact `approved` with no ledger event (confirmed).

**Verdict**: NEEDS_CHANGES (original review)

## Fix status (after the review)

Each fixed item has a regression test tagged `(review <id>)` in `test/`. 96/96 tests pass.

| Finding | Status |
| --- | --- |
| C1 real keys published | Fixed: `SEANCE_DEMO` removed; demo mode only without configured keys |
| H1 default fails open | Fixed: `defaultRisk: high`; rules can match `args`; new `shell` and `destructive-args` rules |
| H2 read-prefix override | Fixed: read rule is an anchored allowlist with a `toolNot` denylist; `query`/`fetch` no longer low |
| H3 regex gaps | Fixed: tool names normalised (camelCase, separators) and verb lists widened |
| H4 production aliases | Fixed: `prod`, `prd`, `production`, `live` matched as words |
| H5 demo self-approval | Mitigated: demo binds to `127.0.0.1` by default. Demo keys are still public by design |
| M1 breach diff crash | Fixed: `Object.hasOwn` in `diffPaths` |
| M2 ledger | Fixed: server refuses to start on a broken or truncated ledger; `Store` writes an append-only `.anchor` head file (optionally HMAC-signed via `SEANCE_LEDGER_HMAC_KEY`) |
| M3 key lists | Fixed: half-config, short and reused keys refuse to start |
| M4 capacity | Fixed: only open pacts count |
| M5 rate limiter | Fixed: expired-window eviction instead of clearing active hits, `SEANCE_TRUST_PROXY`, GET read limit (`SEANCE_READ_LIMIT`), and `GET /api/pacts` pagination (`limit`/`offset`/`total`) |
| M6 no rollback on save failure | Fixed: `#transact()` snapshots `store.state` and rolls back pacts and ledger if `store.save()` throws |
| M7 display spoofing | Fixed: control/format characters rejected in `target` and `args` |
| L1 name normalisation | Fixed: `identityKey()` collapses case, whitespace and `_ . -` |
| L2 signer can't reject | Fixed |
| L3 unsafe integers | Fixed: rejected; send as strings |
| L4 null body | Fixed: 400 `invalid_input` |
| L5 413 | Fixed: body is drained and 413 delivered |
| L6 MCP robustness | Fixed: non-object → -32600; notifications never answered. `protocolVersion` still echoed |
| L7 MCP hint | Fixed: names `SEANCE_URL`, covers more error codes |
| L8 SSE | Fixed: global (`SEANCE_MAX_STREAMS`) and per-IP (`SEANCE_MAX_STREAMS_PER_IP`) connection caps plus backpressure/error cleanup |
| L9 policy typos / pact visibility | Fixed: unknown keys and duplicate ids rejected; agents list only their own pacts |
| L10 spec drift / SDK | Fixed: `ledger()`, `requestPact()`, and `verifyLedger()` sweep expiry safely; `SeanceClient` preserves base path prefixes and enforces `requestTimeoutMs` via `AbortSignal.timeout` |

Method: I read every file in scope and checked the claims marked "confirmed" with a throwaway in-memory probe (`.scratch/review-probe.mjs`) and a stdin probe of `src/mcp.js`. I edited no source files. Line numbers refer to the files as they are today.

## High-level view

**Key handling.** Configured mode binds identity to keys correctly. Demo mode does not, and it is the default. The server binds to `0.0.0.0` and serves both demo keys from an unauthenticated endpoint, so the agent the gate is meant to constrain can fetch the reviewer key and sign its own pact under any name. Setting `SEANCE_DEMO=1` on top of configured keys is worse: the same endpoint then publishes the first real agent key and the first real reviewer key.

**Policy.** Classification is the weakest layer. `defaultRisk` is `medium` and medium needs 0 approvals, so any tool that matches no rule is sealed immediately. The rules only look at the tool name, which the agent chooses, and never at `args`. The regexes miss common spellings of destructive, money and credential tools. Production is recognised only by `^prod`. Any tool whose name starts with a read verb skips the production-write rule entirely. The dogfooding rule in `security.md` is therefore a rubber stamp: a shell tool carrying `rm -rf` is classified medium and auto-approved.

**Binding and redemption.** The hash binding holds for honest JSON. One crash path in the breach diff lets an agent send a mismatched action, get a 500, and keep the pact. Integers above 2^53 are rounded before hashing, so the value a reviewer sees can differ from what a non-JS executor parses. Bidi and zero-width characters in `target` and in string args can make a reviewer misread what they are signing.

**Ledger and state.** The ledger detects edits but not deletion of its newest events. The server starts with a broken ledger and only logs it. In-memory state is not rolled back when a save fails. The 1000-pact cap counts closed pacts, so any agent key can permanently fill the gate.

**Edges.** The rate limiter, SSE stream and MCP bridge each have smaller robustness gaps. The MCP bridge crashes on a `null` line and replies to notifications.

<details>
<summary>Issues (23)</summary>

1. **[Critical] Real keys published in demo override.** `/api/config` returns `AGENTS[0].key` and `REVIEWERS[0].key` whenever `DEMO_MODE` is true, including configured keys when `SEANCE_DEMO=1`. Only publish the hard-coded demo keys, or refuse to start with both set.
2. **[High] Default risk fails open.** Unmatched tools are sealed with 0 approvals. Set `defaultRisk` to `high` (or `medium: 1`) and update Requirement 2.4.
3. **[High] Read-verb prefix overrides production-write.** `query`, `get_or_create_user`, `fetch_and_apply` in production are classified `low`. Restrict the low-risk rule to an explicit allowlist and stop excluding prefix matches from production-write.
4. **[High] Destructive, credential and money regexes miss common names.** `git_push_force`, `rm`, `remove_user`, `setSecret`, `grant_admin`, `refundOrder` all get default risk. Normalise camelCase to separators and broaden the verb lists.
5. **[High] Production detected only by `^prod`.** `prd`, `live`, `eu-production` skip `production-write` and `destructive-production`. Allowlist known non-production environments and treat everything else as production.
6. **[High] Default demo mode lets the agent self-approve.** The agent reads the reviewer key from `/api/config` and signs as any name. Bind demo mode to `127.0.0.1` and stop serving the reviewer key to agent callers.
7. **[Medium] Breach diff crashes on inherited key names.** An extra `constructor` or `toString` key gives a 500 and no `broken` state. Use `Object.hasOwn` in `diffPaths` and break the pact before computing the diff.
8. **[Medium] Ledger tail truncation undetected; broken ledger does not stop startup.** Anchor the head hash (persist `seq`/`headHash` separately or sign it) and exit on a failed verify.
9. **[Medium] Key lists not validated.** The same key under an agent and a reviewer name, duplicate keys, one-character keys, and a half-configured setup are all accepted. Reject them at startup.
10. **[Medium] Capacity counts closed pacts.** 1000 requests permanently brick the gate with `507 capacity`. Count only open pacts, or archive closed ones.
11. **[Medium] Rate limiting is bypassable and leaves reads unthrottled.** `hits.clear()` can be forced, and `GET /api/pacts` returns every pact without paging. Evict per entry, throttle reads, and paginate.
12. **[Medium] No rollback when save fails.** Pact and ledger are mutated before `store.save()`, so a failed save returns 500 while memory has moved on. Save a copy first, or roll back on error.
13. **[Medium] Display spoofing via Unicode format characters.** `target` and string args accept U+202E, U+200B and similar. Reject `\p{Cc}`/`\p{Cf}` in `target` and show such characters escaped in the UI.
14. **[Low] Name comparison ignores internal whitespace and separators.** `Gomez Addams` and `Gomez  Addams` both sign one critical pact. Collapse whitespace in `validateName` and compare a normalised form.
15. **[Low] A reviewer who signed cannot reject.** `duplicate_reviewer` fires before the reject branch. Skip the duplicate check for `reject`.
16. **[Low] Unsafe integers are rounded before hashing.** Reject integral numbers outside `Number.isSafeInteger` in args.
17. **[Low] `null` body on `/decision` gives 500.** Check the body is an object before reading `body.reviewer`.
18. **[Low] Oversized body never gets its 413.** `req.destroy()` kills the socket before the response is written. Stop reading instead, send 413, then close.
19. **[Low] MCP bridge crashes on `null` and answers notifications.** Guard non-object messages, never reply when `id` is absent, and negotiate `protocolVersion`.
20. **[Low] MCP unreachable-server hint does not match spec.** The spec says to suggest `SEANCE_URL`, and only `ECONNREFUSED` is handled. Name the variable and cover `ENOTFOUND`/`ETIMEDOUT`.
21. **[Low] SSE stream has no connection cap or backpressure.** Cap the number of streams and drop clients whose `write()` returns false.
22. **[Low] Policy loader accepts typos and agents see all pacts.** Unknown `match` keys are ignored and rule ids can repeat. Any agent key can read every agent's args. Reject unknown keys, and filter `GET /api/pacts` by `requestedBy` for agents.
23. **[Low] Spec drift in expiry sweep and SDK URLs.** `ledger()`/`verifyLedger()`/`requestPact()` skip the sweep, and the SDK drops a base path and has no timeout. Sweep in every public method, resolve paths relative to `baseUrl`, and add an `AbortSignal.timeout`.

</details>

<details>
<summary>Details</summary>

## Critical

### C1. `SEANCE_DEMO=1` publishes configured keys

**Where:** `src/server.js:36-39` (mode and key lists), `src/server.js:211` (`body.demoKeys = { agent: AGENTS[0].key, reviewer: REVIEWERS[0].key }`), `src/server.js:278-282` (summon).

`DEMO_MODE` is `!configured || SEANCE_DEMO === '1'`, but `AGENTS` and `REVIEWERS` hold the configured keys whenever `configured` is true. `/api/config` takes no authentication, so in this combination it publishes the first real agent key and the first real reviewer key. `/api/demo/summon` is also enabled, and it creates pacts whose `requestedBy` is forged as `kiro-agent`/`support-bot` regardless of which key called it. Confidence: confirmed by reading.

**Failing input:**
```
SEANCE_AGENT_KEYS=ci:agent-secret SEANCE_REVIEWER_KEYS=alice:rev-secret SEANCE_DEMO=1 npm start
curl http://host:6660/api/config
  -> "demoKeys":{"agent":"agent-secret","reviewer":"rev-secret"}
curl -X POST .../api/pacts/<id>/decision -H "x-seance-reviewer-key: rev-secret" \
  -H "content-type: application/json" -d '{"decision":"approve"}'   # signs as alice
```

**Fix:** keep demo keys as constants and publish only those constants, never `AGENTS[0]`/`REVIEWERS[0]`. Better, make `SEANCE_DEMO=1` together with configured keys a startup error. The current combination contradicts security rule 7, whose intent is that demo mode is never mixed with real identity.

## High

### H1. Default risk fails open, and policy never sees `args`

**Where:** `config/policy.json:3` (`"defaultRisk": "medium"`), `config/policy.json:6` (`"medium": 0`), `src/core/policy.js:75-89` (classify returns `defaultRisk` when nothing matches).

Any tool that no rule matches is sealed by policy immediately. The agent picks the tool name, and classification ignores `args`, so the gate only works if every agent names every risky tool after one of the listed verbs. The comment in `policy.js` says the policy "fails toward caution", but the default does the opposite. Confidence: confirmed (probe output below).

**Failing inputs** (all `environment: "staging"` or `"local"`, all `approvals=0`, all sealed at request time):
```
git_push_force            -> medium, 0 approvals
git_push {force:true}     -> medium, 0 approvals
rm / rm_file / remove_user-> medium, 0 approvals
run_shell {"command":"rm -rf /"}          -> medium, 0 approvals
execute_pwsh {"command":"git push -f"}    -> medium, 0 approvals
terraform_apply           -> medium, 0 approvals
```
The last two matter for this repository. The dogfooding rule in `.kiro/steering/security.md` tells Kiro to request a pact for destructive shell commands with the command in `args`. Whatever tool name Kiro picks (`run_shell`, `execute_pwsh`), the policy seals the pact without a human.

**Fix:** set `defaultRisk: "high"`, or set `approvalsRequired.medium: 1`. Add a rule for generic executors (`(^|[_.:/-])(shell|exec|pwsh|bash|cmd|run_command|sql)([_.:/-]|$)` at `high`). Requirement 2.4 says "default: low and medium" need zero approvals, so update `requirements.md` and `openspec/specs/approval-gate/spec.md` along with the policy.

### H2. A read-verb prefix makes any tool low risk, even in production

**Where:** `config/policy.json:17` (`read-only`: `^(read|get|list|search|describe|fetch|query)([_.:/-]|$)`), `config/policy.json:23` (`production-write` uses the same regex as `toolNot`).

The low-risk rule matches on the first word only, and `production-write` is suppressed for exactly those tools. A tool named after a read verb can therefore write in production and still be classified low. Only the other high rules (deploy, destructive…) can catch it. Confidence: confirmed.

**Failing inputs** (`environment: "production"`):
```
query {"sql":"DELETE FROM orders"}  -> low, 0 approvals, rules=read-only
get_or_create_user                  -> low, 0 approvals
fetch_and_apply                     -> low, 0 approvals
read_modify_write_config            -> low, 0 approvals
```

**Fix:** stop using a name prefix as proof of read-only. Use an explicit allowlist for the low rule (`^(read_logs|get_pact|list_services|…)$`). Remove the `toolNot` exclusion from `production-write` so every production action is at least high unless allowlisted. Leave `query` off the list, since it carries arbitrary SQL.

### H3. Destructive, credential and money regexes miss common spellings

**Where:** `config/policy.json:47` and `:53` (destructive), `:59` (security-controls), `:41` (money), `:29` (external-comms).

Confidence: confirmed (probe).

The `destructive` rule matches only `force[_-]?push`, so the word order `push_force`, the separators `.`/`:`/`/`, and flags inside args are all missed. `rm` is only matched as `rm[_-]?rf`. Verbs like `remove`, `erase`, `terminate`, `kill`, `revoke`, `reset`, `uninstall` and `overwrite` are absent. In production these fall back to `production-write` (high) instead of `destructive-production` (critical), so they need 1 signature instead of 2. Outside production they need 0.

The `security-controls` and `money` rules need a separator or a string boundary on both sides of the keyword, so camelCase names never match. Privilege verbs are absent.

The `external-comms` rule requires the noun to follow the verb immediately.

**Failing inputs:**
```
git_push_force  (production) -> high (1 approval), expected critical
force.push      (staging)    -> medium, 0 approvals
rm              (staging)    -> medium, 0 approvals
remove_user     (staging)    -> medium, 0 approvals
setSecret       (staging)    -> medium, 0 approvals   (security-controls missed)
grant_admin     (staging)    -> medium, 0 approvals
refundOrder / createRefund   -> medium, 0 approvals   (money missed)
send_bulk_email / email_customers (staging) -> medium, 0 approvals
```
`drop` is matched as a bare substring, so it also produces false positives: `get_dropdown_options` in production is classified critical.

**Fix:** in `classify`, normalise the tool name before matching. Insert `_` at camelCase boundaries and map `.:/-` to `_`, so every rule can use `(^|_)word(_|$)`. Then extend the verb lists, for example destructive: `(^|_)(delete|del|drop|destroy|truncate|wipe|purge|rm|remove|erase|terminate|kill|revoke|reset|uninstall|overwrite)(_|$)`, `(^|_)(force_push|push_force)(_|$)`, and `(^|_)rm_rf(_|$)`. Treat any `force` token as destructive. Add `grant|admin|sudo|acl|policy|token|password|ssh_key|cert` to security-controls. Even with a perfect regex, tool names are agent-chosen, which is why H1's safe default matters more than the regex.

### H4. Production is recognised only by `^prod`

**Where:** `config/policy.json:23` and `:53` (`"environment": "^prod"`), `src/core/validate.js:14` (`ENV_RE` allows any label).

The agent declares the environment and Séance never checks it, so the policy sees whatever label the agent sends. Common production labels and region-prefixed names do not start with `prod`. Confidence: confirmed.

**Failing inputs:**
```
drop_table / prd             -> high (1 approval), expected critical (2)
drop_table / live            -> high (1 approval)
update_config / prd          -> medium, 0 approvals
deploy... / eu-production    -> production-write does not match
```

**Fix:** invert the rule. Name the non-production environments (`^(local|dev|test|staging|sandbox)$`) and treat every other label as production. The cleaner way is a `"environments"` allowlist in the policy, with validation rejecting unknown environments with `invalid_input`. Document that `environment` is self-declared and that the executor must check it against reality before redeeming.

### H5. Default demo mode lets the requesting agent sign its own pact

**Where:** `src/server.js:17` (`HOST` defaults to `0.0.0.0`), `:36-39` (demo is the default when either key variable is missing), `:143` (agent name from `x-seance-agent` header), `:149` (reviewer name from body), `:211` (`/api/config` serves both keys without auth). `src/mcp.js:12-13` defaults to `demo-agent-key`.

With `npm start` and no environment variables, every machine that can reach the port can fetch both keys. The agent itself can call `GET /api/config`, read `demoKeys.reviewer`, and approve its own critical pact as `Gomez` and then `Wednesday`. Both identities are self-asserted, so `self_approval` and `duplicate_reviewer` check nothing. The banner and the log do surface demo mode as rule 7 requires, but rule 4 ("the requesting agent can never sign") is unenforceable in the default deployment. Confidence: confirmed by reading.

**Failing input:**
```
GET  /api/config                                   -> demoKeys.reviewer = "demo-reviewer-key"
POST /api/pacts   (agent key)   drop_table/production -> pending, 2 required
POST /api/pacts/<id>/decision  x-seance-reviewer-key: demo-reviewer-key  {"decision":"approve","reviewer":"Gomez"}
POST /api/pacts/<id>/decision  ...                                        {"decision":"approve","reviewer":"Wednesday"}
-> approved
```

**Fix:** in demo mode, bind to `127.0.0.1` unless `HOST` is set explicitly. Return `demoKeys.reviewer` only to loopback callers. Refuse a decision whose request also carries a valid agent key. If the defaults are kept as-is, at least say in `product.md`/`security.md` that demo mode provides no agent/reviewer separation.

## Medium

### M1. Breach diff crashes on inherited property names, so the pact survives a mismatched redemption

**Where:** `src/core/canonical.js:39-42` (`key in before` / `key in after`), `src/core/seance.js:211-215` (`diffPaths` runs before the status changes to `broken`).

`diffPaths` uses `in`, which also sees `Object.prototype`. For a key like `constructor` or `toString`, it reads the inherited function and passes it to `canonicalize`, which throws `TypeError: Unsupported type in canonical JSON: function`. The throw happens before `pact.status = 'broken'` and before the ledger append. The server returns a generic 500, the pact stays `approved`, and no `pact.broken` event is written. An agent can therefore attempt a different action without the one-strike consequence the design promises, and without leaving an audit trace. Confidence: confirmed (probe: status after = `approved`, ledger = `pact.requested,pact.sealed`, a later honest redeem succeeds).

**Failing input:**
```
approved args: {"a":1}
POST /redeem  {"tool":...,"args":{"a":1,"constructor":"x"}}   -> 500 internal, pact still approved
POST /redeem  {"tool":...,"args":{"a":1}}                      -> 200 redeemed
```

**Fix:** use `Object.hasOwn(before, key)` / `Object.hasOwn(after, key)` and read values only through own properties. In `redeem`, set `broken`, write the ledger event and save before computing the diff for the response, or wrap the diff so a failure still breaks the pact.

### M2. Ledger misses tail truncation, and a broken ledger does not stop the server

**Where:** `src/core/ledger.js:38-54`, `src/server.js:310-315`.

`verifyLedger` walks from genesis, so deleting the newest N events leaves a valid chain. A writer with file access can erase `pact.signed`/`pact.redeemed` evidence for the latest actions and verification still returns `ok: true`. At startup, a broken chain is only logged and the server keeps serving. Pact state in `pacts[]` is also never checked against the ledger, so editing a pact's `status` to `approved` passes verification. Confidence: confirmed (probe: dropping the last 2 events returns `ok: true`).

**Failing input:** remove the last two objects from `data/seance.json` → `ledger`, start the server → `ledger: intact, N-2 events`.

**Fix:** persist the head `seq` and `hash` somewhere the data-file writer cannot rewrite alongside it, such as a separate append-only file, an HMAC with a key from env, or periodic export. Make `verifyLedger` compare against that anchor. On startup, exit when verification fails, in line with the intent of security rule 5. Optionally rebuild each pact's status from the ledger and refuse to start on a mismatch.

### M3. Key lists are not checked for overlap, duplicates or strength

**Where:** `src/server.js:24-34` (`parseKeys`), `:36-39`, `:42-48` (`findKey` returns the last match).

Nothing stops the same key string from appearing under an agent name and a reviewer name. The agent then authenticates as a reviewer, and `self_approval` passes because the names differ. Duplicate keys within one list resolve silently to the last entry. One-character keys are accepted. If only one of `SEANCE_AGENT_KEYS`/`SEANCE_REVIEWER_KEYS` is set, the server silently drops it and falls back to demo keys. The log does say DEMO, but an operator who believed they configured reviewers is now running with public keys. Confidence: confirmed by reading.

**Failing input:** `SEANCE_AGENT_KEYS=bot:k1 SEANCE_REVIEWER_KEYS=alice:k1` → the agent `bot` signs as `alice`.

**Fix:** at startup, reject any key present in both lists, duplicate keys, duplicate names, and keys shorter than about 16 characters. Exit with an error when exactly one of the two variables is set.

### M4. The pact cap counts closed pacts, so the gate bricks permanently

**Where:** `src/core/seance.js:92-95`.

`this.#pacts.length >= this.maxPacts` includes redeemed, rejected, expired and broken pacts, and nothing removes them. One agent key at the default 60 writes per minute fills the gate in about 17 minutes. In demo mode `/api/demo/summon` adds 5 per call. After that every request returns `507 capacity` until someone edits the data file. This fails closed, but it is a denial of service on the approval path. Confidence: confirmed by reading.

**Failing input:** 1000 × `POST /api/pacts` with `read_logs` (auto-sealed) → every later request gets 507.

**Fix:** count only open pacts toward the cap, plus a per-agent open-pact cap, and archive closed pacts to a separate file while keeping their ledger events.

### M5. Rate limiter is easy to reset and does not cover expensive reads

**Where:** `src/server.js:63-74`, `src/server.js:238-240`.

When the map passes 10,000 entries, `hits.clear()` resets every client's counter at once. An attacker with many source addresses (an IPv6 /64 is enough) can reset the limiter every minute. Behind a reverse proxy every client shares one `remoteAddress`, so 60 writes per minute becomes global. GETs are not limited at all. `GET /api/pacts` runs `sweepExpired`, clones every pact (up to 1000 × 32 KB of args, about 32 MB of JSON) and has no paging, so a looped GET with any valid key is a cheap CPU/memory DoS. Confidence: likely (the reasoning is direct, but I did not load-test it).

**Fix:** evict expired windows individually instead of clearing the map. Add an opt-in `trust proxy` setting that uses `X-Forwarded-For`. Apply a separate, higher limit to GETs. Add `limit`/`offset` to `GET /api/pacts`, or omit `args` from list responses.

### M6. Memory is not rolled back when persistence fails

**Where:** `src/core/seance.js:45-48` (`#commit`), and every mutation before it (for example `:227-232` in `redeem`).

Every transition mutates the pact and appends to the in-memory ledger, then calls `store.save()`. If the save throws (disk full, or `EPERM` on Windows when an antivirus or editor holds `seance.json` during `renameSync`), the caller gets 500 while memory already shows the new state. The next successful save then persists it. A reviewer who saw an error and signs again gets `duplicate_reviewer`. An agent whose redeem returned 500 gets `already_redeemed` on retry. Requirement 6.4 ("persist each change atomically before responding") holds only on the success path. Confidence: likely.

**Fix:** apply transitions to a copy of state, save the copy, and swap it in only after the save succeeds. Alternatively, snapshot `pacts.length`/`ledger.length` and the touched pact before the mutation and restore them in a `catch` around `save()`.

### M7. Unicode format characters let an agent spoof what the reviewer sees

**Where:** `src/core/validate.js:35-37` (`target` accepts any characters), and string values inside `args`.

`target` and arg strings may contain bidi overrides (U+202E), isolates (U+2066-2069), zero-width characters (U+200B/U+200D) and control characters. `textContent` prevents injection but still renders them, so the string a reviewer reads can differ from the bytes being hashed. For example, `target: "orders_archive_2019\u200B"` looks identical to the archive table, and an RLO sequence can visually reorder `staging`/`production` inside an arg string. The executor runs on the exact bytes, so the reviewer may be signing for something other than what they read. Confidence: likely (it depends on how the UI renders, and `public/app.js` is out of scope).

**Fix:** in `validateAction`, reject `\p{Cc}` and `\p{Cf}` in `target`. In the UI, render args with those code points escaped (`\u202E`) and flag their presence on the card.

## Low

### L1. Reviewer name comparison only trims and lowercases

**Where:** `src/core/seance.js:21` (`sameName`), `src/core/validate.js:15` (`NAME_RE`).

`NAME_RE` is ASCII-only, so Unicode homoglyph names are already rejected. Internal whitespace and separators are not normalised, though. `Gomez Addams` and `Gomez  Addams` count as two reviewers. `kiro_agent`, `kiro.agent` and `kiroagent` all pass the `self_approval` check for `kiro-agent`. This matters wherever names are self-asserted (demo mode, see H5) or an operator configures near-duplicate names. Confidence: confirmed (probe: a critical pact reached `approved` with those two names).

**Fix:** in `validateName`, collapse runs of whitespace into one space. Compare `name.toLowerCase().replace(/[\s_.@-]+/g, '')` in `sameName`, and reject configured key lists whose names collide under that form.

### L2. A reviewer who has signed can no longer reject

**Where:** `src/core/seance.js:161-164` (the `duplicate_reviewer` check runs before the reject branch).

On a critical pact, a first signer who spots a problem before the second signature cannot withdraw. Their reject returns `409 duplicate_reviewer`. Requirement 3.4 only forbids signing twice. Confidence: confirmed by reading.

**Fix:** apply the duplicate check only when `decision === 'approve'`.

### L3. Integers above 2^53 are rounded before hashing

**Where:** `src/server.js:131` (`JSON.parse`), `src/core/canonical.js:10`.

`{"amount": 9007199254740993}` parses to `9007199254740992`. The pact, the UI and the hash all use the rounded value. An executor in another language that parses the original request body would act on a different number than the reviewer approved. JSON with duplicate keys has the same parser-differential shape: JS keeps the last value, some parsers keep the first. Confidence: confirmed for rounding (probe). Duplicate keys: likely.

**Fix:** in `validateAction`, walk `args` and reject integral numbers that fail `Number.isSafeInteger`, with an error telling the agent to send large numbers as strings. Document that executors must use the args returned by redeem, not their own parse of the request.

### L4. `POST /decision` with body `null` returns 500

**Where:** `src/server.js:257` (`body.reviewer` on `null`).

`readJson` returns whatever `JSON.parse` returns. A body of `null` makes `body.reviewer` throw a TypeError, which surfaces as a generic `internal` 500 and an error log line. A body that is a string or number gives `undefined` fields instead. Confidence: confirmed by reading.

**Fix:** in `readJson`, reject non-object top-level values with `400 invalid_input` (`field: 'body'`).

### L5. Oversized bodies never receive their 413

**Where:** `src/server.js:120-127`.

`req.destroy()` destroys the shared socket right after `reject`. The `sendError` that follows writes to a dead socket, so the client sees a connection reset instead of `413 too_large`. Confidence: likely.

**Fix:** after the size check, stop collecting (`req.removeAllListeners('data'); req.resume()`), send the 413 with `Connection: close`, and let the server close the connection after the response.

### L6. MCP bridge crashes on `null`, replies to notifications, and echoes any protocol version

**Where:** `src/mcp.js:95-96`, `:100`, `:132-144`.

A line containing `null` throws during destructuring. The `.catch` handler then reads `msg.id` on `null`, which throws again as an unhandled rejection and kills the bridge process (confirmed with a stdin probe). After that the host has no gate and fails closed, but without explanation. A request sent without `id` (a notification such as `{"jsonrpc":"2.0","method":"tools/list"}`) still gets a response with no `id` field (confirmed), and JSON-RPC 2.0 forbids that. `initialize` echoes whatever `protocolVersion` the client sends instead of choosing from the versions the server supports.

**Fix:** skip any message that is not a plain object, or reply `-32600 Invalid Request` when it has an id. Return early without replying when `isRequest` is false for every method. Reply with the client's version only if it is in a `SUPPORTED = ['2025-06-18', '2025-03-26']` list, and otherwise with the latest supported version.

### L7. MCP error hint does not match the spec

**Where:** `src/mcp.js:119`.

The agent-integration spec scenario "Server not running" says the result "suggests checking `SEANCE_URL`". The hint reads "(is the Séance server running at http://…?)" and never names the variable. It also covers only `ECONNREFUSED`, so `ENOTFOUND`, `ETIMEDOUT` and `ECONNRESET` get no hint. Confidence: confirmed by reading.

**Fix:** hint on any `err.cause?.code` from that set and include "check SEANCE_URL".

### L8. SSE stream has no connection cap or backpressure

**Where:** `src/server.js:216-226`, `:53-55`, `:307-309`.

`/api/stream` takes no authentication (by design), but nothing limits the number of open streams, and `res.write()` return values are ignored. Any network client can open thousands of streams, holding file descriptors, and a client that never reads makes its buffered pings grow in memory on every broadcast and keep-alive. The ping timestamps also tell an unauthenticated observer exactly when pacts are requested and decided. Confidence: likely.

**Fix:** cap total streams (and streams per IP), destroy a stream when `write()` returns false, and consider a short-lived signed stream token obtained with a key.

### L9. Policy loader accepts typos, and agents can read every pact

**Where:** `src/core/policy.js:36-52`, `src/server.js:238-254`.

`compilePolicy` ignores unknown `match` keys. A rule written `{"tool":"^update","env":"^prod","risk":"low"}` silently becomes "every `update*` tool everywhere is low". Rule ids may repeat, and a non-array `rules` fails with a TypeError instead of a message that names the rule, which Requirement 2.6 asks for. Separately, any agent key can list and read all pacts, including other agents' `args` and reviewers' notes. Args may contain secrets, which is the reason the ledger omits them. Confidence: confirmed by reading.

**Fix:** reject unknown keys in `rule` and `match`, reject duplicate ids, and check `Array.isArray(raw.rules)`. For agent callers, filter list and get results to `requestedBy === agent`.

### Spec drift (minor)

`ledger()` and `verifyLedger()` do not run `sweepExpired()`, so `pact.expired` events can appear late in `/api/ledger`. Requirement 5.3 says expiry is checked "before every read or write". `design.md` says every public method sweeps first, but `requestPact` does not. `src/client.js` builds URLs with `new URL('/api/…', baseUrl)`, which drops any path prefix in `SEANCE_URL` (for example `https://host/seance`). It also sets no fetch timeout, so `waitForDecision` can hang past its deadline on a stalled connection.

## Checked, no issue found

Expiry races: every transition runs synchronously after its own sweep, so nothing can interleave between the expiry check and the mutation. Replay returns `already_redeemed`. A wrong agent is refused before the hash comparison, so it cannot break someone else's pact. Static files come from an allowlist, and the pact-id regex leaves no path-traversal route. Keys are compared via digests with `timingSafeEqual`. Cross-site POSTs are not possible because auth requires custom headers, which force a CORS preflight that the server never approves. Key order in args does not change the hash. Raw args never reach the ledger. Only changed paths do, but key names are themselves agent data.

</details>

<details>
<summary>File map</summary>

- `src/server.js`: key parsing and demo mode (C1, H5, M3), body handling (L4, L5), rate limit (M5), SSE (L8), startup ledger check (M2).
- `src/core/seance.js`: name comparison (L1, L2), capacity (M4), redeem/breach order (M1), commit without rollback (M6).
- `src/core/canonical.js`: `diffPaths` prototype lookup (M1), number canonicalisation (L3).
- `src/core/validate.js`: `target` character set (M7), environment free-form (H4).
- `src/core/policy.js`: fail-open default and loader strictness (H1, L9).
- `config/policy.json`: regex gaps (H2, H3, H4), default risk (H1).
- `src/core/ledger.js`: no tail anchor (M2).
- `src/core/store.js`: save failure path (M6).
- `src/mcp.js`: crash, notifications, version, hint (L6, L7), demo key default (H5).
- `src/client.js`: base path and timeout (spec drift).
- Probe used for confirmation: `.scratch/review-probe.mjs` (in-memory store only).

</details>
