# Deploying Séance

Séance is one Node.js process (`src/server.js`) with no npm dependencies. It needs Node.js 20 or newer, a writable location for its data file, and HTTPS in front of it. It is started with `npm start`.

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `6660` | HTTP port |
| `HOST` | `127.0.0.1` in demo mode, `0.0.0.0` with configured keys | Bind address |
| `SEANCE_AGENT_KEYS` | unset | `name:key,name:key`. Each key fixes the agent's identity. |
| `SEANCE_REVIEWER_KEYS` | unset | `name:key,name:key`. Each key fixes the reviewer's identity. |
| `SEANCE_DATA_FILE` | `data/seance.json` | Pacts and ledger |
| `SEANCE_POLICY_FILE` | `config/policy.json` | Risk rules, see [POLICY.md](POLICY.md) |
| `SEANCE_MAX_PACTS` | `1000` | Maximum number of open (`pending` or `approved`) pacts. Requests beyond it get `507 capacity`. Closed pacts do not count. |
| `SEANCE_WRITE_LIMIT` | `60` | Maximum POST requests per minute per client address |
| `SEANCE_READ_LIMIT` | `300` | Maximum authenticated API GET requests per minute per client address |
| `SEANCE_TRUST_PROXY` | `false` | Set `true` behind a reverse proxy (Render, Fly.io) to rate-limit by `X-Forwarded-For` |
| `SEANCE_MAX_STREAMS` | `100` | Maximum total concurrent `/api/stream` SSE connections |
| `SEANCE_MAX_STREAMS_PER_IP` | `10` | Maximum concurrent `/api/stream` SSE connections per client address |
| `SEANCE_LEDGER_ANCHOR_FILE` | `<dataFile>.anchor` | Append-only head-hash anchor file used to detect tail truncation |
| `SEANCE_LEDGER_HMAC_KEY` | unset | Optional HMAC secret used to sign anchor entries |

## Configured keys

Production must run with named keys. Set **both** variables:

```sh
SEANCE_AGENT_KEYS="kiro-agent:3b6f...,release-bot:9c1e..."
SEANCE_REVIEWER_KEYS="alice:7d2a...,bob:e45f..."
```

- Each entry is `name:key`. Entries are separated by commas. The name is everything before the first `:`, the key is everything after it (trimmed).
- Names must be 1 to 64 characters from letters, digits, space, `_ . @ -`. Keys cannot contain commas.
- Every key must be at least 16 characters.
- Every key must be unique across all agents and reviewers. One key cannot belong to two names, or to both an agent and a reviewer.
- With configured keys, the server takes the caller's name from the key. The `x-seance-agent` header and the `reviewer` body field are ignored, so a caller cannot claim another name.

The server refuses to start (fail closed) when:

- only one of `SEANCE_AGENT_KEYS` and `SEANCE_REVIEWER_KEYS` is set: `Set both SEANCE_AGENT_KEYS and SEANCE_REVIEWER_KEYS, or neither (demo mode).`
- an entry is malformed: `SEANCE_AGENT_KEYS entries must look like name:key`, or a name validation error.
- a key is shorter than 16 characters: `Every configured key must be at least 16 characters.`
- a key appears twice: `Keys must be unique; one key cannot belong to two identities or to both an agent and a reviewer.`

Generate long random keys, for example:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Guidelines:

- Give every reviewer and every agent its own key. Two people sharing one reviewer key count as one reviewer, so critical pacts would still need a second key.
- Do not reuse a name in both lists. The self-approval check compares names, and a reviewer named the same as an agent cannot sign that agent's pacts.
- Names are compared after normalisation: case is ignored and runs of spaces, `_`, `.` and `-` count as one separator. `alice-smith` and `Alice_Smith` are the same reviewer, so two entries with such names count once, and `kiro_agent` as a reviewer cannot sign pacts from `kiro-agent`.
- Store keys in the platform's secret store, not in the repository.
- Rotating a key means changing the variable and restarting. Pacts and the ledger keep the names, so rotation does not affect history.

## Demo mode warning

Demo mode means no keys are configured: neither `SEANCE_AGENT_KEYS` nor `SEANCE_REVIEWER_KEYS` is set. There is no separate switch. Setting only one of the two variables does not fall back to demo mode; the server refuses to start.

In demo mode:

- The keys are the published `demo-agent-key` and `demo-reviewer-key`.
- Anyone can choose any agent name (`x-seance-agent`) or reviewer name (`reviewer` field), so self-approval and duplicate-reviewer checks can be bypassed by typing a different name.
- `GET /api/config`, which needs no auth, returns the demo keys in `demoKeys`.
- `POST /api/demo/summon` is enabled. With configured keys it returns `404 not_found`.
- The server binds to `127.0.0.1` unless `HOST` is set, so it is reachable only from the same machine.

Configured keys are never published: `demoKeys` appears only in demo mode.

### Public demo instance

To run a demo that other people can reach, set `HOST=0.0.0.0` explicitly and leave both key variables unset. Such an instance is unsafe for real actions. The reviewer key is published in `/api/config`, so anyone can approve any pact. Use it only with actions that are never executed.

### Seeing the mode

Demo mode is always visible in three places: `demoMode: true` in `GET /api/config`, a banner in the UI, and this startup log line:

```
[seance] mode: DEMO (shared published keys; do not use for real actions)
```

With configured keys, the line reads `[seance] mode: configured keys`. The line before it shows the bind address, for example `[seance] listening on http://localhost:6660 (bound to 0.0.0.0)`. Check both after every deploy, along with:

```sh
curl https://your-gate.example.com/api/config
# expect "demoMode": false, "identityBoundKeys": true, and no "demoKeys"
```

## HTTPS

The server speaks plain HTTP. Keys travel in request headers, so it must sit behind TLS. Render and Fly.io both terminate HTTPS for you.

The write and read rate limiters key on the TCP peer address by default. Behind a reverse proxy such as Render or Fly.io, set `SEANCE_TRUST_PROXY=true` so `X-Forwarded-For` separates clients instead of sharing one proxy IP; raise `SEANCE_WRITE_LIMIT` or `SEANCE_READ_LIMIT` if legitimate bursts hit `429 rate_limited`.

## Data file

All state, pacts and the hash-chained ledger, lives in one JSON file (`SEANCE_DATA_FILE`).

- The server reads it once at startup and keeps the state in memory.
- It does not exist until the first change; the directory is created if needed.
- Every change rewrites the whole file: the server writes `<file>.tmp` next to it and renames it over the original. The directory must be writable and on the same filesystem.
- If the file exists but cannot be parsed, or lacks the `pacts` or `ledger` arrays, the server refuses to start. It never replaces a corrupt ledger with an empty one.
- At startup the server verifies the ledger hash chain. If it is intact, the log shows `[seance] ledger: intact, N events`. If it is broken, the server logs `[seance] ledger BROKEN at #N: <reason>. Refusing to start.` and exits with code 1. Restore a good backup (see below) or investigate before starting again.
- Editing the file while the server runs has no effect, and the next change overwrites the edit.
- Nothing is pruned, so the file grows with every pact. `SEANCE_MAX_PACTS` limits only open pacts; when that many are `pending` or `approved`, new requests fail with `507 capacity` until some are decided, redeemed or expire. To start over, stop the server, archive both the data file and its `.anchor` file, and start again with neither present. This starts a new ledger.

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
3. Start the server and check the `ledger: intact` line in the log. If the backup's ledger is broken, the server will not start.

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
- Both `SEANCE_AGENT_KEYS` and `SEANCE_REVIEWER_KEYS` set, one unique key of at least 16 characters per person or agent.
- Startup log shows `mode: configured keys`; `/api/config` shows `demoMode: false` and no `demoKeys`.
- `SEANCE_DATA_FILE` on a persistent disk.
- One instance only.
- HTTPS in front.
- Regular backups of the data file, each checked with `npm run verify-ledger`, plus a stored `headHash` and `length`.
- MCP clients and SDK users configured with their own agent key and the HTTPS `SEANCE_URL`.

## Container image

The repository root has a `Dockerfile` (Node 22 Alpine, no dependencies, runs as the `node` user). It was built and checked locally: health, approve, redeem, replay refusal, receipt and ledger all worked against the running container. No hosting platform has been tried.

```
docker build -t seance .
docker run -p 6660:6660 seance                  # public demo: demo keys, anyone can approve
docker run -p 6660:6660 -v seance-data:/data \
  -e SEANCE_AGENT_KEYS=... -e SEANCE_REVIEWER_KEYS=... seance   # real keys; see above
```

The image sets `HOST=0.0.0.0`, so demo mode is reachable from outside. That is right for a public demo and wrong for real actions, because the demo reviewer key is published. State at `/data` is lost unless a volume is mounted.

## Downloads for your users

The server serves `/seance-mcp.mjs` and `/seance-client.mjs` so people can use it without cloning the repository ([MCP.md](MCP.md)). Set `SEANCE_PUBLIC_URL=https://your.public.address` in the server environment so the default address inside those files is exactly right. Without it the address is taken from the request's `Host` header, assuming https for anything that is not a local address.

## Public server checklist (found by testing the live site on 3 December 2026)

Run these on any public instance, such as one behind nginx.

1. **Tell the app it is behind a proxy.** Without `SEANCE_TRUST_PROXY=true`, every visitor looks like `127.0.0.1`, so all visitors share one set of rate limits and one cap on live-update streams. With it set, the app uses the **last** `X-Forwarded-For` entry, which is the address nginx added. Earlier entries are supplied by the visitor and are ignored. Only set it when nginx is the only way in, and keep `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;` in the nginx config.
2. **The "Custom LLM" option is guarded.** Visitors can enter their own endpoint, so the server only calls public https addresses. It refuses private, loopback, link-local and cloud-metadata addresses (checked again when connecting, so a hostname that resolves to one is refused), never follows redirects, and caps the response size. Set `ORCHESTRATOR_ALLOW_PRIVATE_CUSTOM=true` only for local testing against a server on your own machine.
3. **Live-model runs spend your key.** The "Live LLM" option uses the server's model key, so it is capped at `ORCHESTRATOR_LIVE_RUNS_PER_HOUR` runs per hour (default 6). Past that, the API returns `429 live_quota`. Scripted runs and runs with the visitor's own key are not capped.
4. **Demo mode publishes its keys.** Anyone who opens the site can approve actions. Do not point real agents at it.
5. **Do not commit private documents.** The repository is public. `git ls-files` shows what is tracked.

```
# on the server, after pulling the new code
echo 'SEANCE_TRUST_PROXY=true' >> .env.demo
echo 'ORCHESTRATOR_LIVE_RUNS_PER_HOUR=6' >> .env.demo
# then restart the app (systemd, pm2 or your process manager)
```
