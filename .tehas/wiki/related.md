---
title: "Related repositories"
sources:
  - "README.md"
  - "extension/package.json"
  - "extension/bun.lock"
  - "docs/*.md"
  - ".github/workflows/publish-image.yml"
  - "tehas.toml"
verified_at: b403918a5359
---
# Related repositories

> Automatically generated and not verified. Generated 2026-12-01.

Other repositories this one depends on or works with. Nothing about the factory's own
repositories was changed; these are listed for the person to decide what is worth reading.

## Method

`rg -oN 'github.com/<owner>/<repo>'` over `extension/src`, `docs`, `README.md`,
`CONTRIBUTING.md` (owner/repo counts below), plus `ghcr.io/` and URL sweeps, plus reading
the README prerequisites table. **No git submodules** (`.gitmodules` absent), **no
`github:`/`git+` dependency URLs** (AGENTS.md §5 forbids them — they bypass the embargo),
and **no CI job checks out a second repository** (all four workflows check out this one
only).

## Repos it depends on to run

| Repo | Role | Where mentioned | Looks live? | Factory can read it? |
|---|---|---|---|---|
| **`randomm/vipune`** | prerequisite CLI — cross-session memory (Rust) | README table; `modules/core/vipune-*.md`; `extension/src/{vipune,memory-stats,memory-panel}.ts` | yes (its issue tracker is cited by the role prompts, e.g. `randomm/vipune#178`) | yes — public (`gh api repos/randomm/vipune` answers) |
| **`randomm/oo`** | prerequisite CLI — context-efficient wrapper for chatty CLIs; pinned floor `0.5.0` (`cargo install double-o --version 0.5.0`) | README; `agents.json` grants dozens of `oo *` command patterns | yes | yes |
| **`DeusData/codebase-memory-mcp`** | prerequisite MCP server — the code-search doctrine depends on it (~250 MB C binary) | README; `docs/mcp.md`; `install.sh` wires `codebase_memory` into `~/.pi/agent/mcp.json` | yes (its description: "Local code intelligence … CBM Lens, MCP tools, agent integrations") | yes |
| **`randomm/noni`** | **optional** prerequisite — decision ledger; installed from the pinned tag `v0.2.3` | README; AGENTS.md §10; `.pi/extensions/noni.ts` | yes ("Attachable product direction for any Git project") | yes |
| **`@earendil-works/pi-coding-agent` + `pi-tui`** (Pi; `pi.dev`) | the host this extends; npm packages, co-pinned `~1.4.0` | `extension/package.json`; `docs/pi-compatibility.md`; `README.md` links `pi.dev/docs/latest/quickstart` | yes | the npm package is the source of truth here; the upstream repo (pi-mono) is referenced by `AGENTS.md` §4's bump recipe (`gh api repos/badlogic/pi-mono/releases`) |
| **`trail-openers/pi-rukas`** itself | this repo — 97 of the ~100 `github.com/o/r` mentions are self-links | everywhere | n/a | n/a |
| **`googleapis/release-please`** | release tooling | `release-please-config.json`, `release-please.yml`, `CHANGELOG.md` | yes | yes |

## Repos it works alongside (tehas system)

| Repo | Role | Where mentioned | Looks live? | Notes for the person |
|---|---|---|---|---|
| **`tehas-app/tehas-standard`** | **the standard this repo follows** (`tehas.toml`: v2). Its `v2/coding.md` names R1–R10, `v2/architecture.md` A1–A6, `v2/contracts.md` C1…; it also owns `scripts/architecture.py` (the architecture test this repo does not have) | `tehas.toml`; `.tehas/README.md` → Standard; `AGENTS.md` §11's `tehas-standard` link | yes — 2 open issues (#45 "tehas metadata in `.tehas/`, and the standard owns the architecture check definitions", #47 "architecture.py: follow-ups from the review of #46") | **Highest-value read of the list.** #45 is about the very `.tehas/` directory this wiki lives in; the standard's `v2` has no plugin standard and `v3/` files exist on the `v2` ref. |
| **`tehas-app/tehas-billet`** | the reference stack for new web app projects (Native Browser, Effect on Node, SQLite, Rust) — the starting layout when a project has no code yet | `.tehas/wiki/log.md` is silent on it; named in this ticket's brief and by tehas onboarding | yes (`gh api` answers, default branch `main`) | Read it before writing any *first* build ticket here; it is what `tehas.toml` would be compared against for a greenfield repo. Not referenced anywhere in this tree, which is itself an observation. |
| **`trail-openers/nessie`** | a sibling factory project | `gh issue view 2750` opens "Relocated from trail-openers/nessie#1287 (closed there: the files this names live in this repository, not nessie; four nessie cycles hit the write fence …)" | unclear from this repo — never referenced in the tree | Worth a look: **misfiling between the factory's projects is a known, repeated failure** (four cycles wasted there). The pattern "issue relocated from nessie" appears in #2744's title too ("re-file of nessie#1263"). |
| **`randomm/pi-worktree`**, **`randomm/pi-permissions`** | mentioned twice each in source | found by the `github.com/o/r` sweep in `extension/src` | unclear | Likely earlier/parallel experiments by the same author; nothing in the tree says they are used. Candidate for someone's "is this still a thing?" |

## Registries and endpoints that are not repos

| Endpoint | Role | Where |
|---|---|---|
| `ghcr.io/trail-openers/pi-rukas` | the sandbox image; `:latest` pulled by `install.sh`, per-commit tags pruned weekly | `publish-image.yml`, `cleanup-images.yml`, `README.md` |
| `api.github.com` / `github.com` | forge API for all issue/PR/CI work | `forge-commands.ts`, every workflow badge |
| Pi's model providers (Anthropic, OpenAI, Groq, Google, DeepSeek, xAI, Mistral, OpenRouter, Cerebras, plus custom OpenAI-compatible endpoints) | the model calls, via Pi | `devcontainer.json` `remoteEnv`, `docs/custom-providers.md` |
| `docs.parallel.ai` / `parallel-cli`, `context7.com` | web research and library docs for `explore` | README, `modules/integrations/context7.md` |
| Hugging Face hub | vipune's embedding model, seeded in the image (`/opt/hf-cache-seed/`) | `Dockerfile`, `entrypoint.sh` |

## What was NOT found (checked, so its absence means something)

- No separate API repository: no OpenAPI/GraphQL/protobuf file and no service base URL in
  config — the only "APIs" here are the forge's and the model providers', both behind
  CLIs/Pi.
- No private registry, no `github:` install, no CI checkout of another repo, no submodule.
- No `CODEOWNERS` and no org-level bot config, so no cross-repo review routing exists.
- `tehas-billet` and `tehas-standard` are **not** mentioned in any workflow or config:
  nothing here enforces reading them, which is why the standard's artifacts
  (`architecture.py`, `architecture.toml`, `docs/architecture.md`) are missing without CI
  complaining. See `audit.md`.
