---
title: "History"
sources:
  - "git log / git tag / gh api commits"
  - "CHANGELOG.md"
  - ".github/workflows/release-please.yml"
  - ".tehas/wiki/log.md"
  - "docs/lean.md"
  - "docs/lean-review-evidence.md"
verified_at: b403918a5359
---
# History

> Automatically generated and not verified. Generated 2026-12-01.

The project's timeline, from the git history and the tickets. Everything here is an
observation with its source; "in use / unclear / looks stale" is stated per row.

## The shape of the history as it was read

- **The repository is ~6 months old.** First commit `chore: initial pi-ensemble v0.1.0`
  (2026-05-20, the oldest commit returned by the forge commit list); latest
  `feat(work): accept host notes and id-less items in the comments blob` (#2752,
  2026-12-01). Source: `gh api repos/trail-openers/pi-rukas/commits`, pages 1 and 14.
  Confidence: high.
- **~1,030 commits** on `main` (14 pages × ~100 from the forge commit list).
  The local clone is **shallow** (`git rev-parse --is-shallow-repository` → `true`,
  102 commits, oldest 2026-11-22, tags absent), so everything before 2026-11-22 was read
  through the forge API rather than locally. Confidence: high for the counts, medium for
  the era boundaries below (they are inferred from commit subjects and release tags).
- **Author concentration.** `git log --format='%an'`: Janni Turunen 47, Jani Tarvainen 54,
  Samrude1 1 (this from the shallow 102-commit window only). The forge contributor list
  (full history): `randomm` 1025, `janit` 231, `github-actions[bot]` 39,
  `dependabot[bot]` 8, `Samrude1` 4, `jarkkosyrjala` 1, `todevbot` 1, `tjltjl` 1.
  So: one dominant author plus one second contributor — a single-maintainer project with a
  hobby cadence, as CONTRIBUTING.md itself says. Confidence: high. Status: in use.

## Eras, as the commits and releases suggest them

| Era | Rough window | What the commits show | Status |
|---|---|---|---|
| **0.1 — the spawn** | 2026-05-20 → mid-2026 | `chore: initial pi-ensemble v0.1.0`, `fix(spawn): cap child wall-clock and propagate Esc cancellation`, `fix(build): use explicit arithmetic instead of post-increment`, `ci(release): mark every 0.x release as Pre-release until 1.0.0`, `chore(security): pin minimum release age for dependencies`, `fix(security): enable Dependabot for npm + github-actions` | historical |
| **Mid-year — the /work driver and its gates** | ~2026-06 → 2026-09 | `feat(work): persist lens findings, per-lens timing, and surface in PR`, `feat(ops): add irreversibility and post-condition doctrine to ops prompt`, `feat(test): ratchet against deleted test blocks`, `fix(adversarial): enforce wall-clock budget in phase retry loop`, `fix(dispatch): prevent PM async status polling loops` — the pinecone of gates, fallbacks and doctrine lines | mostly historical, the gates still live |
| **Autumn — driver stabilisation and the review/merge loop** | ~2026-10 | Long run of `fix(work):` / `fix(verify):` / `fix(lean):` lines and 103 open issues still carrying the `frozen` label ("Driver stabilization freeze: parked, not closed. Not picked up until #1642 lifts it") | partly stale (the freeze is itself an open question, see unknowns) |
| **Nov — lean, the lean gate, and the audit spine** | 2026-10-29 → now | `feat(lean): …` dominates (307 `test-lean*.ts` files, 163 source files under `extension/src/lean/`); `fix(verify):`/`fix(lean):` pairs; the audit-spine cluster #2632–#2643; `chore(noni): wire the project for the decision ledger` (#2626) | in use |

Source for the subject lines: `gh api repos/.../commits?per_page=100&page=N`.
Confidence: medium — eras are a reading of subjects, not a stated project history.

## Release / tagging discipline

- **Tags are on the forge, not in this clone.** `git tag --list` returns nothing
  because the clone is shallow; `gh release list` returns `v0.16.1` (Latest,
  2026-11-30), `v0.16.0` (2026-11-29), `v0.15.15` (2026-11-26), `v0.15.14`,
  `v0.15.13`, `v0.15.12`, `v0.15.11`, `v0.15.10` — a patch-per-day-to-week cadence.
  Confidence: high. Status: in use.
- **release-please cuts them.** `.github/workflows/release-please.yml` is
  `googleapis/release-please-action@v4` (one step);
  `release-please-config.json` sets `release-type: node`, `include-v-in-tag: true`,
  `bump-minor-pre-major` and `bump-patch-for-minor-pre-major` — so `feat:` bumps PATCH
  while pre-1.0, and only `!` / `BREAKING CHANGE:` moves the minor.
  `.release-please-manifest.json` says `"." : "0.16.1"`, matching
  `package.json` and `extension/package.json`. Confidence: high. Status: in use.
- **Conventional Commits are real, not aspirational.** Every commit read carries a
  `<type>(<scope>):` subject with an alphabetic subsystem scope (`feat(lean):`,
  `fix(hygiene):`, `docs(smoke):`, `test(pi-version-drift):`, `ci(release):`,
  `chore(main):`). AGENTS.md §9 forbids an issue number in the scope position, and the
  commits observed obey that. Confidence: high.
- **The changelog matches the tags.** `CHANGELOG.md` opens with
  `## [0.16.1](.../compare/v0.16.0...v0.16.1) (2026-11-30)` and each entry names its PR
  and commit — generated, Keep-a-Changelog format, SemVer. It is release-please's output,
  so it cannot drift from the tags by design. Confidence: high. Status: in use.
- **Releases are cut from main again** — `ci(release): cut releases from main again`
  (#2702, merged 2026-11-29) after a period on a release branch
  (`chore(release/0.15): release 0.15.14/0.15.15` are still visible). An 0.15 backport
  path existed and is now idle: `fix(verify): select tests for docs, config and helper
  changes (backport)` (#2656). Status: the backport path looks stale; main-line cutting
  is in use.

## Labels, and what fell out of use

From `gh label list` (40 labels) and open-issue label counts
(`gh issue list --state open --limit 500 --json labels`):

| Label | Open count | Reading |
|---|---|---|
| `frozen` | 103 | "Driver stabilization freeze: parked, not closed. Not picked up until #1642 lifts it." Over a third of open issues ride on a lift that #1642 has not announced. **Looks stale-by-default: parked, not active.** |
| `tehas:improvement` | 29 | proposals filed by the factory |
| `epic` | 17 | 15 open titles actually begin `EPIC:` |
| `audit-v2` | 4 | the evidence-first audit redesign (#2632–#2643) |
| `npm` | 4 | the Pi-package publishing cluster (#2525–#2529) |
| `bug` | 5 | few, because most bug titles carry the word in the title instead |
| `needs-human-attention` | 3 | cycle parked |
| `tehas:question` | 3 | a question on the issue waits for an answer |
| `tehas:running` | 1 | this ticket (#2731) |
| `tehas:ready` / `tehas:lean` / `tehas:blocked` / `tehas:shipped` / `tehas:pause` … | 0–1 each | the tehas lifecycle vocabulary exists in full; most are inactive at any moment by design |

**Labels that look out of use:** `npm` on the older cluster, `autorelease: pending` /
`autorelease: tagged` (release-please vocabulary carried from a former setup; no open
issue observed carrying them), and `compat` / `ci` / `deps` (defined, no open issue
counted with them). Confidence: medium — absence from the open set is not proof of
retirement.

##Turning points worth knowing

- **Two `/work` engines now coexist.** `feat(lean): …` began before the 0.15 line and
  now dominates the recent history (20 of the last ~30 merges are lean-related).
  `docs/lean.md` §"Limits today" states the relationship plainly: the old driver is
  `extension/src/work-driver.ts` with state at `.pi/work-state/<issue>.json`; lean is
  `extension/src/lean/` with state at `.pi/lean-state/<issue>.json`; "Neither reads the
  other, and lean has no grouping, no explore, no plan step and no merge-authority gate."
  Status: both in use; the fork is deliberate, not half-migrated. Confidence: high.
- **Review was measured, and the measurement changed the design.**
  `docs/lean-review-evidence.md` records an A/B bench (2026-11): review on direct heads
  approved 5 unchanged and errored on 2, and both pushed fixes made the hidden-test result
  worse; one adversarial reviewer plus six lenses is 7 children on a clean pass and
  15–20 with a fix wave, taking 22–89% of a task's wall time at ~5× the direct step's
  output tokens. The recent commits read as the consequence:
  `feat(lean): one disclose-only reviewer whose checks the driver runs` (#2741),
  `feat(lean): a blocking review of a direct head is reported, not fixed` (#2737),
  `refactor(lean): retire the direct-step regression round` (#2749).
  **This file is the single most useful piece of project history for an agent** — it is why
  review looks the way it does. Status: in use, maintained ("update it whenever a
  measurement changes a conclusion").
- **Retiring switches is a recurring genre.** `chore(lean): retire five lean switches
  that ship default-on` (#2664), `chore(lean): Retire every lean switch that has shipped
  default-on` (#2663), `chore(lean): retire two default-on switches and trim narrating
  comments` (#2665), `refactor(lean): retire the direct-step regression round` (#2749).
  Convention inferred: a switch is admitted for one release and deleted once the on-arm
  ships, with the off arm and its golden files removed in the same change. Status: in use.
- **The project audits itself with its own tools, and dogfoods them.**
  `test(pi-version-drift): the site census skips the project wiki under .tehas/` (#2742)
  is a gate edited *because* this wiki existed; #2732 (the onboarding PR that created
  `.tehas/`) is the factory's own first commit here. Status: in use.
- **Reverts and deletions were not found as a genre.** No `Revert "` subject appeared in
  the ~1,030 commits the forge listed for this pass, and the refactor genre is
  *add-then-remove-a-switch* rather than revert. The nearest "this idea failed" record is
  the review-evidence file above and #2749. Confidence: medium — a shallow scan plus one
  forge pagination pass is not a proof of absence.

## What was skimmed rather than read

- Pages 2–9 of the forge commit list (roughly 2026-06 → 2026-10, ~800 commits) were
  sampled at their page heads, not read line by line: the mid-year and autumn eras above
  are supported by a handful of subject lines each.
- Issue bodies: only #2731 (this ticket), #2753, #2750, #2676, #2730, #2632 were read.
- The 22 commit bodies beyond the subject lines were not read; squash-merging means the
  PR body holds the "why" and it was not fetched at scale.
