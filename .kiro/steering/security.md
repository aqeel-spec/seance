# Security rules (always apply)

1. Everything from an agent is untrusted: validate in `src/core/validate.js`, render with `textContent`, never `innerHTML`.
2. Never put raw `args` into the ledger. Store hashes and changed paths.
3. Approval binds to the action hash. If any of tool, target, environment or args changes, a new pact is required.
4. The requesting agent can never sign, and one reviewer can never count twice.
5. Fail closed: invalid policy or unreadable data file stops the server.
6. Keep the CSP strict (`script-src 'self'`, no inline scripts or `style` attributes in HTML).
7. Demo keys are for demos. Any change that could let demo mode run silently must surface it in `/api/config`, the UI banner and the startup log.

## Dogfooding rule for Kiro in this workspace

Before running a command that deletes files or directories, force-pushes, rewrites git history, deploys, or touches a production system, call the `seance` MCP tool `seance_request_pact` with the exact command as `args`, wait for approval with `seance_wait_for_pact`, then `seance_redeem_pact` with identical arguments. If the Séance server is not running, ask the user instead of proceeding.
