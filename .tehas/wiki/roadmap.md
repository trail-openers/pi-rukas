---
title: "Roadmap"
sources:
  - "gh issue list --state open --limit 500 (338 issues)"
  - "gh api repos/trail-openers/pi-rukas/milestones"
  - "gh label list / per-label open counts"
  - "CHANGELOG.md, gh release list"
  - ".tehas/wiki/tickets.md"
  - ".tehas/wiki/audit.md"
verified_at: b403918a5359
---
# Roadmap

> Automatically generated and not verified. Generated 2026-12-01.

**A suggestion for the person, citing its tickets. Nothing here was changed**: no
milestone, label, ticket, assignee or title was created, edited, closed or renamed.

## The ticket picture, as measured

- **338 open / 500+ closed** (`gh issue list --state {open,closed} --limit 500 --json number`).
- **Open issues by creation month**: 2026-06 ×2, 2026-08 ×1, 2026-09 ×7, **2026-10 ×170**,
  **2026-11 ×155**, 2026-12 ×3. The backlog is not old — it piled up in the last eight
  weeks, which is what an actively developed project with a fast issue-filing loop looks like.
- **The `frozen` label carries 103 of the 338 open** — all of them created 2026-09/10
  (7 September, 96 October), all parked behind one sentence: "Driver stabilization freeze:
  parked, not closed. Not picked up until #1642 lifts it." **#1642 (EPIC: Driver
  stabilization) is itself still open.** So a third of the backlog is blocked on a decision,
  not on work: the single highest-leverage roadmap act available is to decide #1642's
  disposition.
- **Milestones exist and are barely used** (`gh api .../milestones`):

  | Milestone | State | open | closed |
  |---|---|---|---|
  | 3 — `0.18 Luja Puukiipijä` | open | 324 | 112 |
  | 4 — `0.16 Vaskinen Haapana` | open | 5 | 2 |
  | 5 — `0.17 Nuori Hömötiainen` | open | 4 | 0 |

  Two observations. (a) `0.16` is **already shipped** (v0.16.1, 2026-11-30) yet its
  milestone is still open with 5 issues in it — the milestones are not the mechanism that
  tracks releases; release-please is. (b) **324 of ~338 open issues sit in `0.18`**, so the
  milestone field carries no routing signal: it is a catch-all, not a plan. Named in a
  Finnish tradition (Luja Puukiipijä, Vaskinen Haapana, Nuori Hömötiainen) — worth keeping,
  but not load-bearing.
- **Bugs vs features, by title prefix**: ~65 open titles begin `Bug:` (plus more that state
  a bug without the prefix), ~45 begin `feat:`, ~20 `chore:`, 15 `EPIC:`, 2 `research:`,
  3 `docs:`. So roughly 2:1 defect work to new capability, with a substantial
  hardening/polish band — consistent with a pre-1.0 harness being stabilised rather than
  extended.
- **15 open epics** (titles beginning `EPIC:`): #2632 audit spine, #2525 publish as a Pi
  package, #2477 run ledger, #2424 offline gate too slow, #2158 replace the text-reading
  merge guard, #2157 forge access only through the forge, #1883 work-lean, #1731 review
  checks the issue's criteria, #1729 Level-2 sandbox cage, #1683 quality-gated releases,
  #1642 driver stabilization, #1544 harden the /work review/merge loop, #1308 one generic
  decision seam, #1018 headless runner, #869 skill corpus.

## What moves and what is stuck

**Moving** (merged within the last ~7 days, i.e. the live workstream): lean's direct-first
path and its review shape — #2749, #2747, #2741, #2737, #2739(#2711), #2720, #2694, #2698,
#2699; the public-hygiene guard — #2715, #2725; the verify/fixture hygiene — #2710, #2729,
#2733, #2735, #2738; the telemetry blob — #2752. Pattern: lean is the active frontier and
each merge is followed within days by its own hardening ticket.

**Stuck in the specific way that matters** (open, and blocking a gate rather than a feature):
- **Verify/CI evidence**: #2728 (a PR can get zero workflow runs so the merge gate has no
  executed CI evidence), #2679 (environment fault reported as a failure), #2666 (the base
  tier probe skips the project setup hook), #2654 (a zero-case roster hands back),
  #2651 (a red verify runs the whole suite ~4× back to back), #2648/#2646/#2602/#2601
  (a killed verify leaves no stage, timing or per-test evidence), #2639, #2621, #1807,
  #1806, #1796. **These are one theme and they are the theme of the repository.**
- **Merge authority contradiction**: #2655 (`AGENTS.md` grants agents squash-merge but
  `.pi/merge-authors` vetoes by author identity, so a fully-gated PR by a non-listed author
  parks forever) + #2629 (no path for release-branch PRs) + #2736 (a PR merged while a
  stricter re-review was in flight).
- **Review-loop economics**: #2750 (a lens child killed at its bound leaves its mutation
  applied in the shared worktree), #2746 (children loop on re-reads until the turn ceiling),
  #2734 (the reviewer write fence does not guard ref-moving git), #1787/#1754/#1753/#1747
  (lens children at 40–140 min).
- **Budgets as a design lever**: #2753 proposes removing lean's per-step minute budgets
  outright ("no wall-clock limit as a design lever"), quoting the operator's noni decision.
  It touches #2750, #2648, #1755, #1754, #1736 — the whole bound-and-park family.

## Suggested release roadmap

Following the versioning scheme actually in use: release-please reads Conventional Commits,
`bump-minor-pre-major` + `bump-patch-for-minor-pre-major` mean **`fix:`/`chore:`/`docs:` →
PATCH, `feat:` → PATCH while pre-1.0, and only `!`/`BREAKING CHANGE:` → minor.** So the
themes below are *work groupings*, not version decisions — the version is whatever the
commits say. Milestone names continue the Finnish tradition.

### Next: 0.17 "Nuori Hömötiainen" (milestone 5 already exists, 4 issues) — make the evidence gates unfakeable

Theme: everything the harness uses to decide "green" must be un-spoofable, or every cycle
above it is judged by a lie. Highest severity-per-ticket in the backlog, and #2728 alone
means a PR can merge with **no CI evidence at all**.

In dependency order:
1. **#2728** — zero workflow runs: detect the case and refuse, rather than reporting
   "checks report nothing" as a pass. (Blocks everything below: they all consume CI evidence.)
2. **#2679**, **#2666** — an environment fault and an un-provisioned base probe must be
   named as environment faults, not code failures. (Without these, #2651/#2648 fixes chase
   phantom reds.)
3. **#2654**, **#2651**, **#2649-adjacent**, **#2621** — roster correctness and the
   duplicate-suite runs (#2424's epic is the umbrella; #2630 already landed the first skip).
4. **#2648**, **#2646**, **#2602**, **#2601** — bound a running verify by the deadline left,
   and leave per-test evidence when it is killed.
5. **#2639** — a fixture line must not become a gate failure's evidence.
6. **#2632 cluster (#2635–#2643, label `audit-v2`)** — the evidence spine is the durable
   answer to the whole family: sealed manifest, disjoint evidence sources, findings survive
   only after failed refutation, completion computed by the harness. Sequence it *after*
   1–5 so the spine's collector is written against gates that already behave.

Risks: the spine epic's own trust model says same-UID agent tampering is *detected at
render, not prevented*, and it **requires `PI_ENSEMBLE_NO_DOCKER_SOCKET=1` +
`PI_ENSEMBLE_NO_SSH=1`** — today's default sandbox forwards both, so this cluster cannot be
dogfooded without a sandbox-posture decision (that is #1729's territory). Open questions:
whether #1642's freeze must lift for any of these to be picked up, and whether 0.17 should
be the release that lifts it.

### Then: 0.18 "Luja Puukiipijä" (milestone 3 — the catch-all; give it a subset) — finish lean, then decide the two engines

Theme: lean is where all the recent work is; it must either become the default or be
explicitly scoped as the alternative.

In dependency order:
1. **#2753** (retire the minute budgets) — one lever, shrinks `extension/src/lean/`, which
   is at **27,999 of its 28,000-line hard cap**: size makes this the cheapest necessary
   lean change, and it unblocks #2750/#2746.
2. **#2750** (lens child teardown restores the shared worktree) then **#2746** (re-read
   loops) then **#2734** (fence does not guard ref-moving git) — the review harness's
   containment.
3. **#2751** (fix proven HIGH/CRITICAL findings on a direct-only run) — the direct-first
   path's last gap, and the one that must be measured against `docs/lean-review-evidence.md`
   before it lands, because that file is why review on direct heads is disclose-only today.
4. **#2721, #2722, #2723, #2716, #2686, #2672, #2671, #2615** — the lean handback and fold
   correctness cluster (each one is a cycle that returned the wrong verdict or nothing).
5. **#2590** (whole-repo roster for projects with no test directory) + **#2129**
   (`verify.fix`) — the two config gaps that stop non-bun projects being driven at all.
6. **#2211** (base-vs-head regression delta; refuse a tierled-off green) — the durable
   answer to "verify excused something it should not".
7. Then, and only then, a **two-engine decision**: #1883's remaining scope, plus the
   residual in `docs/lean.md` §"Limits today" (lean reads its merge grant from
   `.pi/work.json` and not from `AGENTS.md`; no grouping, no explore, no plan step, no
   merge-authority gate). Risk: keeping both engines means every gate is written twice; the
   roadmap should say which one gets the new work.

### Then: 0.19 — put the harness outside the blast radius

Theme: the guards and the cage. #2157 (driver reaches the forge only through the forge),
#2158 (replace the text-reading merge guard — currently it holds commands that merely
*mention* a forge: #2390, #2206, #2316, #2359, #2219, #2128), #1729's sub-issues
(#1721–#1728: no docker socket/SSH/gh creds by default, allowlist env forwarding, internal
network with a host-side broker, selftest that proves egress/canary), #2061, #2616, #2354,
#2378, #1823. Depends on nothing above, but should land before the package is published,
because publishing widens who runs this code.

### Then: 0.20 — ship it to other people

#2525 epic with its four parts in order: **#2527** (declare Pi host-provided packages as
peers) → **#2526** (make the repo root a publishable Pi package) → **#2529** (cover the
`install.sh` steps `pi install` does not run) → **#2528** (publish to npm from
release-please). Plus **#2046** (a slim runner image beside the devcontainer image) and
the two old image tickets — **#201** (image 4.75 GB → ≤ 2 GB, open since June) and
**#353** (Fedora/rootless podman) — plus **#198** (cosign signing + trivy scan on
`publish-image.yml`, open since June; the only supply-chain item still unbuilt on the image
path).

### Backlog, deliberately not scheduled

- **The 103 `frozen` issues.** They should not enter a release until #1642 is dispositioned;
  if it is closed as obsolete, they need re-triage, not silent carry-over.
- **Prompt/policy polish**: #2713, #2637-adjacent docs rows, #2237, #1964, #2433, #2332
  (correct lean comments that state the opposite of what the code does — cheap and worth
  doing opportunistically).
- **Research tickets** #1943 (per-role prompt-cache hit rate) and #1929 (instrument the
  drivers so an operator can see cost) — both feed the review-economics decisions above, so
  schedule them just before the release that acts on them, not now.
- **Tehas lifecycle tidy** (#2730 control issue stays open by design; #2655 belongs to the
  merge-authority decision above).

## Two roadmap hygiene suggestions (each is a person's call, not this ticket's)

1. **Re-point the milestone field.** With 324 of 338 open issues in `0.18`, milestones are
   currently decoration; moving the 0.17 list above into milestone 5 would make it the plan
   the field already pretends to be.
2. **Close or relabel the stale milestone vocabulary** (`0.16` is shipped but open; the
   `autorelease: pending`/`tagged` labels are release-please leftovers no open issue
   carries) so a reader can tell live state from residue.
