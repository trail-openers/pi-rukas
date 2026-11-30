---
title: "Tickets"
sources: []
verified_at: 8a08abc640c5
---
# Tickets

> Automatically generated and not verified. Generated 2026-11-30.

The ticket history as of 2026-11-30; the factory adds to it as work lands.

## Open

- #2730 tehas control
- #2728 Bug: A pull request can be opened and get zero workflow runs, so its checks report nothing and the merge gate has no executed CI evidence to verify
- #2724 comments.json: a host source, and items with no comment id (refresh, host)
- #2723 work-lean: forge-less and runner-probe stops come back as crashed with no handoff body
- #2722 work-lean: a specify child commits red tests but never calls submit_tests, and the retry starts from scratch
- #2721 work-lean: the direct fold reverts every source file when verify.testGlob names a source extension
- #2719 Bug: A verify-loop run that fails mid-case abandons generated timing fixtures in the tracked, non-gitignored smoke-tests/fixtures/verify-loop directory; give the harness an owning sweep and a guard that a generated fixture is never tracked
- #2718 Bug: The /work adversarial fix round reports a VIOLATION and fails an unrelated cycle because untracked agent scratch at the repository root is visible to the caller-repository snapshot
- #2716 Bug: Fix the lean handback comment so a run that recorded a step reason never posts "the run ended without recording why"
- #2713 docs: the no-spec row of headless.md still promises a decline comment and a handoff body
- #2711 Bug: Fix the lean engine's unreachable review path: a run whose direct attempt delivers a green head hands back at review because the review acceptance check only recognises decided verify steps and ignores the direct gate's green answer
- #2707 Bug: Stop a degraded plan run from being filed verbatim from the investigation cache: derive fileable from angle health so a barrier holding degraded angles cannot replay into a filed spec
- #2705 feat: Name degraded plan angles to the operator: a degradedAngles field on PlanResult rendered on the INVESTIGATION STATUS surface with cost figures, and one bounded re-ask of a degraded angle that fails closed when dispatch caps are off
- #2704 Bug: Make the plan gap gate and the filed spec honest about degraded angles: per-angle delivery in the round-1 findings summary, degraded prose excluded from the References fallback and the Technical Context section
- #2701 Bug: Fix the plan driver's angle delivery check: an angle child that made tool calls but emitted zero structured report_plan_item items must be recorded as degraded (not ok) at the plan-investigate.ts barrier; the gap gate must see per-angle delivery; a
- #2693 Bug: Fix the public-hygiene push guard so that a publish it cannot resolve is refused with the failing git read named (which invocation, which source, which cwd, git's own stderr and exit), surfaced under PI_ENSEMBLE_DEBUG and as traceWarn when the
- #2692 Bug: direct seat brief asks for the smallest change and no tests
- #2691 Bug: direct step verify gate has no wall and costs 40 minutes
- #2686 Bug: lean commits fail on a host without a git identity
- #2679 Bug: consolidated verify reports an environment fault as a failure
- #2676 feat: lean tries a direct build attempt before freezing tests
- #2672 Bug: Publish guard refuses clean pushes and commit-tree publishes
- #2671 chore: Harden the recent lean and develop gate changes
- #2670 Bug: Lean review spends its whole budget in one adversarial dispatch
- #2666 Bug: probeTierAtBase should run the project setup hook: the baseline tier probe provisions its base checkout with symlinked deps only, so on a project whose tier needs what .pi/worktree-setup generates the probe answers red and every run hands back at
- #2655 Bug: AGENTS.md grants agents squash-merge authority but .pi/merge-authors vetoes by PR author identity, so a fully-gated PR by a non-listed author parks forever
- #2654 Bug: a zero-case verify roster hands the cycle back at verify
- #2651 Bug: a red verify runs the whole suite about four times back to back
- #2648 Bug: a running verify is never bounded by the time left to the deadline
- #2646 Bug: a killed verify run leaves no per-test evidence of where it was
- #2643 feat: Audit spine: roster, completion state and rollback
- #2642 feat: Audit spine: image, offline proof and tamper CI
- #2641 Bug: a created GitLab issue is reported as a create error
- #2640 feat: Audit spine: adapter family and versioned parsers
- #2639 Bug: a fixture line in test output becomes a gate failure's evidence
- #2637 feat: Audit spine: evidence-citation gate and refutation verifier
- #2636 feat: Audit spine: synthesis, GitHub evidence, report and docs
- #2635 feat: Audit spine: collector core and trust boundary
- #2632 EPIC: Evidence-first audit with a harness-enforced evidence spine

## Closed

- #2706 Bug: Specify issue #2695: give each verify-loop timing test process its own generated fixture names in smoke-tests/lib/verify-loop-timing-harness.ts so test-verify-loop-timing.ts and test-verify-timing-ceiling-channels.ts cannot delete each other's
- #2703 Bug: Record a degraded delivery verdict at the plan investigation barrier: an angle dispatched ok with no errorStop and no kill cause that produced zero schema-valid structured items is recorded ok:false with a new degraded failure string, while the
- #2700 Bug: Fix the public-hygiene push guard so that a publish it cannot resolve is refused with the failing git read named (subcommand, source string, cwd, and git's own stderr/exit on the non-zero arm), surfaced under PI_ENSEMBLE_DEBUG and as an ungated
- #2697 Bug: fix(plan): judge angle delivery, not tool-call presence
- #2695 Two verify-loop timing tests delete each other's generated fixtures when run in parallel
- #2689 Developer prompt: run pi-lens LSP diagnostics on changed files when available
- #2680 Bug: builder never files a claim for one wrong frozen test
- #2677 Forward pi-lens to developer children only, with its file rewrites off
- #2668 feat: Lean repairs a wrong frozen test once instead of handing back
- #2667 Bug: Lean hands back a verified-green head when review fails
- #2664 chore: Implement trail-openers/pi-rukas#2657: retire five lean switches that ship default-on in extension/src/lean — PI_ENSEMBLE_LEAN_SPECIFY_GAP_HANDBACK, PI_ENSEMBLE_LEAN_PROJECT_ROSTER, PI_ENSEMBLE_LEAN_RUNNER_PREFLIGHT, PI_ENSEMBLE_LEAN_PREFIX_HEAD,
- #2663 chore: Retire every lean switch that has shipped default-on — remove PI_ENSEMBLE_LEAN_HANDBACK_NET_GIT and PI_ENSEMBLE_LEAN_BUILD_ISSUE_PROSE from extension/src/lean, keeping the on arm and deleting each reader module, the off arm, and the off-arm-only
- #2662 A 0.16 tag carrying the lean fixes, for tehas 2.2
- #2661 Bug: A wasted build turn gets a bounded re-ask before exhaustion
- #2660 Bug: A lean build step's child bound ignores the cycle deadline
- #2657 chore(lean): retire five switches that ship on (keep the on arm)
- #2650 Bug: lean hands back when a preservation criterion has no red test
- #2649 Bug: the verify test selection falls back to the full suite too often
- #2644 Bug: a hung model request outlives lean's deadline and loses the work
- #2638 Bug: helper children can read the forge config files that hold tokens
- #2634 Bug: lean's pre-verify steps leave no time for review
- #2633 Bug: the full-tier skip misses a roster with a two-word report flag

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
