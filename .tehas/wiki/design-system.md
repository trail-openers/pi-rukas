---
title: "Design system"
sources:
  - "assets/"
  - "extension/src (TUI imports)"
  - "extension/biome.json"
  - "README.md"
verified_at: b403918a5359
---
# Design system

> Automatically generated and not verified. Generated 2026-12-01.

**The product has no interface, so it has no design system.** "None" is the answer the
step asks for, and here is the evidence for it — plus the two small things that play the
role a design system would, so a later build does not have to rediscover them.

## What was looked for, and not found

Checked with `ls`/`find`/`rg` over the whole tree:

| Artifact | Found? | Evidence |
|---|---|---|
| Design tokens (colours, spacing, type scale) | no | no token file, no CSS custom properties, no `.css`/`.scss`/`.sass` anywhere outside `node_modules` |
| Theme / dark-mode config | no | no theme file; `devcontainer.json` sets only `terminal.integrated.defaultProfile.linux: "bash"` |
| Component library or UI kit | no | no `components/`, no UI dependency in either `package.json` |
| Storybook | no | no `.storybook/`, no `storybook` dependency |
| Icon set | no | no `icons/`, no icon package |
| Fonts | no | no `fonts/`, no `@font-face`, no font dependency |
| CSS conventions | no | no stylesheet at all, so nothing to convention about |
| Accessibility practice (a11y) | no artifacts | no ARIA usage, no a11y tooling, no keyboard-map doc for a GUI (the keyboard map that exists is the TUI deck's — see `frontend.md`) |

The two files that look like hits and are not:
- `assets/pirukas.png` — one brand image, used by `README.md` and
  `.tehas/wiki/overview.md` (both reference `assets/pirukas.png` at width 220, aligned
  right). It is the project's only visual asset. Status: in use.
- `extension/src/write-fence-deletion-tokens.ts` — flagged as a "design system" hit by the
  onboarding's mechanical sweep (`.tehas/wiki/log.md`: "design system:
  extension/src/write-fence-deletion-tokens.ts"). It is **not** one: it belongs to the write
  fence (which paths a child may delete). **This is a bad grep, not a finding** — recorded
  so nobody cites the log line as evidence of a design system.

## The equivalents that do exist

1. **The TUI vocabulary is Pi's, not ours.** The only widgets this repo renders come from
   `@earendil-works/pi-tui` (`Text`, `SelectList`, `Container` — value imports that really
   resolve to the pinned package, AGENTS.md §4). So "which components may I use" has one
   answer: whatever the co-pinned `pi-tui` exposes, and the pin moves in lockstep with
   `pi-coding-agent`. Status: in use, and load-bearing for the pin.
2. **House text style is the real design system.** This product's output is prose in a
   terminal, and its presentation rules are written down and enforced:
   `modules/core/output-standards.md` (the subagent output contract: status line first,
   ~300-line bound, skimmable structure), `modules/core/token-economy.md`, and
   `modules/core/codemode.md` (keep tool output small). The human-facing README follows the
   same register as `docs/troubleshooting.md` ("symptom → cause → fix").
   Status: in use; these are the files to read before writing anything user-visible.
3. **Formatting is one arbiter.** `extension/biome.json`: 2-space indent, line width 100,
   double quotes, trailing commas `all`, semicolons always — and `bun run check` is
   "the single source of truth" (AGENTS.md §12). Never hand-format.

## Guidance for anyone who later adds a UI

Nothing here constrains a future GUI (there is no CSS pipeline, no bundler and no frontend
test runner to inherit), so the constraints that would carry over are the behavioural ones:
match the terminal-first register (`modules/core/output-standards.md`), keep Pi's TUI
widgets as the default surface before adding any new one, and treat any new asset as an
`assets/` addition referenced by relative path — the wiki's own rule is "relative links
only, no HTML" (`extension/src/headless/wiki.ts`), which is why `overview.md`'s image is a
relative `assets/pirukas.png` and not a hosted URL.
