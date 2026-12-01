---
title: "Schemas and data"
sources:
  - ".pi/work.json"
  - ".pi/work.json (verify block)"
  - "docs/lean.md"
  - "docs/configuration.md"
  - "extension/src/issue-spec.ts"
  - "extension/src/lean/config.ts"
  - "extension/src/headless/wiki.ts"
  - "extension/timing-allowlist.json"
  - "release-please-config.json"
verified_at: b403918a5359
---
# Schemas and data

> Automatically generated and not verified. Generated 2026-12-01.

There is **no database and no migration tool** in this repository: no `*.sql`, no
`migrations/`, no ORM, no OpenAPI/GraphQL/protobuf definition (checked with `find` and the
code index). What the project does keep as "schema" is a set of **configuration and
wire-format contracts**, each owned by one module. Each is recorded below with its status.

## The data models that matter

### `pi-spec v1` — the issue-body contract (the most load-bearing schema here)

- **What**: a fenced ```pi-spec v1 JSON block inside a GitHub issue body, carrying
  `problem` and a `criteria[]` of `{id, text, verify}` (verified kinds seen: `test`,
  `command`). It is the *spec* the lean engine freezes tests against.
- **Where seen**: `extension/src/issue-spec.ts`, `extension/src/plan-pi-spec.ts`,
  `extension/src/lean/spec.ts`, `extension/src/lean/spec-for.ts`,
  `extension/src/lean/io.ts`; documented in `docs/lean.md` → "What an issue needs".
  Live evidence: `gh issue view 2750` and `2676` both carry a real block; 20 of the most
  recent 100 open issues contain the literal `pi-spec v1`
  (`gh issue list --json number,body`).
- **Status**: **in use, current.** This is the contract the whole lean engine rests on.
  Confidence: high.

### `.pi/work.json` — the lean engine's config

- **What**: one JSON object, `version: 1` (must be exactly 1), `autoMerge` (bool — the
  merge grant), and `verify.{fast,full,test,testDir,testGlob,testDirs,format,roster}`,
  plus `budgets.<state>.{turns,tokens,minutes}` and `lean.protectedPaths` globs.
- **Where seen**: the committed file at `.pi/work.json`; rules and refusals documented in
  `docs/configuration.md` (the `verify` row) and `docs/lean.md`; parsed and validated by
  `extension/src/lean/config.ts` / `config-test-location.ts` / `protected-globs.ts` /
  `verify-roster.ts`.
- **Values in this repo**: `verify.test = "bun {file}"`,
  `testDir = "extension/smoke-tests"`, `testGlob = "test-*.ts"`,
  `roster = "bash extension/smoke-tests/lib/lean-roster.sh {dir} {report}"`,
  `autoMerge: true`.
- **Status**: **in use.** Read **at the run's base commit** (`git show <base>:.pi/work.json`),
  never from the working tree; an invalid file raises `LeanConfigError` rather than
  defaulting, and `ready` refuses both as a setup fault (exit 10). `.pi/` is a protected
  path, so an unattended cycle cannot rewrite it. Confidence: high.

### Project state files (per-clone, gitignored)

| Path | Shape | Owner | Status |
|---|---|---|---|
| `.pi/work-state/<issue>.json` | the `/work` driver's resumable state | `extension/src/work-driver*.ts`, `workflow-state.ts`, `workflow-state-update.ts` (`initialState` has fan-in 392, `appendEvent` 186 in the code graph) | in use |
| `.pi/lean-state/<issue>.json` + per-issue run lock | the lean run's step log | `extension/src/lean/state.ts`, `lock.ts` | in use |
| `.pi/agents-md-state.json` | the `/agents-md` provenance sidecar (`[auto]`, `[detected:…]`, `[asked:operator,…]` rows) | `extension/src/agents-md/sidecar.ts` (`SIDECAR_RELATIVE_PATH`) | in use; **absent from this clone right now** (`ls .pi/agents-md-state.json` → not found), which the code treats as "no managed sections yet" |
| `~/.pi/agent/ensemble-runs/<date>/<runId>-<role>.json` | per-child transcripts | `extension/src/spawn.ts` | in use; AGENTS.md §8 forbids an orchestrating agent from `read`ing them |
| `~/.pi/agent/ensemble-models.json` | per-role model picks | `/ensemble-model` | in use |
| `~/.vipune/memories.db` (or `$VIPUNE_DB_PATH`) | vipune's SQLite store, project-scoped via `$VIPUNE_PROJECT` | `extension/src/memory-stats.ts`, `memory-panel.ts`, `vipune.ts` | in use; the schema is vipune's, not this repo's |
| `outputs/`, `.feynman/`, `.pi-subagents/`, `.backlog/` | research artefacts / private backlog, per-clone | README, `docs/configuration.md` | in use, gitignored or excluded per clone |

### Headless CLI contracts (the outward-facing schema surface)

- **What**: `pi-rukas-headless <verb>` where verb ∈ `plan`, `research`, `agents-md`,
  `lens-review`, `work-lean`, `wiki`, plus `--capabilities`. stdout is **exactly one JSON
  document** always; stderr carries only NDJSON v1 `log` lines. Every document carries
  `subcommand`, `exitCode`, `buildCommit`, `buildVersion`; bad args exit **40** with
  `error.code: "bad-arguments"`.
- **Exit-code table** (docs/headless.md): 0 ok, 10 handed-off, 11 not-ready/declined,
  20, 30, 40 bad-arguments. `wiki` is specifically 0 `written` / 10 `handed-off` (with
  `reason`) / 40 for bad args or a missing `--raw`, `--out`, or `--out/SCHEMA.md`.
- **`--capabilities`** prints one versioned JSON object (`capabilities.ts`) including the
  per-verb `flags` list (`inputs` enumerates every `PI_ENSEMBLE_*` the build reads, from
  `extension/src/headless/inputs.ts`). A headless caller calls it once per image build and
  once per cycle, and **fails closed on an unknown name**.
- **Where seen**: `extension/src/headless/{cli,run,capabilities,wiki}.ts`, `docs/headless.md`.
- **Status**: in use, current. These exit codes are consumed by tehas; a change to them is
  a breaking external contract (tehas-standard v2 `contracts.md` treats a CLI's exit
  statuses and `--json` object as **external**, hence frozen-then-parallel-change).
  Confidence: high.

### The wiki page schema (`.tehas/wiki/`)

- **What**: front matter on every page but `log.md` — `title`, `sources` (paths the page
  draws on), `verified_at` (the commit) — plus `index.md` listing every page,
  `log.md` append-only, relative links only, no HTML.
- **Where seen**: `extension/src/headless/wiki.ts:83` states the contract to its child
  verbatim; `<out>/SCHEMA.md` is named as "the contract the child writes to" and its
  presence is a hard 40 if missing; the 28-line `.tehas/wiki/index.md` and the
  front-matter-only pages here are the same shape.
- **Status**: **in use, and these pages obey it.** One observation worth flagging: there
  is no `SCHEMA.md` in `.tehas/wiki/` in this repo, and none in the source tree either
  (`find . -name SCHEMA.md` → nothing). So the contract these pages follow is written in
  `wiki.ts`'s prompt and in this ticket's brief, not as a file. `pi-rukas-headless wiki`
  would exit 40 pointed at this directory. Whether `.tehas/wiki/SCHEMA.md` should exist is
  recorded in `unknowns.md`.

### Other committed schemas and data files

| File | Purpose | Status |
|---|---|---|
| `agents.json` | per-role tool/permission matrix; **gate file**, read by `build.sh` (`jq`) and assembled into the PM prompt | in use; never edited by a cycle |
| `manifests/*.manifest` (6) | ordered module list per role | in use |
| `extension/timing-allowlist.json` | shrink-only timing exemptions, `baseline_count: 32`, one dated measurement per entry, pinned by `test-verify-timing-allowlist.ts` | in use; growing it is a reviewer-refusable diff |
| `release-please-config.json` + `.release-please-manifest.json` | release type, tag shape, bump policy, last version | in use |
| `tehas.toml` | `[standard] url`/`version` pointer; the file's own comment says `[standard]` and `[platform]` are `scripts/architecture.py`'s "for now" — and that script is **absent** here | in use as a pointer; the ownership note is **unclear** (a script that owns the table does not exist in this tree) |
| `.devcontainer/devcontainer.json` | mounts, `containerEnv`, `remoteEnv` (provider key names, values never committed) | in use |
| `extension/bun.lock` | sole committed lockfile | in use |

### Prompt-layer "schema"

`agents-base/<role>.md` (6) + `modules/<category>/*.md` (21, in `core/`, `domains/`,
`integrations/`, `workflows/`) + `manifests/` assemble into
`dist/prompts/standard/<role>.md` (6 files, 36K–127K). The manifest is the schema of that
assembly: a module referenced by no manifest is dead text. `dist/` is gitignored, so
nothing there is a committed artefact. Status: in use.

## What is unclear

- Whether `.pi/work-state/` / `.pi/lean-state/` have any documented, versioned shape that
  another tool may read. They are gitignored per-clone state whose schema is implied by
  the writer modules; a reader outside those modules would be reverse-engineering.
- Whether `agents.json` counts as external under tehas-standard v2 (it configures agent
  behaviour, so it behaves like a setting) — recorded in `unknowns.md`.
