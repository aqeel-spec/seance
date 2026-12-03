# Live agent runs

The **Live agent run** tab starts a small multi-agent workflow that uses Séance the way a real agent platform would: through the HTTP API, with a separate key per agent. Every refusal in the timeline comes from the gate itself.

## What happens in a run

| # | Agent | Step | Expected result |
| --- | --- | --- | --- |
| 1 | planner | Plans the goal | A short plan |
| 2 | release-agent | Proposes one exact action | Validated against a strict demo schema |
| 3 | qa-agent | Reviews the risk | Verdict, risks and checks |
| 4 | release-agent | Requests a pact | `pending`, high risk, 1 signature |
| 5 | human | Approves in the review queue | `approved` |
| 6 | audit-agent | Tries to redeem the release agent's pact | **Refused: `wrong_agent`** |
| 7 | release-agent | Drift test: redeems with replicas ×10 | **Refused: `pact_broken`**, changed path shown |
| 8 | release-agent | Requests a new pact for the original action | `pending` |
| 9 | human | Approves again | `approved` |
| 10 | protected adapter | Redeems and writes a local release plan | One artifact with a SHA-256 checksum |
| 11 | release-agent | Replays the same pact | **Refused: `already_redeemed`** |
| 12 | audit-agent | Verifies the ledger | Chain intact |

Steps 7 to 9 are skipped when "Include drift test" is unchecked. The drift is injected by the orchestrator to simulate a compromised or buggy executor, and the UI says so.

If the reviewer blocks the action, the run stops with outcome `stopped_rejected` and no artifact is written.

## Engines and reasoning

Two independent choices in the UI:

**Orchestration engine**

- `Built-in orchestrator` (default). Plans with the selected reasoning provider. Needs no other service.
- `Agent Force CEO`. The Agent Force CEO agent decomposes the goal through `POST /api/v1/projects/{id}/goal`, and its task list becomes the plan. Every later step still runs through Séance. Available once `AGENT_FORCE_ACCESS_TOKEN` and `AGENT_FORCE_PROJECT_ID` are set. Switch the default with `ORCHESTRATOR_ENGINE=agent-force`.

**Agent reasoning**

- `Scripted agents (no LLM)`. Fixed answers, no network. The gate, keys, policy, ledger and artifact are all real. Use this for rehearsals and when a provider is down.
- `Live LLM`. Real Chat Completions calls per role. Enabled by `LLM_PROVIDER`:
  - `bedrock_mantle`: uses `BEDROCK_BASE_URL` and `BEDROCK_API_KEY`, posting to `{BEDROCK_BASE_URL}/v1/chat/completions`. Default models: planner `mistral.mistral-large-3-675b-instruct`, release `qwen.qwen3-coder-480b-a35b-instruct`, QA `deepseek.v3.1`.
  - `openai-compatible`: uses `LLM_BASE_URL` and `LLM_API_KEY`, posting to `{LLM_BASE_URL}/chat/completions`. Set `LLM_MODEL_DEFAULT` or the per-role models.
  - Override any role with `LLM_MODEL_PLANNER`, `LLM_MODEL_RELEASE`, `LLM_MODEL_QA`.

A live provider never falls back to scripted output. If the model call fails, the run fails and the step shows the provider's error (never the key).

## Safety boundaries

- Model output is untrusted. Only `deploy_demo_release` in the `demo` environment, a lowercase target, 1–5 replicas, a known strategy and a canary of 1–25% can become a pact. Extra fields are dropped. An invalid proposal is retried once, then the run fails.
- The protected adapter is the only code that produces a side effect. It redeems first, then writes `DEMO_ARTIFACT_DIR/<pactId>.json` with `wx` (never overwrite). No service is deployed.
- In secure mode the orchestrator uses the keys of `ORCHESTRATOR_RELEASE_AGENT` and `ORCHESTRATOR_AUDIT_AGENT` from `SEANCE_AGENT_KEYS`. A reviewer key is required to start or cancel a run.
- One run at a time. Runs are kept in memory (last 20). Pacts, decisions and the ledger persist as usual.
- `DEMO_ADAPTER_ENABLED=false` disables runs entirely.

## API

| Method | Path | Role | Notes |
| --- | --- | --- | --- |
| GET | `/api/orchestrator` | any key | Engines, providers, models and why an option is unavailable |
| GET | `/api/runs` | any key | Newest first |
| POST | `/api/runs` | reviewer | `{goal, engine?, provider?, includeDriftTest?}` → 202 `{run}` |
| GET | `/api/runs/:id` | any key | |
| POST | `/api/runs/:id/cancel` | reviewer | Stops at the next step |

Errors: `run_active` (409), `engine_unavailable` (400), `provider_unavailable` (400), `orchestrator_unavailable` (503), `invalid_input` (400).
