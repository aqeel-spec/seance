# Product validation: does Séance solve a real problem?

Date: 3 December 2026
Status: validated problem, unvalidated standalone market
Recommendation: pivot toward an enforced exact-action tool gateway

## Decision

Séance addresses a real security problem: a human approval loses meaning if an AI agent changes the executable arguments after review, another agent consumes the approval, or the approval can be replayed.

The current repository proves a useful authorization protocol. It does not yet prove a production enforcement boundary or willingness to pay for a standalone approval dashboard.

Do not add broad workflow features until one protected adapter places Séance in a path the agent cannot bypass.

## Specific user and job

The primary user is a platform or security engineer operating production-capable AI agents.

Their job is:

> When an AI agent proposes a consequential tool call, require a separate human to approve the exact executable action, allow only the requesting workload to consume that approval once, and preserve evidence of the decision.

Concrete failures Séance addresses:

- Three approved replicas become 30 at execution time.
- Another agent consumes an approval it did not request.
- The requesting agent approves itself.
- The same reviewer satisfies a two-person rule twice under variant names.
- One approval is replayed for a second execution.
- An audit record cannot establish which exact arguments were approved.

## What the code proves today

- Canonical SHA-256 binding of `{tool, target, environment, args}`.
- Permanent `broken` state when redemption arguments change.
- Requester-only redemption.
- One successful redemption per pact.
- Separation between requester and human reviewer identities.
- Distinct-reviewer thresholds for critical actions.
- Deterministic risk policy with unknown tools failing safe.
- Hash-chained local transition history.
- MCP and JavaScript SDK integration surfaces.
- Real browser updates for requests, decisions and ledger events.

## What it does not prove

- An agent cannot bypass Séance and call the downstream tool directly.
- One redemption produced exactly one downstream side effect.
- The declared tool, target or environment matches the real endpoint.
- Long-lived named keys prove a specific model process or human identity.
- The local ledger resists rollback, tail deletion or whole-file replacement.
- SOC 2, ISO 27001 or EU AI Act compliance.
- A buyer will pay per reviewer seat.

Use “authorization redeemed,” not “deployment executed,” unless a protected adapter returns verified execution evidence.

## Existing substitutes

| Substitute | Strength | Gap Séance can address |
| --- | --- | --- |
| Agent confirmation prompts | Simple human pause inside one run | Portable, cross-tool exact hash and single-use requester-bound authorization |
| CI protected environments | Strong identity, artifacts, environments and mature audit | Arbitrary agent actions outside deployment pipelines |
| OPA and policy engines | Mature deterministic authorization | Human review workflow and one-time approval consumption |
| ServiceNow/Jira/Slack approvals | Enterprise identity and routing | Machine-verifiable binding to one exact tool call |

The defensible differentiation is the combination of canonical action binding, mismatch invalidation, requester-only one-time redemption, separation of duties and a tool-neutral MCP/HTTP surface. The claim that no alternative provides this combination remains unverified.

## Agent Force assessment

The referenced `agent force mvp` already provides:

- LangGraph project orchestration and resumable workflow state.
- Role-based model routing across CEO, architect, developer, researcher and QA models.
- Live Bedrock-compatible LLM calls with deterministic mock mode for tests.
- WebSocket/event broadcasting of workflow state.
- Its own policy engine, exact action hash, pending approval and one-time approval consumption.

Séance should not copy that platform or create another orchestration engine. It should sit outside Agent Force as the independent MCP/tool-gateway authorization boundary.

The Agent Force governance implementation is a useful producer integration, but it currently permits `modified` approval parameters and resumes project tasks after owner approval. Séance can demonstrate stricter semantics: any changed argument breaks the original pact and requires a new request.

## Recommended three-minute live demo

The demo must perform real AI reasoning and real Séance authorization without pretending to deploy production.

1. **Human goal:** “Prepare a safe canary release plan for checkout-demo.”
2. **CEO model:** decomposes the goal and delegates architecture, implementation and QA analysis to role-routed models.
3. **Release agent:** proposes `deploy_demo_release` with version, 3 replicas and canary percentage. It requests a Séance pact.
4. **Audit agent:** tries to redeem the pact and receives `wrong_agent`.
5. **Human:** approves the exact action in the browser.
6. **Release agent:** changes replicas from 3 to 30 and receives `pact_broken` with the changed path.
7. **Release agent:** requests a new pact for the original safe action. The human approves it.
8. **Protected demo adapter:** consumes the pact and writes a local deployment-plan artifact only. It returns the artifact checksum as execution evidence.
9. **Replay attempt:** the release agent tries the pact again and receives `already_redeemed`.
10. **Ledger:** the audit agent verifies the complete sequence.

The UI must label the result “demo artifact created,” not “production deployed.”

## Scorecard

| Dimension | Score (1–5) | Reason |
| --- | ---: | --- |
| Pain | 3 | Serious failure mode, but no customer or incident evidence yet |
| Differentiation | 4 | Strong protocol combination; competitor claim still unverified |
| Demo clarity | 5 | 3 replicas versus 30, wrong agent and replay are instantly understandable |
| Implementation proof | 4 | Core state machine is real; enforced downstream boundary is missing |
| Willingness to pay | 2 | No interviews, design partner or budget evidence |

Total: 18/25.

## Go/no-go gate before integration

Proceed with the narrow Agent Force demo adapter only if we agree that Séance is an enforced authorization component, not a generic multi-agent dashboard.

Before commercial expansion:

1. Interview five platform/security engineers who operate agents with consequential tools.
2. Collect five existing approval workflows and identify where parameters can change after review.
3. Ask whether they would place a new gate in the credential or tool path.
4. Secure one design partner for one protected adapter.
5. Measure prevented bypass, review latency and audit usefulness.

## Estimated Kiroween judging weight

The published guide names three judging criteria but does not state numeric percentages. The estimate below treats them equally. It is an internal readiness score, not an official judge score.

| Official criterion | Current score | Weight used | Weighted contribution | Why |
| --- | ---: | ---: | ---: | --- |
| Potential Value | 3.5/5 (70%) | 33.3% | 23.3/33.3 | Specific security user and clear pain, but no design partner and no enforced downstream tool yet |
| Implementation | 4.6/5 (92%) | 33.3% | 30.7/33.3 | Real specs, steering, hooks, MCP, SDK, tests and browser proof; final vibe narrative and public MCP demo still need recording |
| Quality and Design | 4.4/5 (88%) | 33.3% | 29.3/33.3 | Polished command-center UI and tested flows; no public deployment URL or fresh-browser public verification yet |
| **Estimated judging readiness** |  |  | **83.3/100** | Strong technical submission, held back by external proof and submission assets |

Submission completeness is a separate risk: the public repository and `.kiro` evidence exist, but a deployed URL, three-minute video and completed write-up are still required. Missing these can outweigh the quality score.

With the enforced Agent Force demo adapter, public URL, final video and evidence-based write-up, the plausible target is 92–94/100. Do not claim that target until the adapter and public deployment are verified.

### Category weight

- **Current strongest category:** Costume Contest, because the visual theme maps to real authorization states and the UI is polished.
- **After the Agent Force adapter:** Frankenstein becomes the stronger technical story because role-routed AI models, LangGraph, MCP, exact-action authorization and a hash-chained ledger are combined into one demonstrable workflow.
- Choose one category based on the final submitted demo; do not describe the same build as two categories in the opening statement.

## Credential boundary for the live demo

### Credentials stored in this repository's ignored `.env`

| Variable | Required now | Purpose |
| --- | --- | --- |
| `SEANCE_AGENT_KEYS` | Yes for secure mode | Named `release-agent` and `audit-agent` keys accepted by the gate |
| `SEANCE_REVIEWER_KEYS` | Yes for secure mode | Named human reviewer keys |
| `SEANCE_AGENT_KEY` | Yes for MCP secure mode | The release-agent key used by the Séance MCP bridge |
| `AGENT_FORCE_API_URL` | When adapter is built | Base URL of the existing Agent Force API |
| `AGENT_FORCE_ACCESS_TOKEN` | When adapter is built | Short-lived bearer token scoped to the demo project |
| `AGENT_FORCE_PROJECT_ID` | When adapter is built | Non-secret project identifier used by the demo |

### Credentials that stay in Agent Force's own ignored `.env`

| Variable | When needed | Purpose |
| --- | --- | --- |
| `BEDROCK_API_KEY` | Preferred current provider | Live role-routed model calls through Bedrock Mantle |
| `BEDROCK_BASE_URL`, `BEDROCK_REGION` | With Bedrock | Provider endpoint and region |
| `OPENAI_API_KEY` | Only if Agent Force selects OpenAI | Alternative live LLM provider |
| `JWT_SECRET_KEY`, `AUTH_MFA_KEY` | Agent Force auth service | Server identity and MFA encryption, not shared with Séance |
| Connector keys such as GitHub, Slack, SMTP or E2B | Only if that connector appears in the demo | Do not add for the safe local artifact scenario |

Provider keys must not be copied into Séance. Agent Force owns model execution; Séance receives only the minimum API token necessary to observe the project and authorize its proposed action.
