# Risk policy

The policy decides how many human signatures an action needs. It is a JSON file, `config/policy.json` by default (override with `SEANCE_POLICY_FILE`). The code is `src/core/policy.js`.

The server reads and compiles the policy once at startup. If the file is missing, is not valid JSON or fails validation, the server does not start (fail closed). Edits take effect only after a restart.

## How classification works

When an agent requests a pact, the server runs `classify(policy, {tool, target, environment, args})`:

1. The tool name is normalised (see [Tool name normalisation](#tool-name-normalisation)). `args` is turned into canonical JSON (keys sorted, no whitespace).
2. Every rule is tested against the action. A rule matches when all of the patterns it defines match.
3. If no rule matches, the pact gets `defaultRisk`, `riskReasons` is `["No rule matched; default risk applied"]` and `ruleIds` is empty. In the shipped policy `defaultRisk` is `high`, so an unknown tool needs one human.
4. If several rules match, the highest risk wins. A mistake in rule order therefore cannot lower the risk.
5. `riskReasons` holds the `reason` of every matched rule at the winning risk level. `ruleIds` holds the ids of all matched rules, at any level.
6. `approvalsRequired` for the pact is `approvalsRequired[risk]`. If that is 0, the pact is approved by policy at once.

`justification` is not used for classification.

The risk and approval count are stored on the pact when it is created. Changing the policy later does not reclassify existing pacts.

Risk levels, lowest to highest, with the names the UI shows for them:

| Risk | UI omen |
| --- | --- |
| `low` | Whisper |
| `medium` | Murmur |
| `high` | Howl |
| `critical` | Banshee |

### Tool name normalisation

Before any `tool` or `toolNot` pattern is tested, the tool name is rewritten:

1. A lowercase letter or digit followed by an uppercase letter gets an `_` between them (camelCase to snake_case).
2. The result is lowercased.
3. Every run of characters other than `a-z` and `0-9` becomes one `_`.
4. Leading and trailing `_` are removed.

| Tool sent | Name the rules see |
| --- | --- |
| `setSecret` | `set_secret` |
| `git.push-force` | `git_push_force` |
| `terraformApply` | `terraform_apply` |
| `Drop Table` | `drop_table` |

Because every name is a list of words joined by `_`, rules match whole words with `(^|_)word(_|$)`. For example `(^|_)drop(_|$)` matches `drop_table` and `dropTable` but not `dropbox_upload`.

Only the tool name is normalised. `environment` and `target` are tested as sent. The pact stores the original `tool`, and the action hash uses the original too.

## File format

```json
{
  "version": 2,
  "defaultRisk": "high",
  "approvalsRequired": { "low": 0, "medium": 0, "high": 1, "critical": 2 },
  "pendingTtlMinutes": 60,
  "redeemTtlMinutes": 15,
  "rules": [
    {
      "id": "deploy",
      "risk": "high",
      "reason": "Changes what is running for users",
      "match": { "tool": "(^|_)(deploy|release|rollout|publish|migrate|apply|terraform|helm|kubectl|push)(_|$)" }
    }
  ]
}
```

### Top-level fields

| Field | Required | Default if omitted | Rules |
| --- | --- | --- | --- |
| `version` | no | `1` | Reported in `/api/config`; not otherwise checked. The shipped file is version `2`. |
| `defaultRisk` | no | `medium` | One of `low`, `medium`, `high`, `critical`. The shipped file sets `high`. |
| `approvalsRequired` | yes | none | An integer from 0 to 5 for each of the four levels. `critical` must be at least `high`. |
| `pendingTtlMinutes` | no | `60` | How long a pact may stay `pending`. Positive number, at most 10080 (7 days). |
| `redeemTtlMinutes` | no | `15` | How long an `approved` pact may wait to be redeemed, counted from approval. Positive number, at most 10080. |
| `rules` | no | `[]` | List of rules, see below |

A pact still open when its TTL passes becomes `expired`.

### Rule fields

| Field | Required | Meaning |
| --- | --- | --- |
| `id` | no | Stable identifier shown in `ruleIds`. Defaults to `rule-N` (1-based position). Must be unique in the file. |
| `risk` | yes | `low`, `medium`, `high` or `critical` |
| `reason` | no | Text shown to reviewers in `riskReasons`. Defaults to the id. |
| `match.tool` | see below | Regex that must match the normalised tool name |
| `match.toolNot` | no | Regex that must **not** match the normalised tool name |
| `match.environment` | see below | Regex that must match `environment` |
| `match.target` | see below | Regex that must match `target` |
| `match.args` | see below | Regex that must match the canonical JSON of `args` |

Every rule must define at least one of `match.tool`, `match.environment`, `match.target` or `match.args`. `toolNot` alone is not enough. Any other key inside `match` is rejected at startup, so a typo such as `tools` cannot silently turn a rule off.

Patterns are JavaScript regular expressions compiled with the `i` flag, so they are case-insensitive. They are tested with `RegExp.test`, which means they are **not anchored**: `deploy` matches `deploy_service` and `redeploy`. Use `^`, `$` or `(^|_)...(_|$)` when you need an exact match. Because the patterns live in JSON, a backslash must be written twice (`"\\s"`).

`match.args` sees `args` as canonical JSON: object keys sorted, no spaces between tokens, strings JSON-escaped. `{"ACL": "Public-Read"}` is tested as the text `{"ACL":"Public-Read"}`. A newline inside a string appears as the two characters `\n`.

## Shipped rules

`config/policy.json` (version 2) ships with `defaultRisk: high`, approvals `low 0, medium 0, high 1, critical 2`, `pendingTtlMinutes: 60` and `redeemTtlMinutes: 15`.

Two patterns are used by several rules:

- Production environment: `(^|[_.-])(prod|prd|production|live)([_.-]|$)|^prod`. It matches `prod`, `prd`, `production` or `live` as a word separated by `_ . -` (for example `production`, `eu-prod`, `live`, `prd.us`), and anything that starts with `prod` (for example `production-eu`). It does not match `preprod` or `staging`.
- Destructive tool: `(^|_)(delete|drop|destroy|truncate|wipe|purge|remove|rm|rmdir|erase|reset|force|revoke)(_|$)`.

| id | Risk | Reason | Match |
| --- | --- | --- | --- |
| `read-only` | low | Read-only operation | tool `^(read\|get\|list\|search\|describe\|show\|view)(_[a-z0-9_]+)?$`, and tool does not match `(^\|_)(or\|and\|create\|update\|set\|write\|apply\|delete\|remove\|drop\|put\|post\|send\|exec\|run\|token\|tokens\|secret\|secrets)(_\|$)` |
| `collaboration-write` | medium | Low-impact change to tickets, issues or comments | tool `^(update\|create\|add\|comment\|label\|assign\|close)_(ticket\|issue\|comment\|task\|card\|note)s?$` |
| `production-write` | high | Changes something in production | environment is the production pattern, and tool does not match `^(read\|get\|list\|search\|describe\|show\|view)(_\|$)` |
| `external-comms` | high | Sends a message to people outside the agent's sandbox | tool `(^\|_)(send\|post\|notify\|email\|emails\|mail\|sms\|tweet\|message\|messages)(_\|$)` |
| `deploy` | high | Changes what is running for users | tool `(^\|_)(deploy\|release\|rollout\|publish\|migrate\|apply\|terraform\|helm\|kubectl\|push)(_\|$)` |
| `money` | high | Moves or commits money | tool `(^\|_)(pay\|payment\|payments\|refund\|refunds\|charge\|invoice\|transfer\|payout\|payouts)(_\|$)` |
| `shell` | high | Runs an arbitrary command | tool `(^\|_)(shell\|exec\|execute\|command\|bash\|sh\|powershell\|pwsh\|cmd\|terminal)(_\|$)` |
| `destructive` | high | Destructive or irreversible operation | tool is the destructive pattern |
| `destructive-production` | critical | Destructive operation in production | tool is the destructive pattern, and environment is the production pattern |
| `destructive-args` | critical | Arguments contain a destructive command | args `(rm\s+-[a-z]*(rf\|fr)\|drop\s+(table\|database\|schema)\|truncate\s+table\|delete\s+from\|--force\b\|push\s+-f\b\|reset\s+--hard\|mkfs\|format\s+[a-z]:)` |
| `security-controls` | critical | Changes security controls, permissions or credentials | tool `(^\|_)(iam\|permission\|permissions\|role\|roles\|secret\|secrets\|credential\|credentials\|firewall\|api_key\|api_keys\|grant\|admin\|sudo\|token\|tokens)(_\|$)` |

With these rules, `low` and `medium` actions are approved by policy without a human, `high` actions (including any tool no rule knows) need one reviewer, and `critical` actions need two different reviewers.

### Worked examples

The first five rows are the demo pacts from `POST /api/demo/summon`. All results come from running `classify` against the shipped `config/policy.json`.

| tool | environment | args | Matched rules (`ruleIds`) | Risk | Approvals |
| --- | --- | --- | --- | --- | --- |
| `read_logs` | staging | `{since, level}` | `read-only` | low | 0 (approved by policy) |
| `update_ticket` | staging | `{status, comment}` | `collaboration-write` | medium | 0 (approved by policy) |
| `deploy_service` | production | `{version, replicas, ...}` | `production-write`, `deploy` | high | 1 |
| `send_email` | production | `{template, recipients, ...}` | `production-write`, `external-comms` | high | 1 |
| `drop_table` | production | `{table, cascade}` | `production-write`, `destructive`, `destructive-production` | critical | 2 |
| `read_logs` | production | `{}` | `read-only` | low | 0 |
| `update_ticket` | production | `{}` | `collaboration-write`, `production-write` | high | 1 |
| `createWidget` | staging | `{}` | none | high (default) | 1 |
| `run_shell` | staging | `{"command":"ls"}` | `shell` | high | 1 |
| `run_shell` | staging | `{"command":"rm -rf /tmp/build"}` | `shell`, `destructive-args` | critical | 2 |
| `setSecret` | staging | `{}` | `security-controls` | critical | 2 |
| `read_tokens` | staging | `{}` | `security-controls` | critical | 2 |
| `git.push-force` | prd | `{}` | `production-write`, `deploy`, `destructive`, `destructive-production` | critical | 2 |
| `deploy_service` | preprod | `{}` | `deploy` | high | 1 |

Notes on the examples:

- `read_logs` in `production` stays low, because `production-write` excludes read-only tools through `toolNot`.
- `read_tokens` is not read-only: `read-only` excludes names containing the word `token`, and `security-controls` marks it critical.
- `preprod` is not production, so `deploy_service` there matches only `deploy`.

You can check any action yourself:

```sh
node -e "import('./src/core/policy.js').then(m=>{const p=m.loadPolicy('config/policy.json');console.log(m.classify(p,{tool:'deploy_service',target:'x',environment:'production',args:{}}))})"
```

## Adding a rule

1. Edit `config/policy.json` (or the file `SEANCE_POLICY_FILE` points to) and add an object to `rules`. Give it a unique, stable `id` and a `reason` a reviewer will understand. Write `tool` patterns against the normalised name.

   Treat anything that touches the payments database as critical, except reads:

   ```json
   {
     "id": "payments-db",
     "risk": "critical",
     "reason": "Touches the payments database",
     "match": { "target": "^payments[_-]db", "toolNot": "^(read|get|list|search|describe|show|view)(_|$)" }
   }
   ```

   With this rule, `update_row` on `payments-db` is critical and `read_rows` on `payments-db` stays low.

   Treat any action whose arguments make storage public as critical, whatever the tool:

   ```json
   {
     "id": "public-bucket",
     "risk": "critical",
     "reason": "Makes storage public",
     "match": { "args": "public-read" }
   }
   ```

   With this rule, `putBucketAcl` with `{"ACL":"Public-Read"}` is critical (the match is case-insensitive).

2. Run `npm run lint`. It compiles `config/policy.json` and reports errors such as an invalid regex, an unknown risk level, an unknown match key or a duplicate rule id. It does not check a file set through `SEANCE_POLICY_FILE`; for that, start the server and check that it comes up.
3. Restart the server.
4. Check `GET /api/config`. `policy.rules` lists every rule's `id`, `risk` and `reason` (not the patterns).

Remember that the highest matching risk wins. A new `low` rule cannot lower the risk of an action that another rule marks `high`. To lower risk you have to narrow or remove the higher rule. With `defaultRisk: high`, adding a `low` or `medium` rule is how you let a known-safe tool through without a human.

## Validation errors

The server refuses to start with messages such as:

- `Policy defaultRisk "x" is not one of low, medium, high, critical`
- `Policy approvalsRequired.high must be an integer between 0 and 5`
- `Policy approvalsRequired.critical must be at least approvalsRequired.high`
- `Policy rule "x": risk must be one of low, medium, high, critical`
- `Policy rule id "x" is used more than once`
- `Policy rule "x": unknown match key(s) tools`
- `Policy rule "x": match.tool must be a string`
- `Policy rule "x": invalid regex in match.tool: ...`
- `Policy rule "x" must match on at least one of tool, environment, target, args`
- `Policy pendingTtlMinutes must be a positive number of minutes`
