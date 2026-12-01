---
title: "Runtime"
sources:
  - ".devcontainer/Dockerfile"
  - ".devcontainer/devcontainer.json"
  - ".devcontainer/entrypoint.sh"
  - "bin/pi-rukas"
  - "bin/pi-rukas-headless"
  - "install.sh"
  - ".pi/verify-cmd"
  - ".pi/work.json"
  - "docs/sandbox.md"
  - "docs/configuration.md"
  - "README.md"
verified_at: b403918a5359
---
# Runtime

> Automatically generated and not verified. Generated 2026-12-01.

How a running copy is produced and what it needs. Nothing here was executed as a product
run: this dispatch only read files and ran the repository's own gates.

## What "running" means for this project

There is **no long-running service**. pi-rukas is an *extension loaded into a `pi`
process*, plus a headless CLI. So "what runs long" is: the parent `pi` session (the PM),
and any number of **child `pi` processes** the extension spawns
(`pi --mode rpc --no-extensions --session <transcript> --append-system-prompt <role.md>`).

- **No listening ports.** Nothing binds a socket. The child channel is Pi's `--mode rpc`
  **stdin** (JSON commands: `prompt`, `steer`, `abort`, `follow_up`, `get_state`), and the
  only other in-process IPC is the harness's own job-notify pipe. Sources: `README.md`
  → "How it works", `docs/headless.md`, `spawn.ts`/`child-forge-read-activation.ts`
  (`PI_ENSEMBLE_FORGE_READ_SOCKET` names a socket env, not a port). Status: in use.
  Confidence: high.
- **Processes it spawns**: `pi` (via `$PI_PI_BIN` / `PI_ENSEMBLE_PI_BIN`), `bun` (to run
  test files and `build.sh`), `git`, `gh`/`glab`, `vipune`, `oo`, `ctx7`, `parallel-cli`,
  `codebase-memory-mcp` (as an MCP server child of Pi), `jq`, `docker` (sibling containers
  on the host daemon). Source: README prerequisites table, `bin/pi-rukas`, `.git/config`
  MCP wiring. Status: in use.
- **No daemons, no Procfile, no systemd unit, no supervisord, no pm2, no Makefile, no
  compose file** — checked with `ls`/`find` at the root (all absent).

## How it is built and installed

| Step | Command | Source |
|---|---|---|
| Build prompts | `bun run build` → `build.sh standard` (needs `jq`) | root `package.json` |
| Install | `./install.sh` (`--build`, `--pull-only`) — preflight CLIs, build prompts, symlink `skill/*` → `~/.pi/agent/skills/`, install extension deps, register the extension with Pi, **pull `ghcr.io/trail-openers/pi-rukas:latest`** (falls back to a local build), symlink `bin/pi-rukas` → `~/.local/bin/` | `README.md` Quickstart, `install.sh` (413 lines), `install-preflight.sh` (296) |
| Sandbox image | `.devcontainer/Dockerfile` (ubuntu-24.04 devcontainer base + `tini` + setpriv drop root→vscode; ENTRYPOINT `/usr/bin/tini -s -- /usr/local/bin/pi-rukas-entrypoint`, CMD `pi`) built and pushed to GHCR by `.github/workflows/publish-image.yml` after a green main; pruned weekly by `cleanup-images.yml` (cron `17 3 * * 1`) | those files |
| Launch (recommended) | `pi-rukas` from any project root → Docker container, `PI_ENSEMBLE_SANDBOX_MODE=1` | `bin/pi-rukas` (495 lines), `docs/sandbox.md` |
| Launch (host/legacy) | plain `pi` — 3-tier permission system, interactive prompts | README |
| Headless | `pi-rukas-headless <verb>` (13-line wrapper) | `bin/pi-rukas-headless`, `docs/headless.md` |

**Docker is used two ways and neither runs a daemon inside the container**: the image is
built by CI (GHCR, per-arch, QEMU+buildx), and at runtime the **host docker socket is
bind-mounted** (`/var/run/docker.sock`) so docker-based MCP servers become sibling
containers on the host daemon. `PI_ENSEMBLE_NO_DOCKER_SOCKET=1` opts out;
`PI_ENSEMBLE_NO_SSH=1` likewise for SSH. Source: `Dockerfile` comment block,
`bin/pi-rukas` `build_mounts()`. Status: in use. **Note:** the audit-spine epic #2632
*requires* both opt-outs — today's default sandbox posture is refused by that design.

## Persistence: what survives across sessions

Bind-mounted from the host by `bin/pi-rukas` / `devcontainer.json` (and named volumes for
caches): `~/.vipune`, `~/.pi/agent/{ensemble-runs,sessions,review-state}`,
`~/.pi/agent/ensemble-models.json`, `~/.pi/agent/models.json` (ro),
`~/.pi/agent/mcp.json` (ro), `~/.config/gh` (ro), and private host alias dirs (ro).
Named volumes: `pi-ensemble-cache` (`~/.cache`), `-bun-cache`, `-cargo-cache`,
`-history` (`/commandhistory`). A missing host dir falls back to a named volume
(e.g. `pi-ensemble-vipune`). Source: `devcontainer.json` `mounts`, `bin/pi-rukas`
`build_mounts()`. Status: in use.

## Environment variables it reads (names only, never values)

- **Provider keys** forwarded into the container by `devcontainer.json` `remoteEnv` and,
  more broadly, by the `bin/pi-rukas` pattern-forwarding of any `*_API_KEY` / `*_LLM_KEY`:
  `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`, `GOOGLE_API_KEY`,
  `GEMINI_API_KEY`, `CEREBRAS_API_KEY`, `DEEPSEEK_API_KEY`, `XAI_API_KEY`,
  `MISTRAL_API_KEY`, `OPENROUTER_API_KEY`, `PARALLEL_API_KEY`,
  `TRAIL_OPENERS_LLM_KEY` (the one named explicitly in `bin/pi-rukas`).
- **Forge**: `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN`, `GITLAB_TOKEN`,
  `GITLAB_ACCESS_TOKEN`.
- **Its own knobs**: every `PI_ENSEMBLE_*` the build reads is enumerated mechanically by
  `pi-rukas-headless --capabilities` (`inputs`, from `extension/src/headless/inputs.ts`);
  `docs/configuration.md` is the human reference. Highest-traffic ones observed in
  `extension/src`: `PI_ENSEMBLE_ROLE` (11 sites), `PI_ENSEMBLE_SANDBOX_MODE`,
  `PI_ENSEMBLE_DISPATCH_CAPS`, `PI_ENSEMBLE_RUNS_DIR`, `PI_ENSEMBLE_QUIET_STATUS`,
  plus the verify-tier bounds (`PI_ENSEMBLE_VERIFY_{SUITE,FAST,SMOKE}_TIMEOUT_MS`,
  `PI_ENSEMBLE_VERIFY_TEST_JOBS`, `PI_ENSEMBLE_VERIFY_TIMING_CEILING_S`).
- **Third-party**: `VIPUNE_PROJECT`, `VIPUNE_DB_PATH` (read by this repo's stats reader)
  and `VIPUNE_DATABASE_PATH` (vipune's real variable — a noted trap in
  `reviewer-scratch-home.ts`), `PI_AGENT_DIR`, `PI_ENSEMBLE_PI_BIN`, `NONI_STATE_ROOT`,
  `HOME`/`USERPROFILE`/`TMPDIR`.
- **Secrets held by no file in this repo.** Only names are committed
  (`devcontainer.json`, README). Nothing in the tree holds a value.

## External services it depends on

| Service | Used for | Where |
|---|---|---|
| GitHub (or GitLab) via `gh`/`glab` | issues, PRs/MRs, CI checks, labels, merges — only through the forge CLI | `forge-commands.ts`, `work-driver-ci-verify.ts`, `merge-guard-*` |
| A model provider, via Pi | every agent turn | Pi's own config, `docs/custom-providers.md` |
| `ghcr.io/trail-openers/pi-rukas` | the sandbox image | `install.sh`, `publish-image.yml` |
| `codebase-memory-mcp` (local binary, MCP) | `mcp__codebase_memory__*` code search | README prerequisites, `install.sh` MCP wiring |
| `parallel-cli` (parallel.ai) | web search/fetch for `explore` | README |
| `ctx7` (context7.com) | current library docs | `modules/integrations/context7.md` |
| Hugging Face | vipune's embedding model, pre-seeded into the image (`/opt/hf-cache-seed/`) and copied by the entrypoint when the cache volume is empty | `Dockerfile`, `entrypoint.sh` |

No database, queue, or cache service. In-process "queues" are the async-job registry
(jobId → later `[ensemble:async]` report) and the `.pi/work.json`-driven step machine.

## Seed data, fixtures, and what a UAT/preview environment would need

**There is no seed data and no app to preview** — no UI, no server, no tenant state. The
closest analogue to a preview environment is: a **sandbox container that can run one
`/work` cycle end-to-end**, and the repository's own "can it prove itself" gate.

For tehas's previews, the honest reading is:

1. **A forge to talk to.** The gate requires GitHub (or GitLab) with `gh`/`glab`
   authenticated and `work.json`'s `autoMerge` understood. A preview with no forge cannot
   run `/work` at all; #2723 shows the shape of that failure ("forge-less … stops come
   back as crashed with no handoff body").
2. **A provisioned tree.** `git worktree add --detach` materialises tracked files only, so
   `.pi/worktree-setup` symlinks `node_modules/` and `extension/node_modules/` from the
   main checkout and **runs `bun run build` in the worktree** to make
   `dist/prompts/standard/` — `spawnSpecialist` reads `<worktree>/dist/prompts/standard/<role>.md`,
   so the offline suite dies with ENOENT without it. Idempotent; dies loudly on anything
   it did not create. Status: in use, load-bearing.
3. **The prerequisite CLIs** in the image (Dockerfile bakes `gh`, `glab`, node, bun,
   rustup, `pi`, `ctx7`, `vipune`, `double-o`/oo, `codebase-memory-mcp`,
   `parallel-cli`, `rg`, `fd`, `jq`, `tini`, `setpriv`) — because "the role prompts assume
   all of these are installed" (README).
4. **The model endpoint.** Any OpenAI-compatible endpoint works via
   `~/.pi/agent/models.json` (`docs/custom-providers.md`); the tehas industry's gateway
   and model are recorded in `.tehas/wiki/log.md` (`qwen3.8-flash-next`).
5. **Optional, but gates change behaviour when present**: `vipune` (the full tier runs
   `PI_ENSEMBLE_VIPUNE_REQUIRED=1 bun smoke-tests/test-vipune-capability.ts` and the
   memory-brief test, which **fail rather than skip** when the binary is absent),
   `noni` (`.pi/extensions/noni.ts` prints one line and the session continues without it),
   `codebase-memory-mcp` (the code-search doctrine depends on it), `oo` (bare-vs-`oo`
   parity is itself a smoke test).

## The verification contract (what "it runs" means here)

- Fast tier — `.pi/verify-cmd-fast`: typecheck + `bun run check`, bounded
  `.pi/verify-cmd-fast-timeout-ms` (600000).
- Suite tier — `.pi/verify-cmd`: the full offline smoke run, bounded
  `.pi/verify-timeout-ms` = **3600000** (60 min; the docs' default is 30 and the file says
  why: "the consolidated run shares the host with the cycle's other children").
- Full tier — `.pi/verify-cmd-full`: typecheck + lint + the two vipune-required tests +
  the offline suite with the 30 s per-file ceiling armed, dropping `-live.ts`.
- `.pi/verify-select` **presence** opts the repo into selected develop verify; its content
  is not read.
- `.pi/work.json` **overrides the full tier entirely**: "a `work.json` with no
  `verify.full` runs no full tier at all even where `.pi/verify-cmd` exists"
  (`docs/configuration.md`). This repo sets both, so both tiers live.
- CI (`ci.yml`) shards the offline suite 4 ways and gates on a single check,
  `quality-gate`, which needs every shard **and** `static-checks`; each shard rebuilds
  prompts itself because `dist/prompts/` is not shared between jobs.

## Unclear about a UAT environment

- Whether a preview should run the **lean** or **classic** driver by default
  (`TEHAS_DRIVER`, `tehas:classic`/`tehas:lean` labels exist; #2753 proposes removing
  lean's minute budgets, so the two drivers' budgets differ).
- Which forge a preview authenticates as, given `.pi/merge-authors` (present here,
  `randomm`/`janit`) vetoes merges by PR author while AGENTS.md grants agents merge
  authority — that conflict is open as #2655 and is exactly the kind of thing a preview
  inherits.
- How a preview provisions `~/.vipune` (per-clone memory means a preview that lacks the
  host store behaves differently from the developer's machine; the full tier *fails* when
  vipune is missing, so a preview must decide deliberately).
- Whether egress is meant to be restricted. v1 has **no egress firewall** (README
  explicitly: "the sandbox protects your filesystem but not your network";
  `docs/sandbox.md` lists it as "v1 does NOT include"), while #2158/#1729 are open epics
  to change that.
