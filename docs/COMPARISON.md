# How Séance compares

Human approval for AI agent actions is not a new idea, and Séance does not claim it is. This page states what others do, using their own published descriptions, and the one narrow thing Séance adds. Research date: 3 December 2026. Search results and vendor docs were read; none of these products was run or tested here.

## What exists

| Product | What its own material says it does | Source |
| --- | --- | --- |
| HumanLayer | Lets agents request human approval over Slack, SMS, email and other channels, with Python and TypeScript clients, for any framework | [YC launch](https://www.ycombinator.com/launches/M8e-humanlayer-human-in-the-loop-for-ai-agents-and-beyond) |
| TrueFoundry MCP Tool Approvals | A gateway holds a gated tool call until a designated approver decides. After approval, calls to that tool succeed for a configurable validity window | [Docs](https://www.truefoundry.com/docs/ai-gateway/mcp/mcp-tool-approval) |
| Google Workspace MCP servers | Server-driven approvals through form elicitation before actions such as sending email or changing files | [Google docs](https://developers.google.com/workspace/guides/mcp-elicitation) |
| Novu | A guide to adding human approval to MCP tool calls | [Novu blog](https://www.novu.co/blog/mcp-human-approval/) |
| "Human approval as a 2PC vote" (draft protocol) | A signed approval for one MCP tool call, with the tool server refusing the call without it | [dev.to](https://dev.to/murthyg/human-approval-as-a-2pc-vote-a-draft-protocol-for-safe-multi-tool-agent-actions-1j05) |

TrueFoundry's own explainer notes that its documentation displays tool arguments to reviewers but does not establish application-level argument binding ([source](https://www.truefoundry.com/blog/mcp-tool-approvals-explained)). That is one vendor's reading of its own docs and may change.

The 2PC draft is the closest in spirit to Séance. Séance is a working, tested implementation, not a protocol proposal, but it is not the first to think of signed single-call approval.

## What Séance adds

| Property | Séance | Approval for a tool and a time window |
| --- | --- | --- |
| Approval covers exact tool, target, environment and arguments (SHA-256 of canonical JSON) | Yes | No: any arguments within the window |
| 3 approved replicas cannot become 30 | Yes, the pact is voided | Depends on the product |
| Only the requesting agent can use it | Yes | Usually scoped to a requester |
| Single use | Yes | Window, not single use |
| Requester cannot approve itself; one person cannot fill a two-person rule | Yes, with normalised names | Varies |
| Portable proof checkable offline, without trusting the server | Yes: `scripts/verify-receipt.js` | Not described in the sources above |
| Enforcing proxy that hides the real tool | Yes: `src/gateway.js` (stdio MCP servers) | TrueFoundry is a gateway; others are advisory |

These are claims about Séance's behaviour, each backed by a test in `test/`. They are not claims that other products lack the property; where a product's behaviour is not described in its public material, this page says so instead of guessing.

## Where Séance is weaker

- No Slack, SMS or email approvals. HumanLayer is ahead here.
- No SSO or enterprise identity. Reviewers are named API keys.
- A single-process JSON file store. No database, no clustering.
- The ledger is tamper-evident only within the file. Without a head hash saved elsewhere, deleting the newest events is not detectable.
- The gateway proxies stdio MCP servers only.
- No customer has used it. Nothing here shows anyone will pay for it.

## Honest positioning

> Agents already get human approval. Séance makes that approval specific: locked to the exact values, usable once by one agent, and provable afterwards without trusting the server.

It is a strong feature and a clear demo. Whether it is a company depends on customer evidence the project does not have yet.
