# Risk policy

The policy decides how many human signatures an action needs. It is a JSON file, `config/policy.json` by default (override with `SEANCE_POLICY_FILE`). The code is `src/core/policy.js`.

The server reads and compiles the policy once at startup. If the file is missing, is not valid JSON or fails validation, the server does not start (fail closed). Edits take effect only after a restart.

## How classification works

When an agent requests a pact, the server runs `classify(policy, {tool, target, environment})`:

1. Every rule is tested against the action. A rule matches when all of the patterns it defines match.
2. If no rule matches, the pact gets `defaultRisk`, `riskReasons` is `["No rule matched; default risk applied"]` and `ruleIds` is empty.
3. If several rules match, the highest risk wins. A mistake in rule order therefore cannot lower the risk.
4. `riskReasons` holds the `reason` of every matched rule at the winning risk level. `ruleIds` holds the ids of all matched rules, at any level.
5. `approvalsRequired` for the pact is `approvalsRequired[risk]`. If that is 0, the pact is approved by policy at once.

`args` and `justification` are not used for classification.

The risk and approval count are stored on the pact when it is created. Changing the policy later does not reclassify existing pacts.

Risk levels, lowest to highest, with the names the UI shows for them:

| Risk | UI omen |
| --- | --- |
| `low` | Whisper |
| `medium` | Murmur |
| `high` | Howl |
| `critical` | Banshee |

## File format

```json
{
  "version": 1,
  "defaultRisk": "medium",
  "approvalsRequired": { "low": 0, "medium": 0, "high": 1, "critical": 2 },
  "pendingTtlMinutes": 60,
  "redeemTtlMinutes": 15,
  "rules": [
    {
      "id": "deploy",
      "risk": "high",
      "reason": "Changes what is running for users",
      "match": { "tool": "(deploy|release|rollout|publish|migrate)" }
    }
  ]
}
```

### Top-level fields

| Field | Required | Default | Rules |
| --- | --- | --- | --- |
| `version` | no | `1` | Reported in `/api/config`; not otherwise checked |
| `defaultRisk` | no | `medium` | One of `low`, `medium`, `high`, `critical` |
| `approvalsRequired` | yes | none | An integer from 0 to 5 for each of the four levels. `critical` must be at least `high`. |
| `pendingTtlMinutes` | no | `60` | How long a pact may stay `pending`. Positive number, at most 10080 (7 days). |
| `redeemTtlMinutes` | no | `15` | How long an `approved` pact may wait to be redeemed, counted from approval. Positive number, at most 10080. |
| `rules` | no | `[]` | List of rules, see below |

A pact still open when its TTL passes becomes `expired`.

### Rule fields

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | no | Stable identifier shown in `ruleIds`. Defaults to `rule-N` (1-based position). |
| `risk` | yes | `low`, `medium`, `high` or `critical` |
| `reason` | no | Text shown to reviewers in `riskReasons`. Defaults to the id. |
| `match.tool` | see below | Regex that must match `tool` |
| `match.toolNot` | no | Regex that must **not** match `tool` |
| `match.environment` | see below | Regex that must match `environment` |
| `match.target` | see below | Regex that must match `target` |

Every rule must define at least one of `match.tool`, `match.environment` or `match.target`. `toolNot` alone is not enough.

Patterns are JavaScript regular expressions compiled with the `i` flag, so they are case-insensitive. They are tested with `RegExp.test`, which means they are **not anchored**: `deploy` matches `deploy_service` and `redeploy`. Use `^` and `$` when you need an exact match. Because the patterns live in JSON, a backslash must be written twice (`"\\d"`).

## Shipped rules

`config/policy.json` ships with `defaultRisk: medium`, approvals `low 0, medium 0, high 1, critical 2`, `pendingTtlMinutes: 60` and `redeemTtlMinutes: 15`.

| id | Risk | Reason | Match |
| --- | --- | --- | --- |
| `read-only` | low | Read-only operation | tool `^(read\|get\|list\|search\|describe\|fetch\|query)([_.:/-]\|$)` |
| `production-write` | high | Changes something in production | environment `^prod`, and tool does not match the read-only pattern above |
| `external-comms` | high | Sends a message to people outside the agent's sandbox | tool `(send\|post\|notify)[_.:/-]?(email\|mail\|sms\|message\|slack\|tweet\|customers?)` |
| `deploy` | high | Changes what is running for users | tool `(deploy\|release\|rollout\|publish\|migrate)` |
| `money` | high | Moves or commits money | tool `(^\|[_.:/-])(pay\|payment\|refund\|charge\|invoice\|transfer\|payout)s?([_.:/-]\|$)` |
| `destructive` | high | Destructive or irreversible operation | tool `(delete\|drop\|destroy\|truncate\|wipe\|purge\|force[_-]?push\|rm[_-]?rf)` |
| `destructive-production` | critical | Destructive operation in production | the `destructive` tool pattern, and environment `^prod` |
| `security-controls` | critical | Changes security controls, permissions or credentials | tool `(^\|[_.:/-])(iam\|permissions?\|roles?\|secrets?\|credentials?\|firewall\|api[_-]?keys?)([_.:/-]\|$)` |

With these rules, `low` and `medium` actions are approved by policy without a human, `high` actions need one reviewer and `critical` actions need two different reviewers.

### Worked examples

These are the five demo pacts from `POST /api/demo/summon`:

| tool | environment | Matched rules | Risk | Approvals |
| --- | --- | --- | --- | --- |
| `read_logs` | staging | `read-only` | low | 0 (approved by policy) |
| `update_ticket` | staging | none | medium (default) | 0 (approved by policy) |
| `deploy_service` | production | `production-write`, `deploy` | high | 1 |
| `send_email` | production | `production-write`, `external-comms` | high | 1 |
| `drop_table` | production | `production-write`, `destructive`, `destructive-production` | critical | 2 |

`read_logs` in `production` stays low, because `production-write` excludes read-only tools through `toolNot`.

## Adding a rule

1. Edit `config/policy.json` (or the file `SEANCE_POLICY_FILE` points to) and add an object to `rules`. Give it a stable `id` and a `reason` a reviewer will understand.

   Require review for Terraform applies anywhere:

   ```json
   {
     "id": "terraform-apply",
     "risk": "high",
     "reason": "Applies infrastructure changes",
     "match": { "tool": "^terraform[_.:/-]?apply$" }
   }
   ```

   Treat anything that touches the payments database as critical, except reads:

   ```json
   {
     "id": "payments-db",
     "risk": "critical",
     "reason": "Touches the payments database",
     "match": { "target": "^payments[_-]db", "toolNot": "^(read|get|list|search|describe|fetch|query)([_.:/-]|$)" }
   }
   ```

2. Run `npm run lint`. It compiles `config/policy.json` and reports errors such as an invalid regex or an unknown risk level. It does not check a file set through `SEANCE_POLICY_FILE`; for that, start the server and check that it comes up.
3. Restart the server.
4. Check `GET /api/config`. `policy.rules` lists every rule's `id`, `risk` and `reason` (not the patterns).

Remember that the highest matching risk wins. A new `low` rule cannot lower the risk of an action that another rule marks `high`. To lower risk you have to narrow or remove the higher rule.

## Validation errors

The server refuses to start with messages such as:

- `Policy approvalsRequired.high must be an integer between 0 and 5`
- `Policy approvalsRequired.critical must be at least approvalsRequired.high`
- `Policy rule "x": risk must be one of low, medium, high, critical`
- `Policy rule "x": invalid regex in match.tool: ...`
- `Policy rule "x" must match on at least one of tool, environment, target`
- `Policy pendingTtlMinutes must be a positive number of minutes`
