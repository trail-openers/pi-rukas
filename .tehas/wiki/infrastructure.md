---
title: "Infrastructure"
sources:
  - ".devcontainer/Dockerfile"
  - ".devcontainer/entrypoint.sh"
  - ".devcontainer/devcontainer.json"
  - ".github/workflows/ci.yml"
  - ".github/workflows/release-please.yml"
  - ".github/workflows/publish-image.yml"
  - ".github/workflows/cleanup-images.yml"
  - ".github/dependabot.yml"
  - "bin/pi-rukas"
  - "install.sh"
  - "docs/sandbox.md"
verified_at: b403918a5359
---
# Infrastructure

> Automatically generated and not verified. Generated 2026-12-01.

Where and how this runs, from the four CI workflows, the sandbox image and the launch
wrappers. There is **no cloud infrastructure**: no Terraform, Kubernetes, Helm, Fly,
Vercel, Netlify or serverless config anywhere (checked with `find`/`ls`), no `.env.example`,
no compose file. The deployables are a **Docker image** and an **npm-shaped Pi package**.

## CI — four workflows

| File | Trigger | What it does | Status |
|---|---|---|---|
| `ci.yml` (`name: CI`) | `push` to `main`, `pull_request`; `concurrency` `cancel-in-progress: true`; top-level `permissions: contents: read` | `static-checks` (bun 1.3.13 exact, `jq` installed, `bun run build`, `bun install --frozen-lockfile`, `bunx tsc --noEmit`, `bun run check`) and 4 sharded `smoke` jobs (`matrix.shard`, each rebuilding prompts itself because `dist/prompts/` is not shared between jobs), joined by **`quality-gate`** — the single check the land gate and `publish-image.yml` look at | in use; the single required-check name is deliberately preserved from the one-job era (issue #2425 / epic #2424) |
| `release-please.yml` | `push` to main | one step: `googleapis/release-please-action@v4`; releases cut from main again since #2702; uses a `RELEASE_PAT` (a `GITHUB_TOKEN` PR triggers no workflows and would merge with zero CI runs) | in use |
| `publish-image.yml` (`name: publish-image`) | **`workflow_run`** (after CI on main) | resolve the commit and **skip if main has moved on**; QEMU + buildx; login to GHCR; build & push per-arch | in use |
| `cleanup-images.yml` | cron `17 3 * * 1` (Mondays) + `workflow_dispatch` with a `dry-run` input | prune old per-commit images via `dataaxiom/ghcr-cleanup-action@d52806a…` (pinned to a SHA, not a tag) | in use |

**Two CI details worth knowing before you touch a workflow:**
1. `bunx` in `ci.yml`'s Type-check step is **deliberate and is what keeps that file in
   `test-verify-cmd-no-bare-bunx.ts`'s `EXEMPT_FILES` alive** — the runner always has the
   alias, unlike the driver's command tiers, which must name the compiler by path.
   (ci.yml comment; the same rule in `.pi/verify-cmd`'s header.)
2. `.github/` is a **gate file**: a cycle that changes it halts unless an operator admits
   the path (`--allow-protected`), and a PR that changes it is merged by the operator.

## Dependabot

`.github/dependabot.yml` configures **`github-actions` only**, weekly, labelled `ci`,
prefix `ci(deps)`. npm/bun are deliberately absent: Dependabot does not regenerate
`extension/bun.lock`, so every npm PR it opens fails CI on `bun install --frozen-lockfile`
(#329); `extension/` dependencies are bumped by hand with the lockfile in the same commit.
The 4-day embargo still applies at install time regardless of how a bump arrives.
Status: in use. Historical note: an earlier commit enabled npm coverage
(`fix(security): enable Dependabot for npm + github-actions`) and it was withdrawn — the
`npm` label survives on 4 open issues from the publishing cluster.

## The sandbox image

`.devcontainer/Dockerfile` (from `mcr.microsoft.com/devcontainers/base:ubuntu-24.04`,
`syntax=docker/dockerfile:1.6`):

- **Layer order is a cost decision** (AGENTS.md §2 Path D): anything after the repo `COPY`
  rebuilds per architecture on every merge, so steps that do not read the checkout go above
  it. Read this before adding a `RUN`.
- System packages: `git jq tree less unzip xz-utils build-essential pkg-config libssl-dev
  python3 python3-pip sudo ripgrep fd-find docker-compose-v2 util-linux tini`.
  `fd-find` installs as `fdfind` and is symlinked to `fd` so Pi finds it.
- **Docker is CLI-only, extracted from the `docker.io` deb**, because Ubuntu ships no
  CLI-only package and `docker.io` hard-depends on containerd/iptables/dockerd (~0.3 GB of
  binaries this container never runs). Consequence, gated: **the `docker.io` package name
  must not reappear in an apt list** — `test-dockerfile-pins.ts` enforces it.
- Bakes the CLIs the role prompts assume on `$PATH`: `gh`, `glab`, node, bun, rustup, `pi`,
  `ctx7`, `vipune`, `double-o`/oo, `codebase-memory-mcp`, `parallel-cli`
  (Dockerfile RUN lines; also listed in README).
- Pre-seeds Hugging Face's embedding model into `/opt/hf-cache-seed/`;
  `entrypoint.sh` copies it into the cache volume on first boot **because Docker only
  populates a volume on first attach**, so a volume from an earlier build stays empty —
  without the copy the first offline `vipune search` fails with "Failed to download
  embedding model". Then asserts the files vipune opens.
- `ENTRYPOINT ["/usr/bin/tini","-s","--","/usr/local/bin/pi-rukas-entrypoint"]`,
  `CMD ["pi"]`. The entrypoint runs a short root phase (relax host docker socket perms) and
  drops to `vscode` with `setpriv` — **not sudo**, because Debian's `secure_path` would
  strip `/usr/local/cargo/bin` from PATH — and re-execs itself as `vscode` so all boot logic
  stays in one file.
- `PI_ENSEMBLE_SANDBOX_MODE=1` is set in `devcontainer.json` `containerEnv`: inside the
  container, per-call permission gating is off and **the container fence is the trust
  boundary**. `HISTFILE=/commandhistory/.bash_history`.

**Security posture, stated in the repo rather than assumed**: v1 has **no egress firewall**
(`devcontainer.json` `//3`: "the container can reach any network"; `docs/sandbox.md` lists
egress filtering under "v1 does NOT include"), and `docs/sandbox.md` says plainly that the
default sandbox does not contain a prompt-injected subagent. `sandbox-fs-guard.ts`
canonicalises path arguments and rejects ones leaving `/workspace` (the reference
devcontainer had a symlink-traversal escape, CVE-2026-39861). Host docker socket and SSH
agent are forwarded **by default** (`PI_ENSEMBLE_NO_DOCKER_SOCKET=1` /
`PI_ENSEMBLE_NO_SSH=1` to opt out), so the container's blast radius includes the host
daemon — the repo says so itself: "the sandbox is the path for confined execution, and it
is transparent to host capabilities by default… Confine with it; don't trust it as a fence"
(AGENTS.md §3). Epic #1729 ("Level-2 cage… default-deny egress outside the container, no
long-lived secrets inside") is open, and audit-spine epic #2632 *requires* both opt-outs.

## Deploy / publish surface

| Artifact | How it is produced | Where |
|---|---|---|
| `ghcr.io/trail-openers/pi-rukas:latest` (+ per-commit tags) | `publish-image.yml` after green CI on main; `install.sh` pulls it, falling back to a local build | `.github/workflows/publish-image.yml`, `install.sh` |
| Role prompts | `bun run build` → `dist/prompts/standard/*.md`, gitignored, regenerated at install time and in every CI job | `build.sh` (487 lines), `install.sh` |
| Skills | `install.sh` symlinks `skill/*` → `~/.pi/agent/skills/` — a local `ln -sfn` loop, **no network fetch**; every skill in `skill/` got there by a human vetting it (`docs/skill-vetting.md` vendoring checklist: provenance + commit SHA, licence, prompt-injection review of every file, frontmatter `name` == directory name, enforced by `test-skill-name-surface.ts`) | `install.sh`, `docs/skill-vetting.md` |
| Pi package | **not yet published** — #2525–#2529 are open ("make the repo root a publishable Pi package", "declare Pi host-provided packages as peers", "publish the package to npm from release-please", "cover the install.sh steps that `pi install` does not run") | open issues |
| `pi-rukas` wrapper | symlinked to `~/.local/bin/` by `install.sh` | `bin/pi-rukas` (495 lines) |

No deployment environment, no hosting, no runtime service to keep alive. The only "production"
is the image others pull.

## What a person operating this needs to provision

1. Docker (for the recommended sandbox mode) and a host that can forward the docker socket
   or opt out deliberately.
2. Forge auth (`gh auth login`, or bind-mounted `~/.config/gh`).
3. Model credentials (`ANTHROPIC_API_KEY` and friends forwarded by `bin/pi-rukas`'s
   pattern forwarding; custom endpoints registered once in `~/.pi/agent/models.json`).
4. The prerequisite CLIs — the image has them; a host install does not, and
   `install-preflight.sh` (296 lines) exists to name what is missing.
5. Optional but consequential: `vipune` (the full verify tier **fails rather than skips**
   without it), `codebase-memory-mcp` (the code-search doctrine depends on it), `oo`,
   `ctx7`, `parallel-cli`, `noni` (+`uv`) for the decision ledger.
6. A project-level `.pi/` for the project being driven (here: `verify-cmd`, `verify-cmd-fast`,
   `verify-cmd-full`, `verify-select`, `work.json`, `worktree-setup`, `merge-authors`,
   the timeout files, `extensions/noni.ts`). `.pi/` is protected; an unattended cycle cannot
   rewrite its budgets or config.
