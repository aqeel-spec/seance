# Product: Séance

Séance is a human approval gate for AI agent actions. One sentence: **no agent acts without a signed pact, and a pact covers one exact action, once.**

- Primary user: a platform engineer who lets agents touch production. Secondary: reviewers who sign, auditors who verify.
- The core promise is the binding: humans sign the SHA-256 of `{tool, target, environment, args}`. Any feature that weakens that binding (reusable approvals, wildcard args, "approve all") is out of scope unless the user explicitly asks.
- Séance authorises; it never executes the action itself.
- The spooky vocabulary is UI flavour only: pact, sealed, broken, Book of the Dead, omens (Whisper/Murmur/Howl/Banshee). API fields and code use plain names (`status`, `risk`, `approvals`).
- Category: Costume Contest. The theme must serve the function: every themed element maps to a real state.
- Source blueprint: `FDE_Agentic_Workforce_Architecture_and_Implementation_Guide.docx`, sections 2, 8, 9.
