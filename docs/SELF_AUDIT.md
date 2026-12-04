# Self-audit (Kiroween scorecard)

Scored by us, on the 1 to 5 scale in `Kiroween Hackathon Criteria and Guidance.md`. Judges decide the real score. These numbers are for finding what to fix, so they are deliberately not generous.

| Area | What judges look for | Score | Evidence | What would raise it |
| --- | --- | ---: | --- | --- |
| Potential Value | Clear user, real problem, usable by others | 3 | One user and pain named; gateway and receipts address the "agent can skip the gate" weakness. Competitors exist ([COMPARISON.md](COMPARISON.md)). No customer evidence. | One conversation with a platform engineer, recorded in the write-up. A public URL so others can try it. |
| Implementation | Specs, hooks, steering, MCP all visibly used | 5 | 11 requirements with OpenSpec scenarios; 3 hooks (one fired on every shell command in this build); 4 steering files; two MCP servers plus a gateway; 96 tests; real-browser test | Nothing structural. |
| Implementation | Write-up has concrete examples | 4 | Concrete hook, spec, steering, MCP, and adversarial-review examples are filled into `docs/KIRO_WRITEUP.md`. | Add screenshots / video timestamps once recorded. |
| Quality and Design | Polished UI, no broken flows | 4 | Command-center UI, proof dialog, run timeline, tested in a real browser. Not yet tested on a fresh machine or phone. | Test the deployed URL logged out. |
| Quality and Design | Original angle within the category | 3 | Theme maps to real states. The gateway plus offline receipts is a defensible angle, not a unique idea. | A sharper one-line pitch in the video. |
| Submission | `.kiro`, live URL, video, write-up | 3 | `.kiro` committed, `Dockerfile` + `render.yaml` ready, `docs/KIRO_WRITEUP.md` complete. No live URL or video yet. | Deploy `render.yaml` / `Dockerfile` to Render/Fly and record the 3-minute video. |

## What is verified

- `npm test` (96 tests: domain, HTTP, MCP, orchestrator, gateway, receipts, review regressions M1–M7 & L1–L10) and `npm run test:browser` (real Edge/Chrome, including a full live run and the proof dialog).
- Live Bedrock Mantle run end to end (`npm run check:bedrock` + full 12-step run with `mistral.mistral-large-3-675b-instruct`, `qwen.qwen3-coder-480b-a35b-instruct`, and `deepseek.v3.1`, producing one artifact and all 3 expected refusals).
- The gateway demo ran end to end against a throwaway server: a read passed, a 3-replica deploy ran once after approval, a 30-replica deploy was blocked and never reached the upstream.

## What is not verified

- The Agent Force engine against a running Agent Force: no token or project ID yet.
- Deployment to a host: the `Dockerfile` builds and the container passed an external check (health, approve, redeem, replay refused, receipt, ledger, orchestrator), but no hosting platform has been tried.
- Any customer willingness to pay.
