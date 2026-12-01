---
title: "Stack"
sources:
  - "package.json"
  - "extension/package.json"
  - "extension/bun.lock"
  - "extension/bunfig.toml"
  - "extension/.npmrc"
  - "extension/biome.json"
  - "extension/tsconfig.json"
  - ".devcontainer/Dockerfile"
  - ".github/workflows/ci.yml"
  - "README.md"
  - "tehas.toml"
verified_at: b403918a5359
---
# Stack

> Automatically generated and not verified. Generated 2026-12-01.

Technologies with their status: in use, unclear, looks stale, or historical. Each row
names where it was seen.

## The stack, in one line

TypeScript (strict, ESM) on **bun**, loaded by Pi through `jiti`, with **biome** for
lint+format, TypeScript's own `tsc` for typecheck, ~1,750 `bun`-run smoke tests as the
test body, and a Docker devcontainer as the recommended runtime. Source: the files above.
Confidence: high.

## Languages and runtime

| Item | Version / shape | Where seen | Status |
|---|---|---|---|
| TypeScript | `^5.4.0` pinned, **5.9.3** installed | `extension/package.json`, `extension/node_modules/.bin/biome`-adjacent install | in use |
| TS compiler options | `target ES2022`, `module ESNext`, `moduleResolution bundler`, `strict`, `noUncheckedIndexedAccess`, `isolatedModules`, `noEmit`, `allowImportingTsExtensions` | `extension/tsconfig.json` | in use |
| bun | `>=1.2.20` required (`engines`); **1.4.5** here; **1.3.13** pinned in CI | `extension/package.json`, `ci.yml` `setup-bun@v2` `bun-version: 1.3.13` | in use; note the CI pin is deliberately exact — `latest` broke CI once (ci.yml comment) |
| Node | v26.13.1 in this container; the gate invokes the compiler **by path**, `node node_modules/typescript/bin/tsc` | `.pi/verify-cmd`, `.pi/verify-cmd-fast` | in use; the by-path form is load-bearing (a `bun x tsc` once resolved a global TS 7 and reported a false green) |
| TypeScript (JS flavour) | the log's stack line said "JavaScript/TypeScript" | `.tehas/wiki/log.md` | in use; the code is TypeScript throughout (`extension/src`: 1,416 `.ts`, 284,163 lines) |
| Bash | 25 `.sh` files + extensionless executables (`bin/pi-rukas`, 495 lines; `bin/pi-rukas-headless`, 13; `install.sh`, 413; `build.sh`, 487) | `find`/`wc -l` | in use; every entrypoint is bash, so Windows native is unsupported (README → Platform) |
| Rust | not a project language | `vipune`, `oo` are cargo-installed prerequisites (README) | historical/external — Rust is a prerequisite path, not this codebase |

## Frameworks and libraries

| Item | Version | Where seen | Status |
|---|---|---|---|
| Pi (the agent this extends) | devDependency `@earendil-works/pi-coding-agent ~1.4.0`, co-pinned with `@earendil-works/pi-tui ~1.4.0`; **`pi --version` here reports 1.5.2** | `extension/package.json`, this shell | in use. **Difference recorded as an observation:** the pin is a CI-reproducibility device and explicitly *not* a supported-version claim (AGENTS.md §4); the single maintained claim is "Last verified against `pi` 1.4.0 (2026-11-01)" in `docs/pi-compatibility.md`, cross-checked by `extension/smoke-tests/test-pi-version-drift.ts`. Running 1.5.2 is normal. |
| `@sinclair/typebox` | `^0.32.0` | `extension/package.json` `dependencies` | in use — the **only** direct runtime dependency |
| `@biomejs/biome` | `^1.9.0`, 1.9.4 installed | `extension/package.json` devDeps | in use — single source of truth for lint **and** format (`bun run check`) |
| `@types/node` | `^20.0.0` | `extension/package.json` | in use |
| Provider SDKs (anthropic sdk, aws bedrock, etc.) | present in `extension/bun.lock` | `extension/bun.lock` | **looks stale / not ours** — they are transitive dependencies of the pinned Pi packages, not imports of this repo. Do not treat them as this project's stack. |

## Build, package and test tooling

| Item | Command | Source | Status |
|---|---|---|---|
| Prompt build | `bun run build` → `PI_ENSEMBLE_BASE=$PWD PROMPTS_DIR=$PWD/dist/prompts ./build.sh standard` | root `package.json` | in use; needs `jq`; output `dist/prompts/standard/*.md` is gitignored |
| Lint + format | `bun run check` → `biome check src/` | `extension/package.json` | in use |
| Format write | `bun run format` → `biome format --write src/` | `extension/package.json` | in use, but AGENTS.md §12 makes biome the arbiter — never hand-format |
| Typecheck | `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` | `.pi/verify-cmd`, `.pi/verify-cmd-fast` | in use |
| Tests | `bun run smoke-tests/test-<name>.ts`, batched by `smoke-tests/lib/verify-loop.sh` | `.pi/verify-cmd`, `CONTRIBUTING.md` | in use — **there is no `bun test` runner**; each test file is a standalone executable assertion script that `process.exit`s |
| Test counts | 1,750 `test-*.ts`, of which 13 are `test-*-live.ts`; 307 `test-lean*.ts`; 51 `test-AC*.ts`; 38 `test-forge*.ts` | `rg --files extension/smoke-tests` | in use; live tests spawn real Pi children and are excluded from CI and from the pre-push set (AGENTS.md §1) |
| `npm test` (root) | runs only three smoke tests | root `package.json` | **looks stale as a gate**: `.pi/verify-cmd`'s header says without that file the resolver falls through to `npm run test`, "three smoke tests out of ~120, no typecheck and no lint" |
| Workspace install | `npm run install:all` → `./install.sh` | root `package.json` | in use |

## Supply chain

- `extension/bun.lock` is the sole committed lockfile; CI installs with
  `bun install --frozen-lockfile` (`ci.yml`). Source: `ci.yml`, AGENTS.md §5. Status: in use.
- 4-day release-age embargo: `extension/bunfig.toml` `minimumReleaseAge = 345600`,
  mirrored as `extension/.npmrc` `min-release-age=4` for the npm fallback path, with
  `engine-strict=true` so the floor is enforced.
  `minimumReleaseAgeExcludes = []` (empty). Status: in use. **Difference vs tehas-standard:**
  tehas-standard v2's `[platform]` table names toolchain majors
  (`typescript = "7.x"`, `rust = "1.x"`); this repo pins TypeScript **5.x** and runs no
  Rust. Recorded as an observation, not edited — see §tehas-standard below.
- **Dependabot covers github-actions only.** `.github/dependabot.yml` states why:
  Dependabot does not regenerate `extension/bun.lock`, so every npm PR it opens fails CI
  on `--frozen-lockfile` (#329); `extension/` deps are bumped by hand, lockfile in the same
  commit. Status: in use — and the older `fix(security): enable Dependabot for npm +
  github-actions` commit is **historical**: npm coverage was withdrawn.

## Editor / style enforcement

| File | What it enforces | Status |
|---|---|---|
| `extension/biome.json` | 2-space indent, line width 100, double quotes, trailing commas `all`, semicolons always, `linter.rules.recommended`, VCS git-ignore integration | in use |
| `extension/tsconfig.smoke-tests.json` | a second typecheck project for the smoke suite (run by `.pi/verify-cmd`, not by the fast tier) | in use |
| `extension/timing-allowlist.json` | shrink-only exemption list for the verify loop's 30 s per-file ceiling; `baseline_count: 32`, each entry carrying a dated measurement, "Adding a file is a visible diff a reviewer refuses" | in use |

**Absent, deliberately or by oversight** (all: `ls -a` at the root — nothing here):
`.editorconfig`, `.nvmrc`, `.tool-versions`, `rust-toolchain.toml`, `.pre-commit-config.yaml`,
`.eslintrc*`, `.prettierrc`, `.aoneci`, Renovate config, `.releaserc`, `Makefile`,
`.env.example`, `CODEOWNERS`. No `.env.example` matters little: config is read from
`PI_ENSEMBLE_*` env vars (docs/configuration.md) plus `~/.pi/agent/*.json`, and
`.gitignore` names `.env`/`.env.local` anyway.

## tehas-standard, and where this repo differs from it

`tehas.toml` names `[standard] url = "https://github.com/tehas-app/tehas-standard"
version = "v2"`. Fetched read-only from that repo (its `v2/coding.md`,
`v2/architecture.md`, `v2/contracts.md`):

| Standard artifact | What v2 requires for a `v2` repo | This repo | Status |
|---|---|---|---|
| `scripts/architecture.py` | kept by the repo, run on every PR | **absent** (`ls scripts` → no such directory) | gap — the architecture test does not run |
| `architecture.toml` | one check per piece of knowledge with a ratcheted `max` | absent | gap |
| `docs/architecture.md` | the knowledge map, ports, departures, grades | absent | gap |
| `docs/architecture-review.md`, `docs/architecture-rubric.md` | the review and rubric pages | absent | gap |
| `AGENTS.md` names the standard and version in its first section | required | **AGENTS.md never mentions tehas-standard** (`rg -n 'tehas-standard|tehas.toml' AGENTS.md` → no hits); the pointer lives in `.tehas/README.md` → "Standard" instead | difference, in substance met and in form not |
| `[platform]` majors | `typescript = "7.x"` allowed | no `[platform]` table at all; TS 5.9.3 actual | difference recorded, not edited |
| R4 "no untyped value travels past the adapter" | count kept to zero | `rg 'as any'`/`: any` hits across 69 files in `extension/src`; 13 `biome-ignore` lines; 0 `@ts-ignore` / `@ts-expect-error` in `extension/src` (the two hits are inside `agents-md/scaffold.ts` *boilerplate text*, i.e. literal advice strings, not suppressions) | partial — see audit.md |
| R8 dependencies point inward | core depends on nothing of the shell | the codebase graph's boundary table shows `src`→`smoke-tests` = 252 edges against `smoke-tests`→`src` = 2,316 — the direction is right, though `src` reaching `smoke-tests` at all is worth a look | unclear, needs a look |

Cadence, no code change: the tehas-standard repo has **no `v3` tag** as of this pass
(`gh api repos/tehas-app/tehas-standard/contents/v2/v2` → 404; only `v2/` and `v3/` exist
under the `v2` ref; its open issues are #45 and #47). Moving to a newer standard is the
person's decision (`.tehas/README.md`).

## What the stack does NOT contain

No database, no migrations, no web framework, no HTTP server, no frontend build, no
OpenAPI/GraphQL/protobuf files, no Terraform/Kubernetes/Helm, no Procfile/systemd unit
(verified: `find` for compose/Makefile/schema paths → nothing). It is a CLI extension: the
only network peer is the forge (`gh`/`glab`), the model provider via Pi, and GHCR for the
image. See `runtime.md` and `frontend.md`.
