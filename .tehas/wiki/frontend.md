---
title: "Frontend"
sources:
  - "package.json"
  - "extension/package.json"
  - "extension/bun.lock"
  - "README.md"
  - "docs/configuration.md"
  - "extension/src (TUI usage)"
verified_at: b403918a5359
---
# Frontend

> Automatically generated and not verified. Generated 2026-12-01.

**This product has no graphical interface and no web frontend.** The step's answer is
"none", and the evidence for that answer is recorded here so nobody re-litigates it — plus
what *is* the interface, since a terminal product does have one.

## What was checked

- Only two `package.json` files exist in the repo (root `pi-rukas-workspace`, private
  workspace; `extension/` `@trail-openers/pi-rukas`) and one lockfile
  (`extension/bun.lock`). Neither declares a UI framework, bundler, router, state library,
  form library, i18n or styling dependency (read both files in full).
- No frontend config anywhere: no `vite.config.*`, `webpack.config.*`, `next.config.*`,
  `tailwind.config.*`, `postcss.config.*`, `index.html`, `public/`, `src/components/`,
  `.css`/`.scss` in the source tree (checked by `find`/`ls`).
- No HTTP routes. The code index's `Route` nodes (70) are **not** endpoints: they are
  path-looking strings lifted from test fixtures — `/repo/v10r`, `/some/path.ts`,
  `/repo/.worktrees/issue-56-default`, `/no/such/clone`. `get_architecture` also classifies
  `worktrees/`, `test`, `ts` and `pi/agent/{}` as layer `api` "has HTTP route definitions",
  which is the same misread. Status: **not a frontend; treat those 70 route nodes as index
  noise.** Confidence: high.

## What the interface actually is: a terminal UI inside Pi

The product's whole surface is text in a terminal, rendered through **Pi's own TUI**:

| Surface | Where it lives | Status |
|---|---|---|
| 9 slash commands (`/start`, `/research`, `/plan`, `/work`, `/do`, `/review`, `/audit`, plus utilities `/ensemble-model`, `/runs`, `/ensemble-debug`, `/work-status`, `/work-lean`) | `pi-prompts/*.md` (bodies read at runtime, no build) + registration in `extension/src/commands.ts` | in use |
| The **live dispatch deck**: one row per running subagent below the editor, refreshed every second; roster navigation `↓`/`↑`/`j`/`k` from an empty editor; `Enter` opens the live view (recent assistant text + tool calls), `s` steers, `Esc` closes; `/runs` browses finished transcripts | README "How it works"; pinned by `test-dispatch-deck.ts`, `test-lens-review-live.ts`, `test-progress-live.ts` | in use |
| `pi-rukas-jobs` status line (`setStatus` with `statusKey: "pi-rukas-jobs"`, the count of PM-owed reports as a decimal string) | README; RPC mode only | in use |
| Opt-outs / caps: `PI_ENSEMBLE_QUIET_STATUS=1`, `PI_ENSEMBLE_DECK_MAX_ROWS` (default 20) | README, `docs/configuration.md` | in use |
| The widgets themselves | value-imported from `@earendil-works/pi-tui` (`Text`, `SelectList`, `Container`) — the only "component library" this repo has | in use; co-pinned with `pi-coding-agent` and really resolved at runtime (AGENTS.md §4) |

**"How to run it locally"**, therefore, is the README Quickstart: `./install.sh`, then
`pi-rukas` (sandbox, recommended) or `pi` (host) from a project root, then `/start`.
There is no `npm run dev`, no preview server, and no build-output folder to serve
(`dist/prompts/` is generated prompts, gitignored). In a tehas preview the same applies:
it is a terminal session in a container, not a URL.

## Sign-in, navigation, data fetching (the step-6 questions, answered for a CLI)

- **Sign-in**: no account of its own. Auth comes from the tools it shells out to —
  `gh auth` / `glab` for the forge (bind-mounted `~/.config/gh`, read-only), and Pi's
  `/login` for model providers, plus any key in `~/.pi/agent/models.json`.
- **Navigation**: slash commands and the deck's keyboard map. There are no "screens" and
  no routes to map. The nearest thing to a screen map is the command table in README
  → "When to use which command".
- **Data fetching**: `gh`/`glab` against the forge, `parallel-cli` and `ctx7` for research,
  `codebase-memory-mcp` for code, all from the parent process. Nothing renders remote
  data; it is summarised into text.
- **Assets and theming**: `assets/pirukas.png` — one README/overview image
  (`ls assets`), referenced by `README.md` and `.tehas/wiki/overview.md`. No theme, no
  fonts, no icons.

## Practical consequence for work here

- No accessibility, Storybook, component-library or CSS convention exists to follow —
  `design-system.md` records the same conclusion.
- A test cannot "render" the product; the smoke tests drive the extension's registration
  and the review/dispatch logic, and the 13 `test-*-live.ts` files are the only ones that
  spawn real Pi children to see the TUI at all (they cost tokens and are excluded from CI
  and the pre-push set, AGENTS.md §1).
- If a future ticket adds a UI, this page is the placeholder it must replace, and the
  stack must then be re-read: there is currently no bundler, no CSS pipeline and no
  frontend test runner in the tree to build on.
