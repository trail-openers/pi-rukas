/**
 * headless/inputs-lean — the `PI_ENSEMBLE_LEAN_*` rows of the `HEADLESS_INPUTS`
 * list, imported and spliced into place by `inputs-b.ts`.
 *
 * Split out along the same alphabetical seam the inventory is sorted on, for the
 * §12 file-size cap, and following the precedent `inputs-c.ts` sets: `inputs.ts`
 * and `inputs-b.ts` hold the inventory in order and this module holds one
 * contiguous family of rows, spliced at the position the list's own collation
 * puts them so the exported array stays sorted by name. Every row is judged
 * identically by `test-headless-inputs.ts` whichever module carries it.
 *
 * The rows live together because they share a reader convention as well as a
 * prefix: each is one exported predicate in `extension/src/lean/`, read at CALL
 * time, whose only off value is the literal `"0"` (`LEAN_DETECT_VERIFY` and the
 * `LEAN_DIRECT_BRIEF_EDGES` experiment are off by default and on only at
 * `"1"`). A name goes here when its reader lives under `lean/`; the builders are
 * `entry.ts`'s.
 */

import { type HostInput, flag, input, int, ms } from "./entry.ts";

/** The lean switches, in the list's order. */
export const HEADLESS_INPUTS_LEAN: readonly HostInput[] = [
  // The shape a `build` child is INVITED to claim about its frozen contract: on, the builder's instructions and
  // the `report_blocked` tool text name two claim shapes — frozen tests that cannot all pass together, and one
  // frozen test the builder believes is wrong or cannot be satisfied for a reason the problem statement
  // contradicts — where the release named only the first, so a builder handed a single wrong test quit without
  // ever entering the repair round. What is BELIEVED is untouched by this knob: the driver still re-runs the
  // named files with the project's own `verify.test` itself and honours the claim only on a red it watched at
  // the builder's head with bytes still matching the freeze, and the child's reason is recorded and shown,
  // never classified. `0` is the ONLY off value: the prompt sentence, the tool description and its parameter
  // descriptions, and the blocked step record are then the bytes of the release before the second shape existed
  // (`fixtures/lean-state/blocked-single-claim-off-2680.json`, compared by
  // `test-lean-blocked-single-claim-off-arm.ts`). Read at call time in the two processes that render the texts
  // — the parent builds the prompt, the child loads the companion — and the dispatch site stamps the parent's
  // reading onto that child's environment, so a child always answers like the process that dispatched it. The
  // reader is `leanBuildBlockedSingleClaimEnabled` in lean-blocked-single-claim-switch.ts; the wording is
  // blocked-claim-invitation.ts.
  flag("LEAN_BLOCKED_SINGLE_CLAIM", true),
  // A build child whose recorded turn ended at the model's output-token limit with no tool call — or
  // one clean turn with no tool call and nothing for the change fold to commit — is asked for ONE more
  // turn in its own session, through the same continuation seam the review fixer's wave uses, before
  // the step writes `exhausted: the developer produced no change`. The detector reads the child's own
  // recorded `stopReason`, its own tool calls and the FOLD's answer, never its prose; a kill cause, an
  // error stop, a budget the step's ceiling already fired, any tool call, or a child whose session path
  // is gone takes today's path. `0` restores today's behaviour byte for byte — no detection, no ask,
  // and the exhausted reason keeps its bytes. The ask is one extra developer cost row and no bound,
  // budget or ceiling changes. The reader is `leanBuildReaskEnabled` in build-reask.ts.
  flag("LEAN_BUILD_REASK", true),
  // Default OFF, on only at `1`: a repo with neither `.pi/work.json` nor `.pi/verify-cmd`
  // gets verify tiers detected at the base (pytest, or a package.json test script) instead
  // of `ready`'s setup refusal — the refusal a host's driver fallback keys on. The shared
  // loader also hands it to classic /work's command-criteria tier. The reader is
  // `leanDetectVerifyEnabled` in lean/config-detect.ts.
  flag("LEAN_DETECT_VERIFY", false),
  // EXPERIMENT switch, default OFF, on only at `1` so an A/B arm can set it per run: the direct seat's
  // brief drops "no guards ... for states that cannot occur" for a sentence asking for every case and
  // error path the issue describes or implies, and leads the issue section with the issue text as the
  // primary statement and the criteria as its summary. Off is the brief byte for byte
  // (`smoke-tests/fixtures/lean-direct/direct-prompt-brief-edges-off.txt`). The reader is
  // `leanDirectBriefEdgesEnabled` in lean-direct-brief-edges-switch.ts, read when the brief is built.
  flag("LEAN_DIRECT_BRIEF_EDGES", false),
  // Whether the direct attempt's OWN green certifies the head it delivered — the rule lives in
  // lean-certified-head.ts, which `review`'s acceptance table, its entry guard and `publish`'s push
  // all read. `0` puts the rule of the release before the direct mode certified back: only a
  // `verify` green certifies, so a direct-delivered head cannot reach review or publish on the
  // direct gate's word alone. Read at CALL time. The reader is `leanDirectCertifyEnabled` in
  // lean-direct-certify-switch.ts.
  flag("LEAN_DIRECT_CERTIFY", true),
  // The direct seat's brief asks for a COMPLETE fix of the problem statement and every criterion and
  // lets the seat write and run tests of its own to check it; the fold still reverts every test file,
  // so the delivered head stays source only. `0` restores the "smallest change, no test file" brief
  // byte for byte (`smoke-tests/fixtures/lean-direct/direct-prompt-off-arm.txt`). The reader is
  // `leanDirectCompleteFixEnabled` in lean-direct-complete-fix-switch.ts, read when the brief is built.
  flag("LEAN_DIRECT_COMPLETE_FIX", true),
  // Default OFF, on only at `1`: on a direct-only run the one proof reviewer is bought as soon as the
  // direct head exists and runs beside the direct gate; the direct step waits only for the gate. The
  // review step claims its reply only when head, base, issue body and config are unchanged, no ref
  // moved but by publish's push, and the child answered within its bounds; otherwise it aborts it,
  // deletes its scratch tree, bills its row and reviews serially (`earlyDiscarded=<why>`). One per
  // run, only where the process may use at least 4 cores (a count, not load), no clock of its own.
  // Recorded on `directVerify.earlyReview` and `.pi/lean-state/<issue>-early-review.jsonl`. Off, the
  // record and the reviewer's brief are the serial ones byte for byte. The reader is
  // `leanDirectEarlyReviewEnabled` in lean-direct-early-review.ts.
  flag("LEAN_DIRECT_EARLY_REVIEW", false),
  // ONE plain build attempt at the problem statement BEFORE `specify` freezes any test: a seat with
  // no frozen tests and no `report_blocked` valve, folded under a source-only rule, whose own verify
  // pass is recorded as telemetry and never routes. A head it made ships as a draft straight to
  // `review`; nothing kept falls through to `specify`, the route every run took without this step.
  // `0` restores that route byte for byte. The reader is `leanDirectFirstEnabled` in
  // lean-direct-first-switch.ts, read once at run creation and stamped on the run.
  flag("LEAN_DIRECT_FIRST", true),
  // The direct gate's wall, in milliseconds: the telemetry gate over a delivered direct head stops
  // starting legs past it and cuts a running leg at it, recording `unknown` with the wall named; the
  // head is delivered either way. Absent or `0` is no wall (#2759; absent was ten minutes). The
  // reader is `directGateWallMs` in lean-direct-gate-wall.ts.
  ms("LEAN_DIRECT_GATE_WALL_MS", null),
  // A direct child cut at its output cap (`stopReason: "length"`) with an unchanged tree is re-bought
  // once under the step's re-buy purse, its brief ending with a note to reason briefly and edit early.
  // `0` lets the empty tree fall through. The reader is `leanDirectLengthRebuyEnabled` in
  // lean-direct-length-rebuy.ts.
  flag("LEAN_DIRECT_LENGTH_REBUY", true),
  // After the direct proof review (LEAN_DIRECT_PROOF_REVIEW below), its proven HIGH/CRITICAL
  // regressions (red at the head, green at the base) are fixed (red at the base too is disclosed) in
  // a loop bounded by progress: a witness child first writes checks of the behaviour the issue asks for
  // (red at the base, green at the head; with none the head is not moved), then one fixer per round in
  // the run's worktree, a round kept only when a blocking check turns green, no witness, green check or
  // guard turns red and the direct gate is no worse; a `DISPUTE:` quoting one complete sentence of the
  // issue takes a finding out. The second round in a row without progress ends it. `0` is the disclose-only review. The reader is `leanDirectProofFixEnabled` in
  // lean-direct-proof-fix.ts.
  flag("LEAN_DIRECT_PROOF_FIX", true),
  // A direct-only run's review is ONE reviewer that writes a check per finding in a scratch tree; the
  // driver runs each check three times and discloses every finding; the head moves only through
  // LEAN_DIRECT_PROOF_FIX above. `0` runs the adversarial + six-lens review. The reader is
  // `leanDirectProofReviewEnabled` in lean-direct-proof-review.ts.
  flag("LEAN_DIRECT_PROOF_REVIEW", true),
  // `review` judges a delivered direct head (no decided `verify` exists on that route) instead of
  // refusing it at its certified-head guard; such a run then reports at `handback` after either
  // review verdict, because `ci`/`land` need a verified head. `0` restores the refusal. The reader is
  // `leanDirectReviewEnabled` in lean-direct-review-switch.ts.
  flag("LEAN_DIRECT_REVIEW", true),
  // A blocking review of a direct-only run is REPORTED: no fix wave, nothing pushed, and the step
  // names the block. `0` runs the one fix wave. The reader is `leanDirectReviewReportOnlyEnabled`
  // in lean-direct-review-switch.ts.
  flag("LEAN_DIRECT_REVIEW_REPORT_ONLY", true),
  // A review fixer whose last turn ended at the model's output-token limit with no edit made is
  // continued ONCE, in its own session, in its own tree behind the same write fence, before the wave
  // is judged "produced no change". The detector reads the child's own recorded `stopReason` and its
  // own recorded tool calls, never its prose; a kill cause, a fired budget, or a result that cannot
  // say either way takes today's path. `0` restores today's behaviour byte for byte — no detection,
  // no continuation, and the no-change cause, the handback body and the headless `failure.message`
  // unchanged. The continuation is one extra fixer cost row inside the same wave; no bound, budget or
  // token cap changes. The reader is `leanFixerTruncationReaskEnabled` in
  // fixer-truncation.ts.
  flag("LEAN_FIXER_TRUNCATION_REASK", true),

  // How wide the roster's head run reaches over the project's `verify.full` tier: on, the tier may end in
  // one directory of the tree the roster scanned, sparing a duplicate whole-suite run. The reader is
  // lean/full-tier-operand-switch.ts; the comparison is lean/verify-suite-command.ts.
  flag("LEAN_FULL_TIER_OPERAND", true),
  // The share of the cell budget the steps BEFORE the first verify may spend together. The
  // number is a whole percent, 0 to 100, and the shipped default is 40; `0` is the ONLY off
  // value — the rule short-circuits there, so it puts the pair back on its per-child ceilings
  // alone rather than bounding it at zero. Anything that is not a whole
  // percent in range (`40.5`, `101`, `abc`, empty) reads as the default, not as off. The reader
  // is `leanPreVerifySharePercent` in lean/pre-verify-share-switch.ts; the bound it feeds — the
  // no-dispatch stop on `specify`'s retry and the `challenge` skip with its recorded reason — is
  // lean/pre-verify-share.ts. It never cuts a child already running.
  // The caller's word on whether this `work-lean` run may merge, for a host that cannot pass `--merge`. Unset
  // is "not stated". The verb takes it out of its environment before anything starts. The reader is
  // `takeCallerMerge` in lean-caller-merge.ts.
  input("LEAN_MERGE", "enum", null, "cycle", { values: ["allowed", "never"] }),
  // A blocked build report the driver PROVED buys ONE blind specify-adversary round to correct the frozen
  // test before the run hands back. `0` restores the handback byte for byte. The reader is
  // `leanOracleRepairEnabled` in lean-oracle-repair-switch.ts, read once at run creation.
  flag("LEAN_ORACLE_REPAIR", true),
  int("LEAN_PRE_VERIFY_SHARE", 40),
  // #2202 — containment for the probe's parent directory: `"0"` skips the realpath
  // check that the folder the write goes into lies inside `realpath(worktree)`, so a
  // base-committed `verify.testDir` that is really a symlink out of the checkout
  // receives the probe. On, such a parent is refused and the probe falls back to the
  // worktree root (itself containment-checked, and infrastructure if THAT fails).
  // The reader is `leanPreflightProbeContainEnabled` in the same module.
  flag("LEAN_PREFLIGHT_PROBE_CONTAIN", true),
  // The bound on ONE model request inside a lean step. The engine checks the cycle deadline only
  // BETWEEN steps, so a request hung INSIDE one outlives it and the harness's outer wall takes the
  // cell. Quiet for the window with no tool call in flight is aborted through the same
  // `AbortController` the turns/tokens levers use, and reads back as their `budget` verdict
  // (`limit: "stall"`). The window is derived — the handoff allowance plus the review reserve,
  // clamped to what the deadline leaves — and never configured. `0` is the ONLY off value, which
  // returns a hung request to the outer wall alone. The reader is `leanRequestStallEnabled` in
  // request-stall-policy.ts, which also derives the window; lean-step-bound.ts pins the lean
  // reserve into it (`stepDispatchArms`) and lean/step-budget.ts arms it.
  flag("LEAN_REQUEST_STALL", true),
  // A `review` step that THROWS over a head the run's own gate certified used to end the
  // run on the engine's bare error path: no reporting step, so the certified head was
  // neither shipped nor named. On, that run is routed into the reporting step, which
  // rewinds origin to the certified head under the existing lease and keeping-ref rules
  // (or records it as the unshipped head with the refusal's own reason and pushes nothing),
  // writes the four existing head fields, and says why review did not complete. The run
  // still ends handed-back at exit 10: there is no publish and no ci arm for a head whose
  // review did not complete, and no such head ever lands. `reviewComplete` stays false from
  // the review step's own record, and the handback keeps its draft state, so no cap string
  // is added. `0` is the ONLY off value, and off the step record, the handback comment body
  // and the result document's `issues` entries are the bytes of the release before the knob
  // (`test-lean-review-incomplete-head-off-arm.ts` pins that against a golden captured from
  // the base commit). The reader is `leanReviewIncompleteHeadEnabled` in
  // lean-review-incomplete-head-switch.ts; the rule is lean/handback-heads.ts and the route
  // is lean/engine.ts.
  flag("LEAN_REVIEW_INCOMPLETE_HEAD", true),
  // The roster's base checkout runs the project's `.pi/worktree-setup`, as the run's own worktree
  // does. `0` symlinks dependencies only, as before. The reader is `leanRosterBaseSetupEnabled` in
  // lean/roster-base-setup-switch.ts.
  flag("LEAN_ROSTER_BASE_SETUP", true),
  // The roster may judge a tier's failing line by the LOCATION of the test it names, not by its exact
  // report label alone — the shape a pytest/cargo/go runner leaves unjudged today. `0` restores the
  // label-only comparison byte for byte. The reader is `leanRosterTierLocationEnabled` in
  // lean/project-roster-switch.ts; the rule is lean/verify-roster.ts.
  flag("LEAN_ROSTER_TIER_LOCATION", true),
  // Set by the `work-lean` verb for as long as its run lasts, never by a host: a verb that finds it refuses
  // `--merge allowed` (lean-caller-merge.ts).
  flag("LEAN_RUN", false, "internal"),
  // Where a lean run's contract comes from when its issue carries no `pi-spec v1`
  // block: `require` (the default) declines, exactly as every run before this knob
  // existed; `derive` sends the prose to one bounded read-only child, which returns
  // a block the run then validates as though an author had written it. An invalid
  // value is a refusal, never the default — a typo that quietly fell back to
  // `require` would decline tickets the operator meant to run. The reader is
  // `resolveSpecIntake` in lean/spec-intake-switch.ts.
  input("LEAN_SPEC_INTAKE", "enum", null, "cycle", { values: ["require", "derive"] }),
  // A `specify` child may declare a criterion it intends to KEEP working — `submit_tests` carries
  // `preserves: true` — and the file the step froze for it is then a must-pass file rather than the
  // coverage gap that ended the run: a criterion that states behaviour which already holds has no red
  // test to write. The declaration is untrusted like every other submitted field, a run whose every
  // criterion is preserved still hands back, and the ids are disclosed by name in the handback and the
  // PR body. `0` is the ONLY off value: the `submit_tests` schema, the specify prompt and the step's
  // recorded outcome are then the bytes from before the field existed, so the declaration is neither
  // offered nor read. The reader is `leanSpecifyPreservesEnabled` in
  // lean-specify-preserves-switch.ts; the rule is specify-preserves.ts.
  flag("LEAN_SPECIFY_PRESERVES", true),
  // #2660 — the bound a lean step's CHILD may be given, read against the run's cycle
  // deadline. The engine consults the deadline only BETWEEN steps and the cycle clock
  // `spawn-child-bound.ts` clamps against is recorded by `/work` alone, so a step still
  // running and still emitting when the deadline passed bounded itself by nothing: the
  // panel's cells overran the line past the child grace until the outer wall took the
  // cell. At arm time the child gets the smaller of its configured minutes and what the
  // deadline leaves outside the handoff allowance, so the kill lands before the line and
  // the handback keeps its allowance. Inert — and it says which on the trace — with no
  // deadline, with `PI_ENSEMBLE_DISPATCH_CAPS=0`, or at this switch's `0`, the ONLY off
  // value, which leaves the bound exactly the configured minutes. The reader is
  // `leanStepDeadlineBoundEnabled` in lean-step-deadline-bound-switch.ts; the derivation
  // is lean-step-bound.ts and lean/step-budget.ts arms it.
  flag("LEAN_STEP_DEADLINE_BOUND", true),
];
