---
inclusion: fileMatch
fileMatchPattern: 'public/**'
---

# UI design system

- Palette (CSS variables in `public/styles.css`): night `--bg`, candle `--candle` (primary action), ectoplasm `--ecto` (success/intact), risk colours `--low` `--medium` `--high` `--critical`.
- Risk names: low = Whisper, medium = Murmur, high = Howl, critical = Banshee. Always show the plain level next to the themed name.
- Headings use `--serif`; data (tool names, hashes, JSON) uses `--mono`.
- Every themed element must represent real state. No decorative fake activity.
- Build DOM with the `h()` helper. Never `innerHTML` with data.
- Respect `prefers-reduced-motion`; keep visible focus outlines.
- Empty states explain what will appear and offer the next action.
