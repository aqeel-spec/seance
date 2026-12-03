# Deploying Séance

Séance is one Node.js process (`src/server.js`) with no npm dependencies. It needs Node.js 20 or newer, a writable location for its data file, and HTTPS in front of it. It is started with `npm start`.

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `6660` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `SEANCE_AGENT_KEYS` | unset | `name:key,name:key`. Each key fixes the agent's identity. |
| `SEANCE_REVIEWER_KEYS` | unset | `name:key,name:key`. Each key fixes the reviewer's identity. |
| `SEANCE_DEMO` | unset | `1` forces demo mode even with configured keys. Never set this in production. |
| `SEANCE_DATA_FILE` | `data/seance.json` | Pacts and ledger |
| `SEANCE_POLICY_FILE` | `config/policy.json` | Risk rules, see [POLICY.md](POLICY.md) |
| `SEANCE_MAX_PACTS` | `1000` | Maximum number of stored pacts. Requests beyond it get `507 capacity`. |
| `SEANCE_WRITE_LIMIT` | `60` | Maximum POST requests per minute per client address |

## Configured keys

Production must run with named keys. Set **both** variables:

```sh
SEANCE_AGENT_KEYS="kiro-agent:3b6f...,release-bot:9c1e..."
SEANCE_REVIEWER_KEYS="alice:7d2a...,bob:e45f..."
```

- Each entry is `name:key`. Entries are separated by commas. The name is everything before the first `:`, the key is everything after it (trimmed).
- Names must be 1 to 64 characters from letters, digits, space, `_ . @ -`. Keys cannot contain commas.
- A malformed entry stops the server at startup (`SEANCE_AGENT_KEYS entries must look like name:key`, or a name validation error).
- With configured keys, the server takes the caller's name from the key. The `x-seance-agent` header and the `reviewer` body field are ignored, so a caller cannot claim another name.

Generate long random keys, for example:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Guidelines:

- Give every reviewer and every agent its own key. Two people sharing one reviewer key count as one reviewer, so critical pacts would still need a second key.
- Do not reuse a name in both lists. The self-approval check compares names, and a reviewer named the same as an agent cannot sign that agent's pacts.
- Store keys in the platform's secret store, not in the repository.
- Rotating a key means changing the variable and restarting. Pacts and the ledger keep the names, so rotation does not affect history.

## Demo mode warning

If `SEANCE_AGENT_KEYS` or `SEANCE_REVIEWER_KEYS` is unset, Séance runs in demo mode. Setting only one of them is not enough: the server ignores it and falls back to demo mode for both roles.

In demo mode:

- The keys are the published `demo-agent-key` and `demo-reviewer-key`.
- Anyone can choose any agent name (`x-seance-agent`) or reviewer name (`reviewer` field), so self-approval and duplicate-reviewer checks can be bypassed by typing a different name.
- `GET /api/config`, which needs no auth, returns the keys in `demoKeys`.
- `POST /api/demo/summon` is enabled.

With `SEANCE_DEMO=1` and configured keys, demo mode is also on and `/api/config` publishes the **first configured agent key and the first configured reviewer key**. Do not set it on a deployed gate.

Demo mode is always visible in three places: `demoMode: true` in `GET /api/config`, a banner in the UI, and this startup log line:

```
[seance] mode: DEMO (shared published keys; do not use for real actions)
```

With configured keys, the line reads `[seance] mode: configured keys`. Check it after every deploy, along with:

```sh
curl https://your-gate.example.com/api/config
# expect "demoMode": false, "identityBoundKeys": true, and no "demoKeys"
```

## HTTPS

The server speaks plain HTTP. Keys travel in request headers, so it must sit behind TLS. Render and Fly.io both terminate HTTPS for you.

The write rate limiter keys on the TCP peer address and does not read `X-Forwarded-For`. Behind a platform proxy, many clients can share one address and one limit. Raise `SEANCE_WRITE_LIMIT` if legitimate agents hit `429 rate_limited`.

## Data file

All state, pacts and the hash-chained ledger, lives in one JSON file (`SEANCE_DATA_FILE`).

- The server reads it once at startup and keeps the state in memory.
- It does not exist until the first change; the directory is created if needed.
- Every change rewrites the whole file: the server writes `<file>.tmp` next to it and renames it over the original. The directory must be writable and on the same filesystem.
- If the file exists but cannot be parsed, or lacks the `pacts` or `ledger` arrays, the server refuses to start. It never replaces a corrupt ledger with an empty one.
- At startup the server verifies the ledger and logs `ledger: intact, N events` or `ledger: BROKEN at #N: <reason>`. A broken ledger is reported but does not stop the server.
- Editing the file while the server runs has no effect, and the next change overwrites the edit.
- Nothing is pruned. When `SEANCE_MAX_PACTS` is reached, new requests fail with `507 capacity`. To start over, stop the server, archive the file, and start again with no file. This starts a new ledger.

On a hosting platform, put the file on a persistent disk. Without one, every deploy or restart loses all pacts and the ledger.

### Backup

1. Copy the data file. Because writes go through an atomic rename, a copy is the complete old or the complete new version, never a half-written file.
2. Verify the copy offline:

   ```sh
   SEANCE_DATA_FILE=./backup/seance.json npm run verify-ledger
   ```

   In Windows `cmd`: `set SEANCE_DATA_FILE=.\backup\seance.json && npm run verify-ledger`.

   It prints `Ledger intact: N events, head <hash>` or exits with code 1 if the chain is broken.
3. Record the head hash from `GET /api/ledger/verify` (`headHash`) somewhere outside the gate, along with `length`. The hash chain detects edited or reordered events, but removing events from the end leaves a shorter chain that still verifies. A stored head hash and length let you detect that.

### Restore

1. Stop the server.
2. Replace the data file with the backup.
3. Start the server and check the `ledger:` line in the log.

## Single process

Run exactly one Séance process per data file.

- The in-memory state, the rate limiter and the live update stream (`/api/stream`) are per process.
- Two processes on one file would each overwrite the other's writes and lose pacts and ledger events.
- There is no clustering or database backend. Do not scale out horizontally.

The MCP bridge (`src/mcp.js`) and the SDK (`src/client.js`) do not touch the file; they call the HTTP API, so any number of them can talk to the one server.

## Deploying to Render

Use a Web Service with a persistent disk. On Render, disks need a paid instance type, and a service with a disk runs as a single instance, which matches Séance's single-process model. Deploys stop the old instance before the new one starts, so expect a short gap.

Settings:

| Setting | Value |
| --- | --- |
| Runtime | Node |
| Build command | `npm install` (there are no dependencies; this only fills the required field) |
| Start command | `npm start` |
| Health check path | `/api/health` |
| Disk mount path | `/var/data` (1 GB is plenty) |

Environment:

| Variable | Value |
| --- | --- |
| `NODE_VERSION` | `20` or newer |
| `SEANCE_DATA_FILE` | `/var/data/seance.json` |
| `SEANCE_AGENT_KEYS` | your agent keys (secret) |
| `SEANCE_REVIEWER_KEYS` | your reviewer keys (secret) |

Render sets `PORT` itself; the server reads it. Only files under the disk mount path survive deploys, which is why `SEANCE_DATA_FILE` must point there.

If you use a Blueprint, the equivalent `render.yaml` is:

```yaml
services:
  - type: web
    name: seance
    runtime: node
    plan: starter
    buildCommand: npm install
    startCommand: npm start
    healthCheckPath: /api/health
    envVars:
      - key: NODE_VERSION
        value: "20"
      - key: SEANCE_DATA_FILE
        value: /var/data/seance.json
      - key: SEANCE_AGENT_KEYS
        sync: false
      - key: SEANCE_REVIEWER_KEYS
        sync: false
    disk:
      name: seance-data
      mountPath: /var/data
      sizeGB: 1
```

`sync: false` makes Render ask for the key values in the dashboard instead of reading them from the file.

## Deploying to Fly.io

Use one Machine with one volume.

Dockerfile (Node 20, copying only what the server needs):

```dockerfile
FROM node:20-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY config ./config
COPY scripts ./scripts
ENV PORT=8080 SEANCE_DATA_FILE=/data/seance.json
EXPOSE 8080
CMD ["npm", "start"]
```

`fly.toml`:

```toml
app = "seance-gate"
primary_region = "ams"

[env]
  PORT = "8080"
  SEANCE_DATA_FILE = "/data/seance.json"

[[mounts]]
  source = "seance_data"
  destination = "/data"

[http_service]
  internal_port = 8080
  force_https = true
  auto_start_machines = true
  auto_stop_machines = "stop"
  min_machines_running = 1

  [[http_service.checks]]
    method = "GET"
    path = "/api/health"
    interval = "30s"
    timeout = "5s"
    grace_period = "10s"
```

Commands:

```sh
fly launch --no-deploy                 # creates the app; keep the fly.toml above
fly volumes create seance_data --size 1 --region ams
fly secrets set SEANCE_AGENT_KEYS="kiro-agent:..." SEANCE_REVIEWER_KEYS="alice:...,bob:..."
fly deploy --ha=false                  # one Machine, not two
fly scale count 1                      # make sure only one Machine runs
fly logs                               # check "[seance] mode: configured keys"
```

A Fly volume belongs to one Machine in one region, so the single-process rule holds as long as you keep one Machine. Copy the data file out for backups with:

```sh
fly ssh sftp get /data/seance.json ./seance-backup.json
```

## Production checklist

- Node.js 20 or newer.
- Both `SEANCE_AGENT_KEYS` and `SEANCE_REVIEWER_KEYS` set, one key per person or agent; `SEANCE_DEMO` unset.
- Startup log shows `mode: configured keys`; `/api/config` shows `demoMode: false` and no `demoKeys`.
- `SEANCE_DATA_FILE` on a persistent disk.
- One instance only.
- HTTPS in front.
- Regular backups of the data file, each checked with `npm run verify-ledger`, plus a stored `headHash` and `length`.
- MCP clients and SDK users configured with their own agent key and the HTTPS `SEANCE_URL`.
