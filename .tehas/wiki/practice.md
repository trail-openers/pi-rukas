---
title: "Practice"
sources:
  - "git log --format"
  - "extension/src (comment density)"
  - "PR bodies (gh pr view)"
  - "CHANGELOG.md"
  - ".github/workflows/release-please.yml"
  - "AGENTS.md"
  - "docs/lean-review-evidence.md"
verified_at: b403918a5359
---
# Practice

> Automatically generated and not verified. Generated 2026-12-01.

A soft picture of how the work has been done, from what the team wrote along the way. It
is about the project, never about a person. Each impression carries examples and a source.

## Comments: dense, and they say *why*

`extension/src` is 1,416 TypeScript files / ~284,000 lines and the comment style is
unusually deliberate. The house idiom is a **jsdoc header on the file that states the
module's contract and its failure modes** — read `extension/src/agents-md/agents-md.ts`
("The core modules are pure and do no filesystem writes. This module is the I/O shell… and
only this layer writes them back"), `headless/wiki.ts` (a full exit-code table in the
header), `agents-md/section-detect.ts` (a "The delimiter rule (load-bearing)" section),
`agents-md/detect.ts` (the total/lossless contract of a converter, stated in prose).

AGENTS.md §6 makes it doctrine — "Comments state the current WHY, in present tense. No
incident history, no 'it used to…', no issue-number narration" — and §3 points at the
jsdoc header as "the authoritative contract for that file".

Evidence that the doctrine is *enforced*, not hoped for:
- `test-agents-md-static.ts` refuses issue references (`#123`) in `AGENTS.md` —
  "history lives in git, not in doctrine" — with a canary proving it catches a planted
  one.
- Recent commits `docs(smoke): drop a duplicated clause in the leaked-fixture child
  comment` (#2735) and `docs(smoke): correct self-bounding rationale for the leaked-fixture
  child` (#2733) are **commits whose only content was fixing a comment's stated reason**.
- `chore(lean): retire two default-on switches and trim narrating comments` (#2665) —
  narrating comments (comments that recount an incident) are deleted as a class.

**TODO/FIXME/HACK debt is essentially zero**: `rg 'TODO|FIXME|HACK'` over `extension/src`
returns **4 lines**, and all four are *quoted advice text* — three of them are prompt
strings telling an agent that a "skipped or TODO test" is worthless
(`lean/specify-prompt.ts:228`, `lean/challenge-prompt.ts:93`), one is boilerplate AGENTS.md
text (`agents-md/scaffold.ts:185`). **No stale-comment graveyard.** Confidence: high.

**What it means for an agent here:** trust the comments — they are among the few places
this codebase tells you *why*, and they are recently corrected. But they are written by
LLM-assisted hands, so a comment that claims a gate runs is a claim: `test-file-size-limit.ts`
opens by describing, at length, how its own gate silently failed to cover `build.sh`
(499 lines) and `bin/pi-ensemble` (542 lines) while CI reported compliance — "a gate whose
scope is narrower than its stated contract, so its silence reads as proof."

## Commits and PRs

- **Subject discipline is strong and mechanical.** Every commit in the visible window is
  `<type>(<scope>): subject` with an alphabetic subsystem scope (`feat(lean):`,
  `fix(hygiene):`, `docs(smoke):`, `ci(release):`, `test(verify):`, `refactor(lean):`), and
  none carries a number in the scope position — AGENTS.md §9's rule obeyed in practice.
  Subject lines are short and specific ("`fix(lean): the roster cannot be fooled by an
  un-provisioned base or an unmatched tier line`"), i.e. they state the behaviour, not the
  task id. Confidence: high.
- **PRs are squash-merged and the PR number appears in the subject**
  (`… (#2749)`), so the pair commit↔PR is traceable; `CHANGELOG.md` links both.
- **Squash-merging has a known cost the team has hit twice**:
  `fix(hygiene): ship the judge() denylist fixes that missed the #2715 squash (#2725)` —
  work inside one PR was lost in the squash and had to be re-shipped. Practical meaning:
  a PR that is really two changes will lose the smaller one.
- **PR bodies carry the "why"**, since commits carry the "what": the ones read (#2732's
  8-file/235-line onboarding PR; #2753's issue body, which quotes an operator decision
  by its noni id) are structured, argumentative documents rather than "as requested".
  Read #2632's body in the tracker as the model of the form: Context & motivation →
  Prior context inventory → Technical context (a list of `file` references, each with what
  it proves) → Acceptance criteria → Suggested additional criteria → References.
- **Release notes are generated, not written.** `CHANGELOG.md` entries are release-please
  output from Conventional Commits, with real `Features`/`Bug Fixes` sections and commit
  links. Tags are lightweight (release-please's own), so there is no annotated-tag
  discipline to inspect. Cadence: 8 tags in the 9 days to 2026-11-30
  (`gh release list`).

## The changelog's discipline

Keep-a-Changelog format + SemVer declared at the top of `CHANGELOG.md`, and
"version bumps are driven automatically by release-please from Conventional Commits."
The manifest (`0.16.1`) matches `package.json`, `extension/package.json` and the Latest
release, so the three cannot drift. Because `bump-patch-for-minor-pre-major` is on, a
`feat:` moves PATCH while pre-1.0 and only `!`/`BREAKING CHANGE:` moves the minor — which
AGENTS.md §9 states back, so a reader of either document gets the same rule.

**One consequence worth knowing**: the changelog can be *more* conservative than reality.
`feat(lean)!` / `fix(lean)!` marks exist in the history (e.g.
`fix(lean)!: hand back a specify gap instead of declining it`, #2609) but the version never
moved off `0.x`, so "0.16.1" carries many breaking internal changes. Internal surfaces are
explicitly not promised (AGENTS.md §11, tehas-standard `contracts.md`: "Internal APIs are
never promised"), but the **headless exit-code contract and `--capabilities` object are
external** and their churn is invisible in the version number.

## Test discipline as a cultural signal

The ratio is the strongest signal in the repository: **~284k lines of source to ~474k
lines of test** (`extension/src` vs `extension/smoke-tests/test-*.ts`, 1,750 files).
Notable habits:

- **Every gate is shipped with a canary that proves it can fail.** "A gate never observed
  to fail is worthless" (`test-agents-md-static.ts`), AGENTS.md §6: "A new gate must be
  observed failing on a deliberate mutant, in the same change that ships it."
- **`test-AC<n>-*.ts` (51 files)** are the lean engine's frozen acceptance tests — tests
  written *before* the feature and proved red at the base commit.
- **Shrink-only ratchets instead of new knobs**: `extension/timing-allowlist.json`
  (`baseline_count: 32`, "Adding a file is a visible diff a reviewer refuses"), the
  file-size gate at 500 lines, `extension/src/lean/` under a 28,000-line hard cap
  (`test-lean-size-cap.ts`).
- **No suppression escape hatches are in use**: 0 `@ts-ignore`, 0 `@ts-expect-error`,
  0 `eslint-disable`, 0 `# noqa`/`type: ignore` in `extension/src`. There **are** 13
  `biome-ignore` lines, which is the one place the rule bends.
- **`rg -c ': any|as any'` across `extension/src`: 69 files.** AGENTS.md §12 says avoid
  `any`, use `unknown` and narrow, and comment every cast. It is honoured unevenly; see
  `audit.md` (R4).

## Retirements, and how they are handled

Deleting is normal and is treated as its own commit type: `refactor(lean): retire the
direct-step regression round` (#2749), `chore(lean): retire five lean switches that ship
default-on` (#2664), `chore(lean): Retire every lean switch that has shipped default-on`
(#2663), `chore(lean): retire two default-on switches and trim narrating comments` (#2665).
The convention: a feature switch is admitted for one release and then **the off arm, its
reader module and its off-arm golden files are all deleted in one change** — several commits
say "keeping the on arm". The docs then get a matching pass
(`docs(lean): reconcile the docs with the combined 0.15 lean changes` (#2536)).

## Where evidence-gathering has repeatedly failed

The recurring theme in this project's own writing is **"a claim that was never executed"**,
and the discipline is a direct response to it. AGENTS.md §7 states the doctrine ("A gate
checks executed evidence, never a child's claim"; "Silence is never a pass"; "Deterministic
git/gh work is mechanized in driver code, not narrated to an LLM — every worst-class
incident in this harness was an LLM improvising an enumerable shell recipe"), and the
shipped answers are readable in the file names:
`work-driver-toolchain-canary.ts` (runs the compiler on a known-bad file before trusting a
green, after a reviewer child stubbed `tsc` with `sleep 9.5; exit 0` and every gate reported
a verdict the compiler never formed), `public-hygiene-guard.ts` (refuses a publish it cannot
read rather than assuming clean), `lens-unproven-high.ts` (a HIGH keeps its severity only
when the child is *recorded* as having run the command it cites).

**For an agent working here, the practical translation:**
1. Never report that a check passed without running it; the repo has a word for that
   failure mode and a canary for most of its instances.
2. Write the failing test first — the whole lean engine is built on the premise that a
   test that was never red proves nothing, and `specify` hands the run back (exit 10,
   `failure.kind: "red-test-gap"`) when it cannot produce one.
3. Prefer deleting a feature to gating it behind a new switch.
4. Assume comments are honest and current; assume *claims* (yours or a child's) are not.
5. Keep a PR to one concern — squash-merging has eaten secondary changes twice.

## What was skimmed

- ~1,030 commit subjects were read as a list; commit *bodies* were read only where quoted
  above. Issue bodies: 6 read in full out of ~340 open.
- PR bodies: #2732 read; #2632's (a large, canonical example) read. Not sampled at scale.
- The 474k test lines were not read; the totals and the named habits come from file
  counts, headers and the gate tests' own doc comments.
