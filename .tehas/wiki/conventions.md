---
title: "Conventions"
sources:
  - "AGENTS.md"
  - "extension/biome.json"
  - "extension/tsconfig.json"
  - "extension/bunfig.toml"
  - "extension/.npmrc"
  - ".github/dependabot.yml"
  - "release-please-config.json"
  - "release-please-manifest.json"
  - ".gitignore"
  - "extension/smoke-tests/test-agents-md-static.ts"
  - "extension/smoke-tests/test-file-size-limit.ts"
verified_at: b403918a5359
---
# Conventions

> Automatically generated and not verified. Generated 2026-12-01.

The conventions and versions the dotfiles and toolchain pins enforce, and which of them are
mechanically checked rather than merely written down. (AGENTS.md is the doctrine; this page
is the *enforcement* map, and where the two differ it says so.)

## Toolchain pins

| Thing | Value | Enforced where | Status |
|---|---|---|---|
| bun (runtime) | `>=1.2.20` (`engines.bun`); **1.3.13** in CI | `extension/package.json` `engines`; `ci.yml` `setup-bun@v2` with an exact `bun-version` | in use; CI's exact pin is deliberate — `latest` once broke CI by stringifying `process.env.X = undefined` (ci.yml comment, #502) |
| bun (fallback npm path) | `engines.npm >= 11.10.0` + `engine-strict=true` | `extension/package.json`, `extension/.npmrc` | in use; forces the fallback onto a client that honours `min-release-age` |
| TypeScript | `^5.4.0` (5.9.3 installed) | `extension/package.json`; invoked **by path** by every gate | in use |
| Node | implied by Pi (≥22); 26.13.1 here | README | in use; **not** pinned by any file (no `.nvmrc`, no `.tool-versions`) |
| Pi | `~1.4.0` dev pin, co-pinned with `pi-tui`; single maintained claim = "Last verified against pi 1.4.0 (2026-11-01)" | `extension/package.json`, `docs/pi-compatibility.md` | in use; `test-pi-version-drift.ts` cross-checks every restatement of that line against the pins |
| Rust | not pinned (no `rust-toolchain.toml`); Rust appears only as a *prerequisite install path* for `vipune`/`oo` | README | n/a |
| Pre-commit hooks | **none** (no `.pre-commit-config.yaml`, no husky/lint-staged) | — | documented as such: AGENTS.md §1 forbids `--no-verify` and the repo has no hooks to skip |

## Style: one arbiter, and what it means mechanically

- **biome is the single source of truth for lint *and* format** (AGENTS.md §12):
  `bun run check` → `biome check src/`. `format`/`lint` scripts exist for fixing, and
  AGENTS.md §1's "Do NOT: add `// biome-ignore` … — fix the code" makes suppression a
  review failure, not a tool option.
  Config: 2-space indent, `lineWidth: 100`, double quotes, trailing commas `all`,
  semicolons always, `linter.rules.recommended`, and `vcs.useIgnoreFile: true` so
  `.gitignore` scopes the scan.
- **TypeScript strictness is a pinned contract**: `strict`, `noUncheckedIndexedAccess`,
  `isolatedModules`, `verbatim` ESM (`module ESNext` + `moduleResolution bundler`),
  `allowImportingTsExtensions` (imports are literally `./foo.ts`), `noEmit` (bun/jiti run
  the TS directly). Two projects: `tsconfig.json` (src + scripts) and
  `tsconfig.smoke-tests.json`.
- **`any` is discouraged but present** — 69 files in `extension/src` match `: any|as any`;
  §12 requires `unknown` + narrowing and a comment on every cast. 13 `biome-ignore` lines
  exist; 0 `@ts-ignore` / `@ts-expect-error` / `eslint-disable` / `# noqa`.
  Confidence: high (counted).

## Size and shape limits (all enforced, all repo-wide)

| Rule | Limit | Gate | Notes |
|---|---|---|---|
| Source file length | **500 lines hard, 300 ideal**, 3+ responsibilities = refactor trigger | `extension/smoke-tests/test-file-size-limit.ts` | Scans the **whole repo**, not just `extension/`: every `.ts`, `.sh`, workflow `.yml`, and extensionless files that begin `#!`. Markdown/JSON excluded deliberately ("`docs/troubleshooting.md` is 1399 lines and should be"). Enumerated by `git ls-files --cached --others --exclude-standard`, never a filesystem walk. Excluded dirs are named explicitly in the test. |
| `extension/src/lean/` total | **28,000 lines hard** | `test-lean-size-cap.ts` | Measured now: **27,999** across 163 files. `#2753` proposes removing lean's minute budgets and says "This change should shrink it" — the module is one line from its cap, which is the most acute constraint on future work in this codebase. |
| `AGENTS.md` | **28,000 bytes** and **no `#123` issue references** | `test-agents-md-static.ts` | Measured now: **27,998 bytes — two bytes of headroom.** This is the tightest constraint in the repository: any addition to AGENTS.md must be paid for by a deletion elsewhere. Explains why the tehas sections live in `.tehas/README.md` ("kept out of AGENTS.md to hold it under its byte ceiling"). |
| Test timing | per-file ceiling 30 s, with a **shrink-only** 32-entry allowlist | `test-verify-timing-allowlist.ts` + `extension/timing-allowlist.json` | Each entry carries its measured seconds and date; adding an entry is "a visible diff a reviewer refuses". |
| Generated fixtures | never tracked | the smoke suite's sweep + a guard (#2719/#2729) | `smoke-tests/fixtures/verify-loop/` must stay clear on every exit route. |

## Git and release conventions

- **Conventional Commits** with an **alphabetic subsystem scope**, never a number in the
  scope position (the number goes in the PR body via `Closes #N`). Types in use here:
  `feat` `fix` `refactor` `docs` `test` `chore` `ci` `perf` and `feat!`/`fix!` for BREAKING.
  Scope names are subsystems: `(lean)`, `(work)`, `(spawn)`, `(verify)`, `(hygiene)`,
  `(prompts)`, `(smoke)`, `(deps)`, `(release)`, `(main)`, `(noni)`, `(guards)`,
  `(package)`, `(install)`, `(ops)`, `(dispatch)`, `(adversarial)`, `(plan)`, `(security)`,
  `(build)`, `(ci)`, `(readme)`.
  First line ≤ 72 chars, body wrapped ~72, "why" in the body.
  **Status: in use, and it is release-critical** — release-please reads it to pick the bump.
- **Branch naming** `feature/issue-{N}-brief-description`, `fix/issue-{N}-…`,
  `docs/…`, `chore/…`. Confirmed live: `.worktrees/issue-2731-default` and the driver's
  branch usage. No direct commits to `main`; no force pushes to `main`; PRs squash-merged;
  release-please opens release PRs on merge.
- **Merging is agent-authorised**, positively stated in AGENTS.md §9 ("LLMs are allowed to
  squash merge PRs/MRs") because the driver *parses* that grant and parks as
  `awaiting-human-merge` without it — a negation anywhere in the file reads as a refusal.
  `autoMerge: true` in `.pi/work.json` is lean's separate grant, and `.pi/merge-authors`
  (`randomm`, `janit`) is an opt-in author gate that conflicts with the grant — open as
  #2655.
- **Gate files** — `AGENTS.md`, `.github/`, `.pi/`, `agents.json` — halt a cycle that
  changes them; an operator admits a path deliberately with
  `/work <issue> --allow-protected <path>`. Matching is exact and per-side (a rename is
  checked on both sides); a non-ASCII protected path cannot be granted at all;
  `PI_ENSEMBLE_PROTECTED_PATHS=0` is the only escape. A PR that changes a gate file is
  **merged by the operator**.
- **Release**: release-please, `release-type: node`, `include-v-in-tag`, no component in the
  tag, `bump-minor-pre-major` + `bump-patch-for-minor-pre-major` (so `feat:` → PATCH while
  pre-1.0), `extra-files: ["extension/package.json"]` so the two versions stay equal.
  Release PRs authenticate with a `RELEASE_PAT`, not `GITHUB_TOKEN`, because a
  `GITHUB_TOKEN` PR triggers no `on: pull_request` workflows and would merge with zero CI
  runs (AGENTS.md §9).

## Review conventions

- **Six-pass lens review**: security, error handling, type safety, performance,
  architecture, simplicity — one child per lens, findings returned as schema-validated
  `report_finding` calls, deduped by `(path, line, title)`, precedence-merged to
  APPROVED / ISSUES_FOUND / CRITICAL_ISSUES_FOUND.
- **The adversarial gate is mandatory before any commit** (`adversarial_loop`, 3 rounds);
  only `CRITICAL_ISSUES_FOUND` blocks when rounds run out; non-blocking findings ride into
  the PR body and the six-pass review instead of killing the cycle.
- **The review budget is two rounds**: one full review, one fix wave, one scoped
  re-review. Six-pass findings are **blocking at HIGH and above**; MEDIUM/LOW are
  disclosed. A `CRITICAL` always parks, as does a carried HIGH still open.
- **Reviewers apply the same minimalism rule as authors** (AGENTS.md §6): "A finding whose
  fix would add more than it protects is said to be so, with that reasoning, rather than
  filed as a demand."
- **New in lean, and newer than the doctrine**: lean's review is *disclose-only* on direct
  heads (#2741, #2737) with the evidence behind that shape in
  `docs/lean-review-evidence.md`. The two review engines are not the same review; do not
  assume the six-pass shape when working on lean.

## Documentation conventions

- The **200-PR test** decides whether something becomes a document. Forbidden file kinds
  are named explicitly (`issue_*.md`, `*_IMPLEMENTATION.md`, `fix_*.md`, `research_*.md`,
  `DESIGN.md`, `PLAN.md`, `IMPLEMENTATION_PLAN.md`) and `TODO` comments are forbidden in
  favour of issues.
- Module-level descriptions live in **source jsdoc**, never in a file-by-file table
  ("such tables drift with every refactor").
- `docs/troubleshooting.md` gets a symptom → cause → fix entry **on every PR that resolves
  a class of user-facing failure**.
- Public-repo hygiene: no private hosts, networks, addresses, personal paths or field-run
  identifiers in files, commit messages, PR or issue text — and it is *enforced* by
  `public-hygiene-guard.ts` + `public-denylist.ts`, which refuse a publish they cannot read
  rather than assuming it is clean.

## Secrets, supply chain, and what a contributor must not do

- npm-registry installs only; no `github:`/`git+` URLs (they bypass the 4-day embargo).
  `minimumReleaseAgeExcludes` must stay short and is reviewed on every Dependabot PR.
  Prerequisite CLIs are pinned where instructions allow and installed `--ignore-scripts`.
- Never: `--no-verify`/`--no-gpg-sign`/skipped hooks; `biome-ignore` or `@ts-ignore` to
  bypass; push to see whether CI catches it; run only the one smoke test your change
  touches ("they're all fast offline").
- Live smoke tests (`test-*-live.ts`, 13 files) are **not** in the pre-push set; they cost
  real tokens and CI runs offline only.
