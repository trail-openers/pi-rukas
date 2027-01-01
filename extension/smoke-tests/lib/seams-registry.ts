/**
 * seams-registry — the seam table `test-seams-wired.ts` enforces, split out of
 * it for the 500-line gate (AGENTS.md §12).
 *
 * One entry per module that shipped as a wired seam: which exports are declared
 * test-only or pending, and the canary symbol whose import proves the seam is
 * still reachable from production. Adding a module to this list is the whole
 * of registering it; the assertions live in the test.
 *
 * Entries grouped by subsystem live in their own `seams-registry-<group>.ts` and are spread
 * back into `SEAMS` below, so one table is what every consumer sees however it was added.
 */

import { SEAMS_CONTINUATION, type SeamLocator } from "./seams-registry-locate.ts";
import { SEAMS_MERGE_LEDGER } from "./seams-registry-merge-ledger.ts";
import { SEAMS_SPAWN_CONFIG } from "./seams-registry-spawn-config.ts";

export interface Seam {
  file: string;
  /** Exports with no production caller yet, each naming the issue that will wire it. */
  pending: Record<string, string>;
  /**
   * Exports that exist for testability: called from inside their own module,
   * exported so the pure core can be asserted directly. Legitimate, but only
   * while a test actually calls them — an entry here whose test disappears is
   * dead code wearing a label, so each one is checked against the suite.
   */
  testOnly?: Record<string, string>;
  /**
   * A symbol known to be wired today. If this stops being imported the seam has
   * lost its production reachability — exactly the state this file exists to
   * make visible.
   */
  canary: { symbol: string; importer: string };
  /**
   * #1454 — a symbol whose ONLY caller is inside its own module (the read
   * filter, the sweep loop). The canary excludes the seam's own file, so a
   * self-call cannot satisfy it; this field asserts the internal call site
   * still exists, which is the reachability claim the canary cannot make.
   */
  selfCall?: { symbol: string; by: string };
  /** See `SeamLocator`: how a seam whose caller sits in a subdirectory is judged. */
  locate?: SeamLocator;
}

export const SEAMS: Seam[] = [
  {
    // #1308 — the generic decision seam. The policy judge (S2) is its first
    // production caller; the shadow seams (S3/S4) reach it via decision-shadow.ts.
    file: "decision-seam.ts",
    pending: {},
    canary: { symbol: "decide", importer: "work-driver-policy.ts" },
  },
  {
    // #1308 S3 — fire-and-forget decisions for the shadow seam. The
    // failure-cause owner is its caller; index.ts attaches the session model.
    // (#1187 removed the S4 security-open-point seam.)
    file: "decision-shadow.ts",
    pending: {},
    // #1393 — the throttle and the in-flight counter are module-private state;
    // these observe or drive it so the leak and the throttling are assertable at
    // all (before, nothing read `inFlight`, so the leak was invisible by
    // construction). `EXACT_RULE_MATCH` names the field an exact-match record
    // carries, so the taxonomy and its tests cannot drift apart.
    testOnly: {
      EXACT_RULE_MATCH: "#1393 — the record's marker is derived from this constant",
      SKIP_WINDOW_MS: "#1393 — the throttle window the skip test advances a clock past",
      __setSkipClockForTests: "#1393 — test-decision-shadow-seams.ts",
      __inFlightForTests: "#1393 — test-decision-shadow-inflight.ts",
      __resetShadowForTests: "#1393 — both shadow tests",
      __acquireSlotForTests: "#1393 — test-decision-shadow-inflight.ts",
      __exactInFlightForTests: "#1393 — test-decision-shadow-exact-bound.ts",
    },
    canary: { symbol: "shadowDecide", importer: "work-driver-failure-taxonomy.ts" },
  },
  {
    // #1020 — the host seam. piSessionHost is the only Pi-touching driver
    // surface; commands.ts is its production caller.
    file: "work-driver-host.ts",
    pending: {},
    canary: { symbol: "piSessionHost", importer: "plan-tool.ts" },
  },
  {
    // #1247 — the process-level origin trackers; index.ts is the production caller.
    file: "exit-cause.ts",
    pending: {},
    testOnly: {
      // The suite shares one module instance, and a signal / stdin EOF cannot be
      // injected into it from inside a test.
      resetExitCauseForTesting: "#1247 — test-exit-cause.ts, test-work-driver-session-shutdown.ts",
      recordExitCauseForTesting: "#1247 — first-writer-wins case; test-exit-cause.ts",
    },
    canary: { symbol: "armExitCause", importer: "index.ts" },
  },
  {
    // S4a (#1162) — the workflow-state persistence seam. markInterrupted is
    // called by the headless runner (headless/run.ts, #1024).
    file: "workflow-state.ts",
    pending: {
      requestInterrupt: "#1024 \u2014 set by markInterrupted; has no caller of its own",
      // #2950 — markInterrupted's only production caller was the classic
      // queue's single-entry reader, deleted with the driver. The interrupted
      // STATUS it wrote stays rendered for state files already on disk.
      markInterrupted:
        "#2950 \u2014 the classic queue's single-entry reader was its only caller; " +
        "the interrupted status it wrote is still rendered for on-disk state files",
      // The driver's own seam: its classic callers died with the step table.
      readState: "#2950 \u2014 the classic driver's cycle reads were its only caller",
      writeStateSync: "#2950 \u2014 the classic driver's sync writes were its only caller",
      // #2950 — the classic park record and interrupt handling were the callers.
      workStateDir: "#2950 \u2014 the classic park record was its only caller",
      interruptReasonOf: "#2950 \u2014 the classic interrupt handling was its only caller",
      applyInterrupt: "#2950 \u2014 the classic interrupt handling was its only caller",
    },
    canary: { symbol: "workStateFile", importer: "lean/legacy-work-state.ts" },
    locate: (source: { name: string; text: string }) => ({
      production: source.name === "lean/legacy-work-state.ts",
      importsSeam: /from "\.\.?\/workflow-state\.ts"/.test(source.text),
    }),
    testOnly: {
      writeState: "the write primitive behind persistCycle; test-work-state-writes-1162.ts",
      persistCycle: "the persist call over writeState; test-work-state-writes-1162.ts",
    },
  },
  {
    file: "vipune.ts",
    pending: {
      // NOT planned for a caller. #394 calibrated `selectResults` as floor AND
      // agreement, and a later 940-observation sweep showed the floor costs
      // recall for nothing on this corpus (files-hit 22/24 -> 8/24, zero false
      // positives removed). The develop read applies the agreement bit directly.
      // Kept because the rule is correct for the question it was calibrated on.
      SIM_FLOOR: "superseded for the develop leg — read only by selectResults",
      readDoctrineFromDisk:
        "#407 — superseded by readDoctrineAtBase; kept for callers outside the driver",
      // Consumed inside the seam by functions that are themselves unwired, so
      // these reach production only once those do.
      searchArgv: "#422 — called by vipuneSearch (and by the offline argv gate)",
      // The recency leg and its brief renderer were read by the classic
      // driver's memory brief; the CLI paths keep the rest of the seam.
      HYBRID_AGREEMENT:
        "#2950 — the classic memory brief was its only caller (recency blending)",
      isIdentifierShaped: "#2950 — the classic memory brief was its only caller",
      preferNewest: "#2950 — the classic memory brief was its only caller",
      renderBrief: "#2950 — the classic memory brief was its only caller",
    },
    // #2160 — the child-env assembly moved to spawn-child-env.ts when spawn.ts
    // reached the §12 cap; the vipune additions are made there, by the one
    // builder every spawn path calls.
    canary: { symbol: "vipuneChildEnv", importer: "spawn-child-env.ts" },
  },
  {
    // Shipped in v0.12.32 with no caller at all. `/audit` is now that caller
    // (memory-panel.ts), so it is enforced from here on.
    file: "memory-stats.ts",
    pending: {},
    testOnly: {
      renderMemoryStats: "the /audit panel renders its own framing; this is the raw dump",
      defaultDbPath: "resolved inside readMemoryStats; asserted directly",
    },
    canary: { symbol: "readMemoryStats", importer: "memory-panel.ts" },
  },
  {
    file: "retry-config-check.ts",
    pending: {},
    testOnly: {
      judgeRetryConfig: "the pure verdict, called by checkRetryConfig; asserted directly",
      checkRetryConfig: "file-reading wrapper, called by warnIfRetryConfigTooLow",
      PI_DEFAULT_MAX_RETRY_DELAY_MS: "asserted equal to the threshold, so it cannot drift",
      SAFE_MAX_RETRY_DELAY_MS: "asserted equal to Pi's default, so it cannot drift",
    },
    canary: { symbol: "warnIfRetryConfigTooLow", importer: "index.ts" },
  },
  {
    // #524 shipped the whole src/agents-md/ core wired by nothing — the prose
    // command body told PM to shell out to a host-relative path that does not
    // exist outside this repo. #526's agents-md-tool.ts is the in-process
    // delivery; this canary pins the shared import line so the core cannot
    // ship unwired a third time.
    file: "agents-md/agents-md.ts",
    pending: {},
    testOnly: {
      fileState: "the pure state classifier, asserted directly",
      runAgentsMd: "script-mode CLI entry (process.exit); the tool calls the verbs directly",
      runWrap: "the no-markers wrap I/O shell, called only by updateAgent within this module",
    },
    canary: { symbol: "createAgent", importer: "agents-md-tool.ts" },
  },
  {
    // #729 — the dispatch deck's single composite widget factory. Replaces
    // the pre-#729 deck-prompt-label.ts + aboveEditor DECK_PROMPT_KEY widget
    // with a belowEditor composite that renders ONE widget key. The pure
    // builders are wired into renderNow by dispatch-deck.ts; declared
    // test-only so a regression that unwires the composite is visible at
    // the gate.
    file: "dispatch-deck-composite.ts",
    pending: {},
    testOnly: {
      buildSteerPrompt: "steer prompt builder; exercised by test-dispatch-deck-interactive.ts",
      buildJobRows:
        "row builder with the #835 key-fragment disambiguator; exercised by test-dispatch-deck.ts block 14",
    },
    canary: {
      symbol: "buildCompositeFactory",
      importer: "dispatch-deck-confirm-row.ts",
    },
  },
  ...SEAMS_MERGE_LEDGER,
  ...SEAMS_SPAWN_CONFIG,
  ...SEAMS_CONTINUATION,
  {
    // #1038 — the version probe split out of pi-binary-resolve.ts. The fire-and-
    // forget kick stays wired from spawn.ts (first spawn in a process).
    file: "pi-version-probe.ts",
    pending: {},
    testOnly: {
      probePiVersion: "the async probe; wired via getPiResolutionInfo; also directly test-asserted",
      getPiResolutionInfo: "the full resolution + probe; also directly test-asserted",
      isVersionOlder: "the version comparator; exercised by test-pi-binary-resolve.ts",
      _resetPiVersionProbe:
        "composed test-only reset (probe + binary cache); exercised by test-pi-binary-hardening.ts",
      getVerifiedVersion:
        "the doc-derived verified version; exercised by test-pi-binary-resolve.ts",
    },
    canary: { symbol: "kickPiResolutionProbe", importer: "spawn.ts" },
  },
  {
    // The shared verified-line parser, imported by the version probe and the drift gate.
    file: "pi-doc-parsing.ts",
    pending: {},
    testOnly: {
      parseVerifiedLine: "the shared verified-line parser; exercised by test-pi-version-drift.ts",
    },
    canary: { symbol: "parseVerifiedLine", importer: "pi-version-probe.ts" },
  },
  {
    // #1393 — the credential-run character primitives split out of the redaction window.
    // decision-redact-window.ts is the only production importer; the class-vs-chain pin
    // reaches isCredentialChar directly because that is the claim being pinned.
    file: "credential-walk.ts",
    pending: {},
    testOnly: {
      isCredentialChar:
        "the per-character class test the walks step with; pinned against the net's class source by test-decision-redaction-tail-sweep.ts",
    },
    canary: { symbol: "walkRunOneBreak", importer: "decision-redact-window.ts" },
  },
  {
    // #1393 — the scan-window moves `redactBounded` is built from, split out of
    // decision-log.ts for the 500-line cap. redactBounded is the only caller.
    file: "decision-redact-window.ts",
    pending: {},
    testOnly: {
      // Exported so the sweep test can re-test the class literal rather than copy it;
      // the module itself reads the `CREDENTIAL_RUN` built from it.
      CREDENTIAL_RUN_CLASS_SOURCE:
        "the class literal exported as source; pinned by test-decision-redaction-tail-sweep.ts",
    },
    canary: { symbol: "redactUnscannedRuns", importer: "decision-log.ts" },
  },
  {
    // #1002 round 1 — git's "that is not there" rule, the one place that reads
    // git's exit code + wording for an absent ref or tree object. `gitSaysAbsent`
    // is consumed inside this module by `refResolves`; `gitCatFileSaysAbsent` has
    // a real production caller in `merge-author-allowlist.ts`. The former is exported only
    // so the wording rule can be asserted directly rather than through a probe.
    file: "git-range.ts",
    pending: {},
    testOnly: {
      gitSaysAbsent:
        "the ref-probe absence rule, exercised through refResolves and pinned directly by test-git-range-1153.ts",
    },
    canary: { symbol: "gitCatFileSaysAbsent", importer: "merge-author-allowlist.ts" },
  },
  {
    // #1730 A — the private-backlog reminder. `backlogReminderSection` is wired
    // into the PM's `before_agent_start` handler and probed on every turn (no
    // memo, so a backlog cloned mid-session is heard at once); `BACKLOG_REMINDER`
    // is read by nothing in production except this module's own probe, and the
    // test asserts on the constant so "the paragraph landed exactly once" is a
    // byte comparison rather than a substring match on a paraphrase.
    file: "backlog-reminder.ts",
    pending: {},
    testOnly: {
      BACKLOG_REMINDER:
        "the appended paragraph as a constant; test-backlog-reminder.ts compares the whole prompt against it",
    },
    canary: { symbol: "backlogReminderSection", importer: "commands.ts" },
  },
  {
    // #1762 — the marker's internal grammar, split out of the table for the
    // 500-line cap. `payloadDetail` is the single judge of the payload shape and
    // has no production CALLER outside the module that wraps it (the table's
    // shape entry), so the reachability gate needs the declaration to see it;
    // the shape suite asserts it directly.
    file: "work-driver-verify-marker.ts",
    pending: {},
    testOnly: {
      payloadDetail:
        "the one judge of what makes a FAILED: marker payload-bearing; the table's shape entry wraps it, and test-verify-failure-shapes-g-1762.ts asserts the token, path and count-summary cases directly",
    },
    canary: { symbol: "FAILED_MARKER_RE", importer: "work-driver-verify-failures.ts" },
  },
  {
    // #1762 — the failure-line TABLE itself (its shape entries, their priority
    // order, and the pre-veto exemption pair), split out of the classifier for the
    // 500-line cap. The classifier imports all four exports, which its own file is
    // excluded from, so each is declared here and asserted by the shape suite.
    file: "work-driver-verify-shapes.ts",
    pending: {
      // Its classic harvester died with the driver; the classifier still
      // reaches the predicate through the table's `test` member, and the
      // export stands for callers outside the driver.
      isFailHeaderLine:
        "#2950 — the classic failure harvest was its only direct caller",
    },
    testOnly: {
      SHAPES:
        "the table in priority order; asserted as a whole by test-verify-failure-shapes-1762.ts, which pins the payload marker sitting ahead of the bare marker",
      SUCCESS_LINE:
        "the passing-line veto, reached only through isSuccessLine in the classifier; test-verify-failure-shapes-1762.ts asks the arms directly",
      ShapeEntry:
        "the table entry shape, named so a re-ordering that drops a field fails rather than type-checking into a wider entry",
      matchPreVetoShapes:
        "the two shapes asked BEFORE the success veto (the assertion mark and, since #1762, the payload-bearing marker); the exemption lives here alone, so a change that keeps matchShape green while re-ordering the veto must still fail here",
    },
    canary: { symbol: "matchPreVetoShapes", importer: "work-driver-verify-failures.ts" },
  },
  {
    file: "runs-root.ts",
    pending: {},
    canary: { symbol: "runsRoot", importer: "spawn-support.ts" },
  },
  {
    file: "transcript-scrub.ts",
    pending: {},
    canary: { symbol: "scrubTranscript", importer: "spawn.ts" },
  },
];
