import type { Seam } from "./seams-registry.ts";

/**
 * #1454 — the seams the stale-path-claim fix registered, split from
 * `seams-registry.ts` for the 500-line gate (AGENTS.md §12).
 * `test-seams-wired.ts` concatenates this with `SEAMS`; the assertions are
 * unchanged and still live in the test.
 *
 * Later entries moved here for the same cap: #1765/#1809's
 * `work-driver-base-health-inflight.ts`, which main pushed `seams-registry.ts`
 * past 500 lines to accommodate.
 */
export const SEAMS_1454: Seam[] = [
  {
    // #1454 — the cross-group claim registry. `checkAndRegisterClaims` is the
    // production entry the plan step calls; the exports below are the registry
    // operations that module calls internally (the gate has no other caller —
    // this module owns the claims file) or that the suite pins directly.
    // Declared rather than left to rot into "unwired": each is the subject of
    // a test in test-work-driver-cross-group-conflicts.ts or
    // test-work-driver-stale-path-claims.ts.
    file: "work-driver-path-claims.ts",
    pending: {},
    testOnly: {
      claimStaleReason:
        "the one staleness predicate, exported so the suite pins the age bound and the claimant-terminal rule against an injected `now` and state reader (readClaims calls it in production)",
      CLAIM_STALE_MS:
        "the named age bound; the suite asserts the default and drives the rule at the boundary (the old `_STALE_MS` was declared and read nowhere)",
      CLAIM_STALE_MIN_FLOOR_MS:
        "the 5-minute floor on the age bound; the suite pins it so a hand-edited PI_ENSEMBLE_CLAIM_STALE_MS cannot expire every claim on write",
      readClaims:
        "the liveness-filtered read; the suite asserts prune-on-read reaches the raw file",
      checkCrossGroupClaimsSync:
        "the pure overlap core; pinned by the overlap / normalisation / same-issue cases",
      registerClaim: "the atomic writer; pinned by the register / re-register / prune cases",
    },
    canary: {
      symbol: "checkAndRegisterClaims",
      // #1756 — the plan step's CLAIMS ENTRY. work-driver-plan.ts used to be
      // named here and did import the gate — but only to re-export what the
      // registry already re-exported, so the canary was satisfied by an import
      // that was never a call and a deleted call site stayed green. Name the
      // module that actually calls it: the registry re-exports it from the gate
      // at the top of this file, so this stays a call assertion either way.
      importer: "work-driver-plan-quality-pass.ts",
    },
    selfCall: { symbol: "claimStaleReason", by: "readClaims" },
  },
  {
    // #1454 — the dead-owner sweep's ownership resolution. `runWorktreeSweep`
    // used to guess `.pi/work-state/<basename>.json`, which never matches a
    // multi-workstream tree; `findOwningCycleState` resolves the owner through
    // `pipelineState.worktrees` instead, and the sweep's own loop is its caller.
    file: "work-driver-worktree-sweep.ts",
    pending: {},
    testOnly: {
      findOwningCycleState:
        "worktree-path → owning cycle state; the sweep calls it in production, exported so the suite asserts the multi-workstream name mismatch resolves and path escapes are refused",
      resolveSweepTarget:
        "the path-validation gate; pinned by the traversal / not-our-worktree cases",
      decideSweepAction:
        "the 6-rule ladder; pinned by the live-owner / live-issue / purge / remove cases",
      executeSweepAction: "the purge-vs-remove executor; pinned by the artifact-purge case",
    },
    canary: { symbol: "runWorktreeSweep", importer: "work-driver.ts" },
    // The sweep's own loop is findOwningCycleState's only caller, so the seam
    // additionally asserts the internal call survives inside this module.
    selfCall: { symbol: "findOwningCycleState", by: "runWorktreeSweep" },
  },
  {
    // #1454 — the cross-group park's operator action, split from work-queue.ts
    // for the 500-line gate. #1101 moved `humanActionFor` itself into
    // work-queue-cap.ts, so work-queue-cap.ts is now the production caller —
    // the canary names the module that actually calls it, not the one that
    // used to host the function.
    file: "work-queue-parks-claims.ts",
    pending: {},
    testOnly: {},
    canary: { symbol: "crossGroupAction", importer: "work-queue-cap.ts" },
  },
  {
    // #1101 — the sibling-wait seam, split from work-driver-path-claims.ts for
    // the 500-line gate. The registry re-exports all three and `readClaims`
    // consults `claimWaitsForIssues`; `work-entry-queue.ts` is the queue's
    // setter, which is the wiring this canary pins (the half that shipped
    // inert the first time).
    file: "work-driver-path-claims-siblings.ts",
    pending: {},
    testOnly: {
      siblingClaimWaitSnapshot:
        "#1101 — the negative control for the sibling filter; test-work-entry-queue-wiring.ts. No production caller reads back what its own setter just wrote.",
    },
    canary: { symbol: "setSiblingClaimWait", importer: "work-entry-queue.ts" },
  },
  {
    // #1454 — the claims file's disk layer, split from the registry for the
    // file-size gate. Three reads and one writer, each with a distinct caller:
    // the prune wants the raw rows, the writers want the validated subset, and
    // none of them filters by liveness (that is `readClaims`'s job). All four
    // are called in production from the registry.
    file: "work-driver-path-claims-file.ts",
    pending: {},
    testOnly: {},
    canary: { symbol: "writeClaims", importer: "work-driver-path-claims.ts" },
  },
  {
    // #1454 r3 — the plan-time GATE, split from the registry for the 500-line
    // gate along the seam it already had: the registry owns the file, this
    // module owns what the plan step does with it. `checkAndRegisterClaims` is
    // the production entry (the plan step calls it through the registry's
    // re-export); the two writers are called by the driver's teardown and by
    // the queue, and are pinned by the claims suites.
    file: "work-driver-path-claims-gate.ts",
    pending: {},
    testOnly: {
      releaseClaim:
        "the group-aware teardown writer; pinned by the release / release-group cases in the claims suites — its production callers reach it through the registry re-export",
      // #1756 r2 — the accepted seam that makes the gate's degenerate-conflict
      // guard ASSERTABLE (no production read can produce that list, so a forged
      // registry would only test the forgery). `undefined` in production; never
      // set from `src/`. Pinned by test-work-driver-claims-gate-parks.ts.
      setClaimsConflictsForTests:
        "#1756 r2 — inject the conflict list the gate judges, so the fail-closed guard for an unreadable conflict is asserted rather than merely present (test-work-driver-claims-gate-parks.ts)",
    },
    canary: {
      symbol: "checkAndRegisterClaims",
      // #1756 — the call moved with the plan-quality tail into
      // work-driver-plan-quality-pass.ts. work-driver-plan.ts used to be named
      // here and to import the gate only to re-export what the registry already
      // re-exported: the canary passed on an import that was never a call, so
      // deleting that call site would have stayed green. Name the caller.
      importer: "work-driver-plan-quality-pass.ts",
    },
  },
  {
    // #1762 — the CONSOLIDATED-only tally harvest (a script's `failed checks (N)`
    // block with its names indented beneath it). `consolidatedAssertionLines` in
    // `work-driver-verify-record.ts` is its production caller — the ONLY one, since
    // the #1808 fix round moved the harvest out of `assertionLines`, which every
    // per-worktree route reads.
    //
    // #1808 round — the entry lives in this split file, not beside the other two
    // verify layers in `seams-registry.ts`: that file reached 501 lines with the
    // `SHAPE_NAMES_A_CHECK` declaration added, so the 500-line gate (AGENTS.md §12)
    // is what moved it, not a different classification. Nothing about the seam
    // changed.
    file: "work-driver-verify-tally.ts",
    pending: {},
    canary: { symbol: "harvestConsolidatedTallies", importer: "work-driver-verify-record.ts" },
  },
  {
    // #1841 — the indented detail lines a `FAIL  <description>` header prints
    // beneath it. `assertionLines` in `work-driver-verify-record.ts` is its one
    // production caller, and it calls it on BOTH routes (per-worktree and
    // consolidated), which is what separates it from the consolidated-only tally
    // harvest above. Pinned by the FAIL-header cases of the corrective-decide and
    // shape suites.
    file: "work-driver-verify-header-detail.ts",
    pending: {},
    testOnly: {
      HEADER_DETAIL_MAX:
        "the per-header line cap; the j-1841 suite asserts it against the corrective round's own CORRECTIVE_MAX_LINES so the harvest never builds evidence the reader slices away (#1841 round 3)",
      HEADER_DETAIL_SCAN_MAX:
        "the per-header candidate walk cap; pinned by the j-1841 suite so a gate that prints a document under one header costs a bounded scan",
    },
    canary: { symbol: "harvestHeaderDetails", importer: "work-driver-verify-record.ts" },
  },
  {
    // #1454 r3 — the operator sentence for a refused claims registration,
    // split from work-driver-explain.ts for the 500-line gate (the same seam
    // -other/-lens/-verify use). Dispatched by explainCap's exhaustive switch;
    // the refusal text and the named cap are pinned by
    // test-work-driver-claims-refusal.ts.
    file: "work-driver-explain-claims.ts",
    pending: {},
    testOnly: {},
    canary: { symbol: "explainClaimsLock", importer: "work-driver-explain.ts" },
  },
  {
    // #1765 / #1809 — the single-flight registry that keeps the base-health probe
    // off the branch step's critical path. `startBaseHealthProbe`,
    // `awaitInflightBaseHealth` and `peekBaseHealthProbe` are production callers'
    // entry points (the branch step registers, the develop gate consults); the two
    // below exist only so a test can observe and reset the Map the probe lives in.
    // The suite shares one module instance, and a probe left registered by one case
    // would be JOINED by the next and answer for a base it never checked out — so
    // the counter and the clear are not conveniences, they are what makes the
    // registry observable at all. Split from seams-registry.ts for the 500-line
    // gate (AGENTS.md §12); nothing about the seam changed.
    file: "work-driver-base-health-inflight.ts",
    pending: {},
    testOnly: {
      inflightBaseHealthCount:
        "#1809 — test-base-health-inflight.ts (registration, settle, single-flight, identity, the redact and no-sentinel cases) asserts the Map holds what it should and nothing else",
      clearBaseHealthInflight:
        "#1809 — test-base-health-inflight.ts and test-verify-base-health-channels.ts reset the registry between cases; test-verify-base-health-probe.ts between fixtures",
    },
    canary: { symbol: "awaitInflightBaseHealth", importer: "work-driver-verify-aggregate.ts" },
  },
  {
    // #2649 — the prepared selection context. `prepareVerifySelection` reads the tree
    // once (roster, graph, always-run set, literal index) so a caller that asks the
    // selector many questions of one tree pays for one read, not one per question; the
    // selector's own suites are its caller today and production keeps the directory
    // form, whose answers are asserted identical to the context form's by
    // test-verify-select-real-tree.ts. Declared, not left to rot: the reachability the
    // gate can see is the selector module's own call, and the context's own exports are
    // what the suite pins.
    file: "work-driver-verify-select-context.ts",
    pending: {},
    testOnly: {
      selectVerifyTestsFromContext:
        "the context entry of the selector; the real-tree suite asserts it answers every changed set exactly as the directory form does, and that a context keeps the switch verdict it was built under",
    },
    canary: { symbol: "prepareVerifySelection", importer: "work-driver-verify-select.ts" },
  },
  {
    // #1762 round 1 — the vocabulary the two verify readers share, hoisted out of
    // the classifier/strip pair so neither imports the other (the module graph is a
    // DAG). `splitLines` is called in-module by `failureLines` and `firstInnerFailure`
    // and has production readers in `exec-error`, `consolidation-classify` and
    // `verify-record`; `LEADING_SEPARATOR` is read by the residue strip. Both are
    // declared test-only because their reachability is a wiring fact the seam gate
    // cannot see through a re-export, and each is pinned by the shape suite.
    file: "work-driver-verify-support.ts",
    pending: {},
    testOnly: {
      splitLines:
        'the one line-break split (\r\n, \r, \n) every verify reader shares; test-verify-failure-shapes-b-1762.ts pins the \r case that split("\\n") used to miss',
      // #1762 round 2 (B3) — the offsets variant, and the reason `splitLines`
      // cannot serve a reader that keeps its own offset: it discards the separator,
      // so the caller cannot see that `\r\n` is two characters and an advance of
      // one drifts a character per line.
      splitLinesWithOffsets:
        "splitLines plus each piece's offset in the original text, asked by lastFailureIndex in work-driver-exec-error.ts and pinned directly by test-verify-failure-shapes-d-1762.ts (the \r\n drift case that anchored a tail one character early)",
      LEADING_SEPARATOR:
        "the stream-separator padding both the cut and the residue strip remove; pinned by test-verify-failure-shapes-b-1762.ts (the `: : : ` padding case)",
    },
    canary: { symbol: "splitLines", importer: "work-driver-verify-failures.ts" },
  },
  {
    // #1762 round 3 — the non-assertion predicate, now exported because the
    // wrapper's inner lines used to bypass it: `extractSpecificAssertion` applies
    // it only to the SINGLE-LINE stream it judges, and `verify-record`'s
    // `assertionLines` unwraps a multi-line stream itself. Without one shared
    // owner, a credential printed inside a harness wrapper reached the corrective
    // round, the handoff and the forge comment. Registered the way the table above
    // is: production readers exist, so the gate needs the declaration to see them.
    file: "work-driver-consolidation-classify.ts",
    pending: {},
    testOnly: {
      isNonAssertionLine:
        "the marker/echo/secret veto, applied by extractSpecificAssertion in-module AND by verify-record's assertionLines on every unwrapped inner line; test-verify-failure-shapes-b-1762.ts pins the inner-secret and inner-echo cases",
    },
    canary: {
      symbol: "classifyConsolidatedVerifyFailure",
      importer: "work-driver-integrate-verify.ts",
    },
  },
  {
    // The kept-spec store. Every row a filing writes lands under one directory, so the
    // store is only assertable through the bytes on disk and one injected reader: the
    // read bound has no other observable (Bun's ESM namespaces cannot be patched).
    file: "plan-kept-spec.ts",
    pending: {},
    testOnly: {
      FIND_KEPT_SPEC_MAX_READS:
        "the ceiling on how many kept files one lookup opens; the bound rows in test-plan-kept-spec-read-bound.ts count opens through the reader seam against it",
      getKeptSpecReader:
        "the kept-file reader the lookup calls; exported so the bound is countable (test-plan-kept-spec-read-bound.ts)",
      setKeptSpecReader:
        "installs the counting reader for the bound rows (test-plan-kept-spec-read-bound.ts)",
    },
    canary: { symbol: "claimKeptSpec", importer: "plan-kept-filing.ts" },
  },
  {
    // The confirm-side filing of a kept spec: the one pass that files bytes a failed
    // filing left behind, and the claim marker that keeps it to exactly one create.
    file: "plan-kept-filing.ts",
    pending: {},
    testOnly: {
      RECENT_KEPT_CLAIM_MS:
        "the window a kept claim marker blocks a second confirm; the marker rows in test-plan-kept-spec-title.ts age a marker against the constant itself rather than a copy of its length",
    },
    canary: { symbol: "fileKeptSpec", importer: "plan-confirm.ts" },
  },
];
