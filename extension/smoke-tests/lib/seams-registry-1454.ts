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
