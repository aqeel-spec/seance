# Recording the 3-minute demo with Kiro

Kiro can drive a real browser and record it, using the Playwright MCP server. You approve the actions in Séance while it records, and Kiro uses the Séance MCP tools on camera. That covers the hackathon's "show an MCP tool in action" requirement.

## Why a separate recording server

The secure server needs a typed reviewer key, which would put a secret in the video. Recording mode (`.env.demo`) has no Séance keys, so the page signs in by itself. It runs on its own port (6661) and its own data file, so it never touches your secure data. Demo keys are published, so use it only for demos.

## One-time setup

1. Paste `docs/mcp.demo.json` into `c:\Users\Dev Agentify\.kiro\settings\mcp.json` (or `.kiro/settings/mcp.json`). Kiro's tooling blocked me from editing those files, so this step is yours. It adds two servers:
   - `seance`: the Séance MCP bridge, pointed at the recording server with the demo agent key and the name `kiro-agent`.
   - `playwright`: `@playwright/mcp` with `--caps=devtools`, which enables video recording. [Playwright's video tool docs](https://playwright.dev/mcp/tools/video) list `browser_start_video`, `browser_stop_video`, `browser_video_chapter` and `browser_video_show_actions`.
2. Reconnect the MCP servers in Kiro (MCP Server view), or restart Kiro. The first run downloads the Playwright MCP package and may need a browser; if it asks, allow it.
3. Start the recording server in a terminal:

   ```
   npm run start:demo
   ```

   The page is at http://127.0.0.1:6661. It shows the "Interactive demo" banner. The "Test with AI agents" button is in the hero and in the empty review queue.

## Shot list (matches the hackathon structure)

| Time | Show | How |
| --- | --- | --- |
| 0:00 to 0:20 | The problem: an approval for 3 replicas becomes 30 | Chapter card, then the hero on the home page |
| 0:20 to 1:30 | Live agent run: agents ask, you approve, Séance refuses the wrong agent, the drift and the replay; one artifact; View proof | Click **Test with AI agents**, **Start live run**, approve twice in the review queue, open the evidence card, then **View proof** |
| 1:30 to 2:30 | How Kiro built it: spec, hook, steering, and Kiro calling the Séance MCP tools | Show `.kiro/specs/...`, a hook, a steering file; then Kiro calls `seance_request_pact` and you approve it in the browser |
| 2:30 to 3:00 | What is next | Chapter card |

## Paste this into Kiro to record

> Use the Playwright MCP tools to record a demo video of Séance at http://127.0.0.1:6661. Rules: do not type or read any secret; the page signs itself in. Start with `browser_start_video` (file `seance-demo.webm`, size 1280x720) and turn on `browser_video_show_actions`.
>
> 1. Chapter "The problem": navigate to the page and pause on the hero for a few seconds.
> 2. Chapter "Agents try to misuse an approval": click "Test with AI agents", leave "Scripted agents (no LLM)" selected, click "Start live run". When the run pauses, click "Open review queue", open "Inspect the exact action", click "Approve exact action" and confirm. Return to the Live agent run tab. Repeat for the second approval. Wait for "Completed", then scroll to the evidence card.
> 3. Chapter "Proof you can verify offline": open the Protected actions tab and click "View proof" on the redeemed pact.
> 4. Chapter "Kiro uses Séance over MCP": call `seance_request_pact` with tool `deploy_demo_release`, target `kiro-demo`, environment `demo`, args `{"version":"v1","replicas":3}` and a one-line justification. Show it in the review queue and approve it. Then call `seance_redeem_pact` with identical arguments.
> 5. Stop the video with `browser_stop_video` and tell me the file path.

## Notes

- The run pauses for a human by design. Kiro can click the approve button, which is fine for a demo, but say so in the voice-over: in real use a different person approves.
- Use "Scripted agents (no LLM)" unless you have a working Bedrock key in `.env.demo`. The scripted run is labelled as such in the UI.
- Recording is a WebM file saved to the Playwright MCP output directory or the workspace root, depending on the filename you pass. Trim it to under 3 minutes before uploading.
- If the page looks stale, hard-refresh (Ctrl+Shift+R).
