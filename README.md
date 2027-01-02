# pi-rukas

<img align="right" width="220" src="assets/pirukas.png" alt="pirukas">

[![CI](https://github.com/trail-openers/pi-rukas/actions/workflows/ci.yml/badge.svg)](https://github.com/trail-openers/pi-rukas/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

## Why pi-rukas?

pirukas is Estonian for pie — golden yeast dough wrapped around savory fillings, from a Slavic root meaning feast. Split it after pi and you get the agent it's built on plus the dish it's named after.
Is it a backronym? Technically, Pie Is Ready — Users Keep Adding Steps. But honestly, rukas isn't a word. Stop trying to expand it. The pie is the meaning.

A multi-specialist orchestrator extension for [Pi](https://pi.dev) — the terminal AI coding agent. Spawns role-specialised child Pi processes in parallel, isolates them in git worktrees, runs a mandatory adversarial gate before commit (`/work`, `/do`), and gates merge on review evidence: the lean `/work` engine lands only a head whose proof-review certificate is clean and whose CI is green.

> **Status: 3.0.** The interfaces are stable within 3.x; a breaking change moves the major version. Run whatever Pi version you like — [docs/pi-compatibility.md](docs/pi-compatibility.md) carries the single maintained "last verified against" line (the version to fall back to if you hit trouble on a newer Pi) and the full list of version-claim sites.

## What you get

Seven slash commands, an orchestrator-shaped system prompt, and nine tools that drive parallel specialist agents:

| Command | What it does |
|---|---|
| `/start` | Initialises a project session — searches memory, indexes the codebase, gathers git/PR/CI state, reports readiness. |
| `/research <topic>` | Runs the compiled research spine (`start_research_driver`): memory inventory → parallel angle retrieval → **deterministic verification** (URL liveness; codebase claims grounded against the pinned commit) → a **dated artifact + provenance sidecar** under `outputs/` → a typed vipune row superseding the prior run. Tiers: `quick` / `standard` / `deep` / `adoption` (OSS decision memo). Zero verified findings writes an honest abstention, never a confident fabrication. |
| `/plan <description>` | Drafts a GitHub issue from your input — auto-classifies as bug/feature/epic/chore/spike, applies the right template, asks before creating. Runs as a compiled pipeline (`start_plan_driver`): a **deterministic pre-triage** rejects a too-thin descriptor before any dispatch; typed context blocks and an "EXACTLY N sub-issues" pin thread into the epic decomposition; the drafted body passes **deterministic validation** before any LLM review; the adversarial gap gate runs for bug/feature/epic (validation is the chore/spike gate); bodies are budgeted to the forge's 65,536-char limit — compacted deterministically or halted with a per-section size breakdown. For an automated filer it also takes `labels` (checked against the repo, never auto-created, applied inside the single create call) and `provenance` (an italic attribution line and an HTML-comment marker, both appended by code), and returns the filed `issueNumber` alongside the url. |
| `/work <issue#>` | Runs one issue through the **lean engine** (`ready → direct → publish → review → ci → land`; `/work-lean` is the same verb). The issue's `pi-spec v1` block is the contract: one developer attempt is judged by a proof review of its head, and a clean certificate gates landing (`PI_ENSEMBLE_LEAN_DIRECT_LAND=1`). Merge authority, in order: the headless `--merge` (or `PI_ENSEMBLE_LEAN_MERGE`), `.pi/work.json` `autoMerge`, then the project's `AGENTS.md`, where a no from any source asked wins and an unreadable source refuses; nothing lands unless `PI_ENSEMBLE_LEAN_DIRECT_LAND=1`. Guide: [docs/lean.md](docs/lean.md). |
| `/do <description>` | Free-form orchestration counterpart to `/work` — no GitHub issue required. PM-driven, with no compiled driver or state file: the PM runs `dispatch_specialist`, `adversarial_loop` and `dispatch_lens_review` itself. Use when you want to act on findings from a `/review` you just ran, fix something small without filing an issue, or work on a community-submitted PR. |
| `/review [#PR \| path \| latest N]` | On-demand six-pass code review of a PR, file, directory, or the latest N PRs. Returns a deduplicated, precedence-merged verdict (APPROVED / ISSUES_FOUND / CRITICAL_ISSUES_FOUND). |
| `/audit [<path> \| "full"]` | Standards-first repo/path audit. Derives expectations from docs/config/CI/memory/examples, then reports misalignments across bugs, dead code, style drift, architecture drift, and quality-gate gaps. |

Plus utility commands: `/ensemble-model` (per-role subagent model picker), `/runs` (browse subagent transcripts), `/ensemble-debug` (show resolved configuration), `/pi-rukas-version` (show pi-rukas build identity, install root, and running Pi version), `/work-status` (live `/work` cycle status; postmortem layout in a terminal state). The lean engine guide is [docs/lean.md](docs/lean.md); `/work-lean` is the same verb as `/work`. A **privacy guard** is on by default for public repositories: it refuses a publish that names a private host, an internal address or a personal path. To add your own private terms, see [docs/troubleshooting.md](docs/troubleshooting.md) → "Public repository hygiene".

## When to use which command

- **`/start`** — beginning of a session: load context, check state. Reads only.
- **`/research <topic>`** — investigate a topic (web + codebase + memory); deterministic verification, dated artifact + provenance under `outputs/`.
- **`/plan <description>`** — draft a GitHub issue. No memory writes.
- **`/work <issue#>`** — execute an issue end-to-end through the lean engine (attempt → proof review → CI → merge) on a feature branch. Subagents may write to memory.
- **`/do <description>`** — free-form work without an issue. Subagents may write to memory.
- **`/review`** — evaluate code against the six universal quality lenses; does not write to memory.
- **`/audit`** — audit a repo or path against its own intended standards; sparse, durable stores only.

**Quick rule of thumb**: learn → `/research`; fix with an issue → `/work <issue#>`; fix free-form → `/do <description>`; check code quality → `/review`; assess overall health → `/audit`.

## Prerequisites

Required CLIs on `$PATH`. The role prompts assume all of these are installed — without them, the agents fail at runtime.

| Tool | Purpose |
|---|---|
| [Pi](https://pi.dev) | The terminal coding agent this extends. |
| [`bun`](https://bun.com) | Runtime for the extension (loads TS via `jiti`). |
| `git` ≥ 2.20 | Worktrees, branches, diffs. |
| Forge CLI (`gh` / `glab`) | Forge issue / PR / CI ops — `gh` for GitHub, `glab` for GitLab. Install at least one; both is fine. |
| [`vipune`](https://github.com/randomm/vipune) | Cross-session memory (fact + observation patterns). All agents call this. (Cargo from source.) |
| [`codebase-memory-mcp`](https://github.com/DeusData/codebase-memory-mcp) | Knowledge-graph code indexer exposed as MCP — powers `mcp__codebase_memory__search_code` / `mcp__codebase_memory__trace_path` / `mcp__codebase_memory__detect_changes` / `mcp__codebase_memory__get_architecture`. (curl-to-bash install.) |
| [`oo`](https://github.com/randomm/oo) | Context-efficient wrapper for chatty CLIs (git, gh). (Cargo from source. Pinned to floor `0.5.0`.) |
| `jq` | Used by `build.sh` to assemble the capability matrix into the PM prompt. |
| [`parallel-cli`](https://docs.parallel.ai/cli/overview) | Web search / fetch / deep research for the `explore` role. (Homebrew tap.) |
| [`ctx7`](https://context7.com) | Current third-party library documentation. `ctx7 library <name>` → `ctx7 docs <id> <query>`. Free tier works without login. |
| [`noni`](https://github.com/randomm/noni) | **Optional.** Decision-ledger CLI that the project hook `.pi/extensions/noni.ts` and AGENTS.md §10 call. Needs `uv`; install with `uv tool install .` from a checkout of the tagged release `v0.2.3`; without it the hook prints one line and the session continues. |

### Supply-chain setup (recommended one-time before installing)

Recent supply-chain attacks (compromised maintainer publishes a malicious version, caught and yanked within hours) make a release-age embargo worth setting up **once, globally**:

```bash
# npm — applies to all `npm install -g …` from now on
npm config set min-release-age 4                                  # requires npm ≥ 11.10.0
# bun: project-local bunfig.toml already sets minimumReleaseAge = 345600 in THIS repo
```

With the embargo, the install commands below refuse any version published in the last 4 days — the most common attack window. We also recommend `--ignore-scripts` on every npm install (Pi's [own quickstart](https://pi.dev/docs/latest/quickstart) recommends it) to disable postinstall hooks — another common supply-chain vector.

### Install commands

Copy-pasteable. All installs use the latest version your package manager allows (with the embargo above, "latest" means ≥4 days old).

```bash
# Pi (per https://pi.dev/docs/latest/quickstart)
npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.0.0

# bun (≥ 1.2.20)
curl -fsSL https://bun.com/install | bash

# git, jq — your OS package manager; the forge CLI (gh and/or glab) the same way
brew install git jq gh                                                # macOS (gh)
# sudo apt install git jq gh                                          # Debian/Ubuntu (gh)
# glab — GitLab forge CLI: brew install --no-quarantine glab (macOS); see
# https://gitlab.com/gitlab-org/cli for the Linux one-liner.

# vipune, oo — cargo from source (Rust toolchain required)
cargo install vipune && cargo install double-o --version 0.5.0

# codebase-memory-mcp (REQUIRED — pi-rukas's code-search doctrine depends on it)
curl -fsSL https://raw.githubusercontent.com/DeusData/codebase-memory-mcp/main/install.sh | bash
# Installs the C binary at ~/.local/bin/codebase-memory-mcp (~250 MB);
# configure it in Pi's native MCP config (see "After install" below).

# parallel-cli
brew install parallel-web/tap/parallel-cli
parallel-cli login

# ctx7
npm install -g --ignore-scripts ctx7

# noni — optional; installed from the pinned release tag v0.2.3
git clone --branch v0.2.3 --depth 1 https://github.com/randomm/noni.git && (cd noni && uv tool install .)
```

After install:

- `vipune version` once to initialise `~/.vipune/`.
- Add the `codebase_memory` server to `~/.pi/agent/mcp.json` as described in [docs/mcp.md](docs/mcp.md), then verify after `pi` restarts with `/mcp` — it should list `codebase_memory` with its 7 direct tools (`search_code`, `search_graph`, `trace_path`, `detect_changes`, `get_code_snippet`, `get_architecture`, `query_graph`).
- One-shot index every project the first time pi opens there — ask Pi to run `index_repository` on the project root (it is granted to the PM role); `/start` does this on first use. The file watcher keeps the index current. Indexed data lives in `~/.cache/codebase-memory-mcp/`.

**Platform.** Supported: macOS and Linux. Native Windows is unsupported (every entrypoint is a bash script, and the sandbox bind-mounts the project at its host absolute path). WSL2 is **expected to work but untested**; sandbox mode additionally needs Docker. Bun ≥ 1.2.20 and Node ≥ 22 (Pi's own requirement) are assumed. You can also defer `ctx7` entirely — the `explore` role tries to call it but everything else works without it.

## Quickstart

```bash
pi install git:github.com/trail-openers/pi-rukas   # install; builds role prompts via postinstall
pi update --extensions                              # update
```

`pi install` runs `postinstall`: it builds the role prompts and installs the extension's deps with bun (bun must be on `PATH`, as the headless CLI needs it too). Upgrading from the symlink install: remove `~/.pi/agent/extensions/pi-rukas`, or Pi loads the extension twice.

Verify: start `pi` in any project and run `/ensemble-debug`. Optional, sandbox only:

- Sandbox image and launcher: `docker pull ghcr.io/trail-openers/pi-rukas:latest` (or `docker build -t ghcr.io/trail-openers/pi-rukas:latest .devcontainer/` from a clone), then `ln -s ~/.pi/agent/git/github.com/trail-openers/pi-rukas/bin/pi-rukas ~/.local/bin/pi-rukas`.
- Retry settings in `~/.pi/agent/settings.json`: `retry.provider.timeoutMs` 600000, `retry.provider.maxRetries` 3, `httpIdleTimeoutMs` 300000 ([docs/configuration.md](docs/configuration.md)).

## Sandboxed mode (recommended)

`pi-rukas` launches Pi inside a Docker container where the container fence IS the trust boundary — no per-call permission prompts. Host state that should survive across sessions is bind-mounted in; container-local caches use named volumes. This is the recommended mode; host-mode `pi` remains available without Docker.

Note: the container has unrestricted network egress for v1 — the sandbox protects your filesystem but not your network. Full detail — the bind-mount table, `pi-rukas` wrapper subcommands, cross-mode persistence, session resume, private host aliases, drag-and-drop images, and the docker-socket / SSH trade-off — lives in [docs/sandbox.md](docs/sandbox.md).

## How it works

The parent `pi` you launch becomes the **project manager (PM)** — when you fire a registered slash command, the extension injects PM doctrine into the system prompt for that turn (one-shot, no global bleed), and the PM runs the workflow body and dispatches specialists. Each **specialist** is a child `pi` process spawned with `pi --mode rpc --no-extensions --session <transcript> --append-system-prompt <role.md>`; `--mode rpc` keeps stdin open for JSON command injection — the initial prompt arrives as a `{ type: "prompt", message }` RPC command, and the same channel carries mid-flight `{ type: "steer", message }` injections from `dispatch_steer`. Six roles ship (`project-manager`, `developer`, `ops`, `explore`, `adversarial-developer`, `code-review-specialist`), each with its own system prompt assembled from `agents-base/`, `modules/`, and `manifests/` via `build.sh`.

Tools (all async via push-callback — tools return a `{ jobId }` immediately; the final report arrives later as an `[ensemble:async]` user message):

| Tool | Purpose |
|---|---|
| `dispatch_specialist` | Spawn exactly ONE specialist (developer / ops / explore / adversarial-developer / code-review-specialist). |
| `dispatch_parallel` | Fan out 2-10 specialists in parallel; ONE consolidated report arrives when all complete. |
| `adversarial_loop` | Encapsulated 3-round review-then-fix gate: takes the developer's diff, runs an adversarial review, spawns a fresh developer to address any findings, re-reviews (diff re-read before each round). The mandatory gate before any commit — only `CRITICAL_ISSUES_FOUND` blocks when the rounds run out; non-blocking findings are carried into the PR body and the six-pass review instead of killing the cycle. |
| `dispatch_lens_review` | Six-pass code review — six children, each pinned to its lens skill. Findings come back as schema-validated `report_finding` tool calls, deduped by `(path, line, title)`, precedence-merged into a verdict. |
| `dispatch_status` | List in-flight async jobs (jobId, role, elapsed). Metadata only — never transcript content. |
| `dispatch_kill <jobId>` | Abort a running subagent or batch. |
| `dispatch_peek <jobId>` | Bounded, read-only introspection of a running subagent — last assistant text + last tool call ([#21](https://github.com/trail-openers/pi-rukas/issues/21)). |
| `dispatch_steer <jobId> <message>` | Inject a mid-flight steer into a running subagent via Pi's `--mode rpc` stdin channel — for exceptional rescue only (long-elapsed, stuck-looking) ([#152](https://github.com/trail-openers/pi-rukas/issues/152)). |
| `start_work_driver <issue>` | Start the lean `/work` engine for one issue — the same engine the `/work` slash command runs (`ready → direct → publish → review → ci → land`), through the same entry, with its state file at `.pi/lean-state/<issue>.json` and its per-issue lock. Returns immediately; merge authority is operator-only and has no parameter here, and the land step reads the `autoMerge` setting of the work config at the run's base ([#408](https://github.com/trail-openers/pi-rukas/issues/408)). `start_lean_driver <issue>` is its sibling, taking the run's own arguments (`specIntake`, `timeoutMinutes`). |
| `load_workflow_doctrine <name>` | Return a workflow command's full instructions (`research`, `plan`, `review`, `audit`, `start`, `do`) as tool output, so PM can run one without the user typing the slash command. `/work` is deliberately excluded — it is a compiled driver, not prose. |

### Required report outputs

`dispatch_specialist`, each `dispatch_parallel` member, and the lean developer step accept an optional `requiredOutputs` list. A child-claimed item must appear as a non-empty top-level `## <name>` section; the harness checks labels and presence, not whether the claims are true. Object items with `verify: "changed-files"` or `verify: "line-count"` are instead derived by the harness from git or a file read, and a mismatch fails the dispatch. The lean verb accepts the same list as `--required-outputs <json>`. The deleted classic driver has no additional declaration path.

**Headless clients (`pi --mode rpc`).** A PM turn that ends after dispatching is not the end of the work: the report arrives later and starts a new run. To tell the two apart, read the `pi-rukas-jobs` status: an `extension_ui_request` with `method: "setStatus"`, `statusKey: "pi-rukas-jobs"`, and `statusText` set to the number of PM-owed reports as a decimal string (Pi's wire fields, per its `docs/rpc-extension-ui.md`). It is sent on RPC attach (as `"0"`) and whenever the number changes: a job or batch starts, its report is handed to Pi (success, failure or kill), or the session shuts down. `"0"` means the last report was handed to Pi (the PM's session), not that the PM has read it. A batch whose report could not be built still hands Pi a failure report that names the batch, before the count drops to `"0"`. A `setStatus` with no `statusText` clears the entry; this extension never sends one, and before any update arrives the count is 0. A `dispatch_parallel` batch counts once (one report); the `/work` driver's own children never count (they report to the driver, and `start_work_driver` itself does). RPC mode only.

Per-child transcripts are saved to `~/.pi/agent/ensemble-runs/<date>/<runId>-<role>[-<tag>].json` — replay with `pi --session <path>` or browse via `/runs`. The user inspects these; orchestrating agents do NOT read them (the dispatch tool's report is the bounded summary by design). The live dispatch deck renders one row per RUNNING subagent below the editor (updated every second); **roster mode (#834)** lets you navigate rows from an empty editor with `↓`/`↑`/`j`/`k`; `Enter` opens the **live view (#839)** — the child's recent activity (assistant text, tool calls, results) updating as events arrive — with `s` to steer and `Esc` to close (no-buffer rows open the steer prompt directly). Finished runs are browsed via `/runs`. Opt out: `PI_ENSEMBLE_QUIET_STATUS=1`; batch-header row cap: `PI_ENSEMBLE_DECK_MAX_ROWS` (default 20 — per-job rows render in full). Full key reference: [docs/configuration.md](docs/configuration.md#environment-variables).

## Configuring subagent models

You probably want a smarter model for the PM and a faster one for the specialists. The main agent (the `pi` you launch) is configured via Pi's own `--model` flag or settings. Subagent model choice is **user-authority-only** — the orchestrating agent cannot route a dispatch to a different provider on its own (jurisdiction routing is a data-residency / compliance decision, not an agent concern; [#92](https://github.com/trail-openers/pi-rukas/issues/92)). Resolution order:

1. For a code-review lens child only: `PI_ENSEMBLE_MODEL_LENS_<LENS>` env var, optionally paired with `PI_ENSEMBLE_PROVIDER_LENS_<LENS>` (the six lenses all run as `code-review-specialist`, so this is how they get different models)
2. `/ensemble-model` per-role choice (saved to `~/.pi/agent/ensemble-models.json`)
3. `/ensemble-model` all-subagents default (same file)
4. `PI_ENSEMBLE_MODEL_<ROLE>` env var, optionally paired with `PI_ENSEMBLE_PROVIDER_<ROLE>` for custom OpenAI-compatible providers
5. `PI_ENSEMBLE_SUBAGENT_MODEL` env var (global fallback), optionally paired with `PI_ENSEMBLE_SUBAGENT_PROVIDER`
6. Pi default (lowest)

Run `/ensemble-model` inside Pi to pick interactively from your authenticated provider catalog; add new built-in providers via Pi's `/login` and `pi-rukas` picks them up automatically. A custom OpenAI-compatible provider (self-hosted vLLM, an internal endpoint, any OpenAI Chat-Completions-compatible API) is a one-time registration in `~/.pi/agent/models.json` — see [docs/custom-providers.md](docs/custom-providers.md).

MCP servers are configured natively — Pi 1.0.0 ships built-in MCP that reads `~/.pi/agent/mcp.json` (user-level) and `.pi/mcp.json` (project-level, after trust); there is no bridge extension to install or forward, and subagents get it via the `-e builtin:mcp` flag. pi-rukas gates access per role through the `mcp__<server>__<tool>` names in `agents.json`. Full walkthrough: [docs/mcp.md](docs/mcp.md). All configuration — file and path locations plus the full `PI_ENSEMBLE_*` environment variable reference (main, outcome-verification, and sandbox-mode tables) — lives in [docs/configuration.md](docs/configuration.md). All optional; defaults are reasonable for typical use.

## Customising the role prompts

The 28 modules under `modules/` (vipune memory patterns, output standards, async-task discipline, workflows, etc.) compose into per-role system prompts via `manifests/<role>.manifest`. To change behaviour for a role: edit the module (e.g. `modules/core/vipune-baseline.md`) or add a new one referenced in a manifest, run `bun run build` from the repo root, and re-launch Pi — children pick up the new prompts on next spawn. `pi-prompts/*.md` (slash-command bodies) are read at runtime — no rebuild needed.

## Caveats

- **Three permission modes.** **Sandbox** (recommended): container fence IS the trust boundary; no per-call gating. **Interactive host**: also no per-call gating by default — the agent runs as your UID with the same FS / network / creds as you, so per-call prompts at runtime volumes are theatre. **Headless** (`pi -p`) or **`PI_ENSEMBLE_STRICT_PERMISSIONS=1`**: 3-tier allow/deny/ask policy applies (`agents.json` + per-host and per-project overlays); headless hard-denies on ask. Use sandbox for confined execution, interactive host when you trust the agent, headless or strict-opt-in for automation / paranoia.
- **Cost.** Six-pass review on a typical PR is roughly 6 × ~2K tokens output per child plus context — order of `$0.02–$0.10` per cycle on an economical provider tier, more on a premium one.
- **Worktrees are git CLI calls.** Will be migrated to the safer [`pi-worktree`](https://github.com/randomm/pi-worktree) plugin when its programmatic API stabilises.
- **Smoke tests** live in `extension/smoke-tests/`; `*-live.ts` files spawn real Pi children (a few cents per run), CI runs the offline ones.
- **Pi compatibility**: see [docs/pi-compatibility.md](docs/pi-compatibility.md) for the single maintained "last verified against" line, the non-normative dev pins in `extension/package.json`, and the bump procedure.
- **Noni**: the optional decision-ledger CLI (see Prerequisites) is what holds this project's direction; a clone with no state root simply shows no brief.

## Security

How to report a vulnerability (GitHub's private vulnerability reporting), what's in and out of scope, the acknowledgement window, and the honest trust model: [SECURITY.md](SECURITY.md).

## Acknowledgements

- [Pi](https://pi.dev) (`@earendil-works/pi-coding-agent`) by Mario Zechner — the terminal coding agent this extends. The modular prompt architecture, vipune doctrine, and six-lens code-review pattern originated in an [opencode](https://opencode.ai) configuration project. Sibling Pi extensions [`pi-worktree`](https://github.com/randomm/pi-worktree) and [`pi-permissions`](https://github.com/randomm/pi-permissions) are planned integration points for safer worktrees and per-role tool allowlists, and [`noni`](https://github.com/randomm/noni) is the decision-ledger CLI behind the project hook and AGENTS.md §10.

## License

Apache 2.0. See [LICENSE](LICENSE).
