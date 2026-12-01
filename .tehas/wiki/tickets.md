---
title: "Tickets"
sources:
  - "gh issue list --state open/closed --limit 500 --json number,title,labels,createdAt"
  - "gh pr list --state merged --limit 60"
  - "gh api repos/trail-openers/pi-rukas/milestones"
  - "gh label list"
  - "git log --oneline"
verified_at: b403918a5359
---
# Tickets

> Automatically generated and not verified. Generated 2026-11-30. Updated 2026-12-01.

The ticket history as of 2026-12-01, commit b403918a5359; the factory adds to it as work lands.
Counts from `gh issue list --state open|closed --limit 500 --json number`.

## State of the tracker, mechanically

- **338 open, 500+ closed** (the closed query capped at its limit, so "500+" is a floor).
- **Opened by month**: 2026-06 ×2, 2026-08 ×1, 2026-09 ×7, **2026-10 ×170**, **2026-11 ×155**,
  2026-12 ×3. The backlog is young; it accumulated in the last eight weeks.
- **103 of the 338 open carry `frozen`** — all of them September/October — parked behind one
  label description: "Driver stabilization freeze: parked, not closed. Not picked up until
  #1642 lifts it." **Epic #1642 is itself still open**, so the freeze has no announced end.
  This is the single most consequential fact about the tracker.
- **Milestones** (`gh api .../milestones`): `3 = 0.18 Luja Puukiipijä` (open, 324 open /
  112 closed), `4 = 0.16 Vaskinen Haapana` (open, 5 open / 2 closed — **already shipped** as
  v0.16.1), `5 = 0.17 Nuori Hömötiainen` (open, 4 / 0). Releases are tracked by
  release-please, not by milestones, and the `0.18` catch-all holds nearly the whole backlog —
  so the field is not a plan today. Detail: `roadmap.md`.
- **Labels** (40 defined). Open-issue counts: `frozen` 103, `tehas:improvement` 29, `epic` 17,
  `audit-v2` 4, `npm` 4, `bug` 5, `needs-human-attention` 3, `tehas:question` 3, `tehas:running`
  1 (this ticket), `tehas:lean` 1, `tehas:shipped` 1. The `tehas:*` lifecycle vocabulary is
  complete (`ready` `running` `awaiting-merge` `shipped` `blocked` `pause` `question` `plan`
  `refine` `planning` `replaced` `refined` `finish` `prototype` `classic` `all-hands`
  `millwright-escalated` `refreshing` `improvement` `lean`) and `#2730` is the standing
  **tehas control issue**: the `tehas:pause` label on it stops the factory.
  Looked-out-of-use: `autorelease: pending`/`tagged` (release-please residue), `compat`, `ci`,
  `deps`, `npm` on anything current — defined, no open issue counted with them.
- **Open pull requests**: one, **#2754 `chore(main): release 0.16.2`** — release-please's
  standing release PR.
- **Bugs vs features** (title prefix, open set): ~65 `Bug:`, ~45 `feat:`, ~20 `chore:`,
  15 `EPIC:`, 3 `docs:`, 2 `research:` → roughly 2:1 defect work against new capability,
  i.e. a harness being stabilised rather than extended.
- **15 open epics**: #2632 audit spine · #2525 publish as a Pi package · #2477 run ledger ·
  #2424 offline gate too slow · #2158 replace the text-reading merge guard · #2157 forge access
  only through the forge · #1883 work-lean · #1731 review checks the issue's criteria · #1729
  Level-2 sandbox cage · #1683 quality-gated releases · #1642 driver stabilization · #1544
  harden the /work review/merge loop · #1308 one generic decision seam · #1018 headless runner ·
  #869 skill corpus.

## Open, grouped by what they are about

The full open list is in the forge; this is the shape of it, chosen so a reader can find
"their" cluster. Numbers are issue numbers.

**Lean — the engine's own correctness (the active frontier).**
#2753 (retire the per-step minute budgets — "no wall-clock limit as a design lever", quotes an
operator noni decision) · #2751 (fix proven HIGH/CRITICAL findings on a direct-only run) ·
#2721 (the direct fold reverts every source file when `verify.testGlob` names a source
extension) · #2722 (a specify child commits red tests but never calls `submit_tests`) ·
#2723 (forge-less and runner-probe stops come back as `crashed` with no handoff body) ·
#2716 (a handback that says "the run ended without recording why" when a reason *was*
recorded) · #2686 (lean commits fail on a host with no git identity) · #2676/#2672/#2671
(direct-build attempt; publish guard refusing clean pushes and commit-tree publishes;
hardening) · #2654 (a zero-case roster hands back) · #2615 (runner preflight hides why the
probe failed) · #2590 (whole-repo roster for projects with no test directory) · #2413
(protected-path glob backtracking) · #2401 (derived Python verify ignores the dev extra) ·
#2367/#2361 (`--spec-intake derive` polish) · #2363 (verify tiers) · #2332 (**comments that
state the opposite of what the code does**) · #2211 (base-vs-head regression delta) ·
#2201/#2196/#2195/#2183 (specify's red-proof strictness) · #2161 (requirement-coverage lever) ·
#2129 (`verify.fix`).

**Verify / CI evidence — the repository's dominant theme.**
#2728 (**a PR can be opened with zero workflow runs, so the merge gate has no executed CI
evidence**) · #2679 (environment fault reported as a failure) · #2666 (the base tier probe
skips the project setup hook) · #2651 (a red verify runs the whole suite ~4× back to back) ·
#2648 (a running verify is never bounded by the time left to the deadline) · #2646/#2602/#2601
(a killed verify leaves no stage, timing, resources or per-test evidence) · #2639 (a fixture
line becomes a failure's evidence) · #2621 (verify excuses a red the roster already showed
pre-existing) · #2475/#2473/#2470 (timing ceiling and the develop-round selector) ·
#2398 (a failure text names a bound that was never armed) · #2118 (a test red on the base
failed develop verify for unrelated changes) · #1877 · #1831 · #1807 (the fast tier runs the
whole suite) · #1806/#1392 (consolidated verify names no assertion) · #1796 (trust a green CI
check on the base).

**Review, lenses and the review loop's economics.**
#2750 (**a lens child killed at its per-lens bound leaves its mutation applied in the shared
worktree**) · #2746 (driver and lens children loop on re-reads until the turn ceiling) ·
#2734 (the reviewer write fence does not guard ref-moving git) · #2736 (a PR merged while a
stricter re-review was in flight) · #2288 · #2152 (lens children run whole test suites) ·
#1962 (lens-fix stops cycles with the PR open) · #1960/#1959/#1958/#1949/#1951/#1948/#1947/
#1946/#1945 (lens coverage sealing, fail-closed ingestion, carried-finding identity) ·
#1939/#1935/#1932 (diff parsing and cited line numbers) · #1755/#1754/#1753/#1747/#1735/
#1695/#1787 (lens children at 40–140 minutes, bounds misreported, an interrupt counted as a
pass) · #1313.

**Merge guard, publish guard and the hygiene guard (the guards that hold real work).**
#2693/#2672/#2390/#2359/#2316/#2219/#2128/#2206 (the public-hygiene and merge guards refusing
commands that cannot reach a forge, or holding commands that merely *mention* one) ·
#2655 (**AGENTS.md grants agents squash-merge but `.pi/merge-authors` vetoes by author, so a
fully-gated PR by a non-listed author parks forever**) · #2629 (no path for release-branch PRs)
· #2158 (epic: replace the text-reading merge guard) · #2391 (no `gh api` write path) ·
#2061 (a mode-independent child guard) · #2354/#2378/#2369/#2616/#1823 (child guards, write
fence, confined-child env).

**Plan / research drivers and spec integrity.**
#2707/#2705/#2704/#2701 (degraded plan angles: filed verbatim, not named to the operator,
honest gap gate; the angle-delivery check) · #2641 (a created GitLab issue reported as a create
error) · #2237/#2234/#2184/#1905 (investigator text copied into the public body; unreadable
titles; `EPIC: EPIC`) · #2208/#2206/#1761/#1758/#1756/#1737/#2159 (plan gate and intent
resolver refusals) · #2256 (`stripPiSpecBlocks`) · #1969 (the gap gate).

**Tehas / factory integration.**
#2731 (this onboarding) · #2730 (the control issue; stays open by design) · #2744 (identifier
auto-correction, re-file of nessie#1263) · #2742-adjacent wiki skips · #2613 (ship a skill for
Pi sessions working with a factory) · #2433 (prune prompts no manifest names) · #1250.

**Audit spine (`audit-v2`), next release's centrepiece.**
#2632 epic + #2635 collector core and trust boundary · #2636 synthesis, GitHub evidence,
report and docs · #2637 evidence-citation gate and refutation verifier · #2640 adapter family
and versioned parsers · #2642 image, offline proof and tamper CI · #2643 roster, completion
state and rollback.

**Publishing and the image.**
#2525 epic + #2526 (make the repo root a publishable Pi package) · #2527 (declare Pi packages
as peers) · #2528 (publish to npm from release-please) · #2529 (cover the `install.sh` steps
`pi install` does not run) · #2046 (slim runner image) · #201 (**image is 4.75 GB, target
≤2 GB — open since 2026-06-12**) · #198 (**cosign signing + trivy scan on publish-image — open
since 2026-06-12**) · #353 (Fedora/rootless podman, open since 2026-08-05) · #2059.

**Sandbox cage (epic #1729's sub-issues, all open, filed together 2026-10-21).**
#1721 (no docker socket/SSH/gh creds by default) · #1722 (allowlist env forwarding) · #1723
(internal network, host-side broker) · #1724 (broker injects model and GitHub credentials) ·
#1726 (selftest proves egress/canary) · #1727 (devcontainer joins the cage) · #1728
(`PI_ENSEMBLE_CAGE_RUNTIME`).

**Git / forge portability and hosts.**
#2686/#1864 (no git identity on the host) · #2641/#2385/#2345 (glab forms glab rejects;
`-d @<file>`) · #2503 (the merge guard's CI read breaks on older `gh`) · #2616 · #2411 ·
#2218 (`origin/main` does not resolve) · #1870 (**breaks silently on git 2.17–2.23**) ·
#2661/#2660 (bounded re-ask, child bound vs deadline) · #2136-family worktree lifecycle.

## Closed since the last entry (the work that actually landed, newest first)

All merged to `main` and squash-merged, from the merge list and `git log`:

- #2752 `feat(work): accept host notes and id-less items in the comments blob` (2026-12-01)
- #2749 `refactor(lean): retire the direct-step regression round`
- #2747 `fix(adversarial): rescue the seat's verdict and record the re-ask; give the review error a reason`
- #2742 `test(pi-version-drift): the site census skips the project wiki under .tehas/` — the gate edited *because* this wiki exists
- #2741 `feat(lean): one disclose-only reviewer whose checks the driver runs`
- #2740 `docs(lean): record the evidence behind lean's review shape` (adds `docs/lean-review-evidence.md`)
- #2739 `work-lean #2711: fix the lean engine's unreachable review path`
- #2738 `chore: ignore core dumps (core.<pid>)`
- #2737 `feat(lean): a blocking review of a direct head is reported, not fixed`
- #2735/#2733 `docs(smoke)` comment corrections on the leaked-fixture child
- **#2732 `Onboarding for its factory: AGENTS.md, the gate and the project wiki`** — the PR that created `.tehas/` (8 files, +235), this wiki's first commit
- #2729 `fix(smoke-tests): sweep generated verify-loop fixtures on every exit route`
- #2727 `test(plan): let the split suites declare their own offline guard`
- #2725/#2715 `fix(hygiene): …` — the public-hygiene judge() fixes; **#2725 exists because a squash lost work from #2715**
- #2720 `feat(lean): review judges a delivered direct head`
- #2712 `work-lean #2703: record a degraded delivery verdict at the plan investigation barrier`
- #2717/#2708 `chore(main): release 0.16.1 / 0.16.0`
- #2710 `test(verify): stop two timing tests sharing generated fixtures`
- #2702 `ci(release): cut releases from main again`
- #2699/#2690 `test(lean)` — direct-first goldens
- #2698/#2694/#2687/#2685/#2684 `feat(lean)` — direct-first, its wall, its provisioning
- #2696 `feat(prompts): report pi-lens LSP diagnostics when available`
- #2683/#2682/#2681/#2678/#2675/#2674/#2673/#2669/#2665/#2659 — the lean hardening wave
- #2656/#2653 `fix(verify): select tests for docs, config and helper changes` (+ its 0.15 backport)
- #2652 `fix(guards): refuse child reads of the forge config directories`
- #2647/#2645/#2630/#2627/#2626/#2624/#2623/#2622/#2614/#2612 — verify selection, the verify
  heartbeat, the noni wiring (#2626)

**The reading of the last two weeks**: lean's direct-first path plus its review shape, and
everything that had to be fixed after each of them landed. 20 of the last ~30 merges are
lean-related, and most of those are follow-ups to the previous one — the signature of a
frontier being cut rather than polished.

## Recent commits

- work-lean #2703: Bug: Record a degraded delivery verdict at the plan investigation barrier (#2712)
- fix(hygiene): ship the judge() denylist fixes that missed the #2715 squash (#2725)
- fix(hygiene): name the failing git read when a push source cannot be resolved (#2715)
- test(verify): stop two timing tests sharing generated fixtures (#2710)
- chore(main): release 0.16.0 (#2708)
- ci(release): cut releases from main again (#2702)
- test(lean): seed a suite for the direct-first rows that walk to land (#2699)
- feat(prompts): report pi-lens LSP diagnostics when available (#2696)
- test(lean): expect the no-spec kind in the direct off-arm golden (#2690)
- fix(lean): derive the run branch in the direct step (#2687)
- fix(lean): provision the direct step worktree on a fresh run (#2685)
- feat(lean): try one direct build before the oracle is frozen (#2684)
- fix(lean): let the builder report one wrong frozen test (#2682)
- fix(lean): the roster cannot be fooled by an un-provisioned base or an unmatched tier line (#2683)
- fix(lean): hand back the verified head when review does not complete (#2681)
- fix(spawn): forward pi-lens to developer children only (#2678)
- feat(lean): a specify child can declare a criterion it must preserve (#2675)
- feat(lean): one blind repair round for a wrong frozen test (#2674)
- fix(lean): give a wasted build turn one bounded re-ask (#2673)
- fix(lean): bound a lean step's child by the cycle deadline (#2669)
- chore(lean): retire two default-on switches and trim narrating comments (#2665)
- fix(lean): bound a hung model request inside a lean step (#2659)
- fix(verify): select tests for docs, config and helper changes (#2653)
- fix(work): match cargo's per-thread panic id in the Rust panic dialect (#2402)
- fix(guards): refuse child reads of the forge config directories (#2652)
- fix(lean): let the full tier skip match a two-word report flag (#2647)
- fix(lean): bound the pre-verify steps so review can start (#2645)
- fix(lean): skip the duplicate full-suite run when the roster ran it (#2630)
- chore(noni): wire the project for the decision ledger (#2626)
- feat(work): emit a heartbeat while the verify gate runs (#2627)

## What to watch in the tracker

1. **#1642** — until its disposition is stated, 103 issues have no owner.
2. **#2728** — a PR can merge with no CI evidence at all; it undermines every other gate.
3. **#2655** — the merge-authority contradiction; nobody can predict whether a cycle merges.
4. **#2753** — removes lean's minute budgets and shrinks a module sitting one line from its cap;
   it changes the meaning of most of the bound/park tickets above.
5. **#2632 cluster** — the durable answer to the evidence problem, and the one whose sandbox
   prerequisites are unmet today.
