---
title: "Overview"
sources:
  - "README.md"
  - "AGENTS.md"
  - "tehas.toml"
  - ".pi/verify-cmd"
  - "package.json, extension/package.json"
  - "extension/src, extension/smoke-tests (counts)"
  - ".github/workflows"
  - "gh release list, gh issue list"
verified_at: b403918a5359
---
# Overview

> Automatically generated and not verified. Generated 2026-11-30. Updated 2026-12-01.

As of 2026-11-30, commit 8a08abc640c5; the onboarding's picture at 2026-12-01,
commit b403918a5359.

<img align="right" width="220" src="assets/pirukas.png" alt="pirukas">

## What this is

**pi-rukas is a multi-specialist orchestrator extension for [Pi](https://pi.dev), the
terminal AI coding agent.** It turns the `pi` the operator launches into a *project manager*
and dispatches role-specialised **child `pi` processes** in parallel, isolated in git
worktrees, behind a mandatory adversarial gate before any commit and a six-pass code review
before any merge. Status: **alpha** — "the API will change before `1.0`. Use on disposable
repos" (README).

Its product surface is seven slash commands (`/start`, `/research`, `/plan`, `/work`, `/do`,
`/review`, `/audit`) plus utilities (`/ensemble-model`, `/runs`, `/ensemble-debug`,
`/work-status`, `/work-lean`), nine-plus async dispatch tools, and a headless CLI
(`pi-rukas-headless`) that tehas drives. Six roles ship: `project-manager`, `developer`,
`ops`, `explore`, `adversarial-developer`, `code-review-specialist` — each system prompt
assembled from `agents-base/` + `modules/` + `manifests/` by `build.sh`.

**This repository is also the factory's own project**: it is driven by itself. `.tehas/`
and this wiki are the factory's work, and the factory's first ticket is
[#2731](https://github.com/trail-openers/pi-rukas/issues/2731) — this page's author.

## The shape of the code, as measured

| | |
|---|---|
| Extension source | `extension/src`: **1,416 `.ts` files, ~284,000 lines** |
| The lean engine | `extension/src/lean`: **163 files, 27,999 lines** — one line under its 28,000 hard cap |
| Tests | `extension/smoke-tests`: **1,750 `test-*.ts`, ~474,000 lines**, of which 13 are `*-live.ts` (excluded from CI and pre-push); 307 `test-lean*`, 51 `test-AC*`, 38 `test-forge*` |
| The classic driver | `work-driver*.ts`: 487 files; spawn path 24; guards 34; `/agents-md` core 4,263 lines |
| Prompt layer | 6 `agents-base/*.md`, 21 `modules/**/*.md`, 6 `manifests/*.manifest`, 6 `pi-prompts/*.md`, 20 `skill/*/SKILL.md` |
| Everything else | 25 `.sh` + 4 `bin/` executables, 16 `docs/*.md`, 4 CI workflows, a 3-file `.devcontainer/` |
| Direct runtime deps | **one**: `@sinclair/typebox ^0.32.0` |
| Index facts (codebase-memory, main checkout) | 42,291 nodes / 195,298 edges; hottest functions `trace` (fan-in 585), `initialState` (392), `lean/review-deps.execFn` (188) |

Two `/work` engines live side by side and neither reads the other: the classic compiled
driver (`extension/src/work-driver.ts`, state `.pi/work-state/`) and **lean**
(`extension/src/lean/`, state `.pi/lean-state/`, a pure transition table where the issue's
`pi-spec v1` block is the contract and tests proved red on the base are the spec). Nearly all
recent work is lean. Guide: `docs/lean.md`; the evidence behind its review shape:
`docs/lean-review-evidence.md`.

## Stack

TypeScript (strict, ESM) on **bun** (≥1.2.20; CI pins 1.3.13), loaded by Pi through `jiti`;
**biome** is the single lint+format arbiter; `tsc` runs **by path** in every gate; the test
body is ~1,750 standalone `bun`-run smoke scripts (there is no `bun test` runner); the
recommended runtime is a Docker devcontainer in which the container fence is the trust
boundary. Pi is dev-pinned `~1.4.0` — a CI-reproducibility pin, explicitly not a supported-version
claim; the one maintained claim is "Last verified against pi **1.4.0** (2026-11-01)" in
`docs/pi-compatibility.md`. Full page: [stack.md](stack.md).

## The gate

`.pi/verify-cmd` (the suite tier; documented in `.tehas/README.md` → Verify):

```
cd extension && node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json && node node_modules/typescript/bin/tsc --noEmit -p tsconfig.smoke-tests.json && cd .. && bun run check && cd extension && PI_ENSEMBLE_VERIFY_TIMING_CEILING_S="${PI_ENSEMBLE_VERIFY_TIMING_CEILING_S:-30}" bash smoke-tests/lib/verify-loop.sh --jobs-from-host smoke-tests/test-*.ts
```

Tiers: `.pi/verify-cmd-fast` (typecheck+lint, developers run only this) → `.pi/verify-cmd`
(suite) → `.pi/verify-cmd-full` (adds the vipune-required tests, drops `-live`). Bounds:
fast 10 min, suite **60 min** (`.pi/verify-timeout-ms`), 30 s per-file ceiling with a
shrink-only 32-entry allowlist. CI runs 4 shards + static checks behind one required check,
`quality-gate`.

## Rules

- **canonical: the code**, with the file's jsdoc header as its contract (AGENTS.md §3);
  comments here are unusually honest and recently corrected, but a *claim* is never evidence.
- **never touch**: nothing stated beyond secrets; and the **gate files** — `AGENTS.md`,
  `.github/`, `.pi/`, `agents.json` — which halt a cycle unless an operator admits the path.
- **never without the person**: deploys, live API calls and anything that spends money;
  also moving to a newer tehas-standard version.
- **evidence, not claims** (AGENTS.md §7): a gate checks executed evidence, silence is never
  a pass, deterministic git/gh work is mechanised in driver code rather than narrated to an
  LLM, and every new gate must be observed failing on a deliberate mutant in the change that
  ships it.
- **minimalism is a liability argument, not a preference** (AGENTS.md §6): prefer deleting to
  adding; a reviewer must say so when a finding's fix would add more than it protects.
- **three walls are nearly full**: `AGENTS.md` 27,998/28,000 bytes, `extension/src/lean/`
  27,999/28,000 lines, timing allowlist 32 entries shrink-only. Any next change must pay for
  its bytes.

## Standard

`tehas.toml` names **[tehas-standard v2](https://github.com/tehas-app/tehas-standard)**
(`[standard] version = "v2"`), fetched read-only this pass: R1 one owner per piece of
knowledge, R2 outside systems behind ports, R3 pure core / effects at the edge, R4 typed
seams parsed at the edge, R5 deep modules, R6 failures handled where they can be, R7 tests at
the interface, R8 dependencies point inward, R9 contracts change by expand-then-contract,
R10 small behaviour-keeping steps. **The conformance is incomplete**: the five artifacts v2 §4
requires (`scripts/architecture.py`, `architecture.toml`, `docs/architecture.md`,
`docs/architecture-review.md`, `docs/architecture-rubric.md`) and the `architecture` CI job are
all absent, and `AGENTS.md` never names the standard (`.tehas/README.md` does). Detail and
severity: [audit.md](audit.md) A1.

## The factory

- factory: pi-rukas in the industry tehas-internal, on tehas-internal (planned: not made yet)
- size: small (4 CPUs, 16 GiB, 4 at once), pool main
- model: qwen3.8-flash-next via the industry's gateway
- tehas: v1.4.1; industry v1.0.2

## Health, at a glance

- **Releases**: 8 tags in the nine days to 2026-11-30; latest `v0.16.1` (2026-11-30),
  cut by release-please from Conventional Commits; `CHANGELOG.md`, both `package.json`s and
  the manifest agree on `0.16.1`.
- **Tickets**: 338 open / 500+ closed; 170 opened in October and 155 in November; **103 of
  the open ones carry `frozen`** (parked behind epic #1642, itself still open). 15 open epics.
  Milestones exist but 324 of 338 open issues sit in `0.18`, so the field carries no routing
  signal. Detail: [tickets.md](tickets.md), [roadmap.md](roadmap.md).
- **Practice**: ~1.7× more test lines than source lines, no suppression flags in use, zero
  TODO/FIXME debt, every gate shipped with a canary, and commits whose subjects state the
  behaviour rather than the task id. The strongest signal in the repository. Detail:
  [practice.md](practice.md).
- **What a newcomer should read first**: `AGENTS.md` §1/§2/§7, `docs/lean.md` (including its
  "Limits today"), `docs/lean-review-evidence.md`, then this wiki's
  [conventions.md](conventions.md) and [audit.md](audit.md).

## Onboarding

The factory's first ticket, https://github.com/trail-openers/pi-rukas/issues/2731: it learns
the project, finds its design system, runs pi-rukas's /audit and fills this wiki.
**Done 2026-12-01**: the twelve step-12 pages now exist (history, stack, schemas, runtime,
frontend, related, roadmap, practice, design-system, conventions, infrastructure, documents,
audit), the roll-ups are updated, `AGENTS.md` carries the wiki and standard pointers, and the
durable results are in vipune. Findings were **listed, not fixed** — the work worth doing is
proposed tickets in [audit.md](audit.md), which the person opens.
