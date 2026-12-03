---
inclusion: fileMatch
fileMatchPattern: 'public/**'
---

# UI design system

- The UI is a modern AI action command center, not a fantasy dashboard. The hierarchy is always: what needs human attention, what the agent wants to do, why policy paused it, the exact consequence, and the decision.
- Use the attached-reference pattern: focused control rail, live protection path, concise metrics, clear review queue, and subtle glass/depth. Avoid dense decoration, faux terminals, tiny text, or activity that does not come from real state.
- Lead with emotionally reassuring copy: the user is the final boundary and stays in control. Keep it specific and operational, never melodramatic.
- Palette (CSS variables in `public/styles.css`): night `--bg`, candle `--candle` (primary action), ectoplasm `--ecto` (success/intact), risk colours `--low` `--medium` `--high` `--critical`.
- Risk names: low = Whisper, medium = Murmur, high = Howl, critical = Banshee. Always show the plain level next to the themed name.
- Headings use `--serif`; data (tool names, hashes, JSON) uses `--mono`.
- Every themed element must represent real state. No decorative fake activity.
- Build DOM with the `h()` helper. Never `innerHTML` with data.
- Respect `prefers-reduced-motion`; keep visible focus outlines.
- Empty states explain what will appear and offer the next action.
