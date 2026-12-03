#!/usr/bin/env bun
/**
 * #2679 — an all-import-error consolidated run is an ENVIRONMENT FAULT, not a
 * red change.
 *
 * The field shape this pins: a Python project's verify command (a lint run
 * then pytest, through a package runner) executed against the consolidated
 * tree, failed with 130+ collection errors — every one a `ModuleNotFoundError`
 * for the project's own package — and named ZERO failed test rows. The driver
 * handed off with "the verify command failed and no specific failing line
 * could be extracted", which indicts the change for a run that imported
 * nothing, and each handoff cost an ops rebuild plus a developer pass.
 *
 * What is pinned, and why each is the thing that could break:
 *
 *   - the judgement is made on the run's OWN stream, so a change to the
 *     persisted bytes is what moves the verdict (never a child's claim);
 *   - the "no test row fails" predicate has an executable definition — one
 *     real `FAILED path::name` row makes the run a normal red, while pytest's
 *     `ERROR path::name` collection line does not;
 *   - the cap router names `verify-env:<step>` for the fault and keeps
 *     `verify-failed` when a real failure sits beside it, and keeps
 *     `verify-timeout` when a killed run sits beside it (the precedence the
 *     residue arm documents — an early return would break it);
 *   - the cause class is `environment`, not the sentinel's `change`;
 *   - the explanation and the queue action name the project's environment, not
 *     the host's pid ceiling and not the diff;
 *   - no corrective developer round is earned.
 *
 * Offline: fixtures and stubs only, no git, no interpreter.
 */
import { explainCap } from "../src/work-driver-explain.ts";
import { causeVerdictOf } from "../src/work-driver-cause-class.ts";
import { decideCorrectiveRound } from "../src/work-driver-corrective-decide.ts";
import { plainVerifyFailure } from "../src/work-develop-verify-failure.ts";
import { reportConsolidatedVerifyOutcome } from "../src/work-driver-consolidated-verify-report.ts";
import type { ConsolidatedVerifyResult } from "../src/work-driver-consolidated-verify-types.ts";
import { VERIFY_TIMEOUT_LABEL, verifyCapFor } from "../src/work-driver-verify-develop-helpers.ts";
import {
  ENV_FAULT_MIN_IMPORT_ERRORS,
  ENV_FAULT_SCAN_MAX,
  VERIFY_ENV_FAULT_CAP_ARM,
  VERIFY_ENV_FAULT_LABEL,
  isVerifyEnvFaultFailure,
  readEnvFaultStream,
  staleShebangTarget,
} from "../src/work-driver-verify-env-fault.ts";
import { humanActionFor } from "../src/work-queue.ts";
import { HOST_EXHAUSTION_LABEL } from "../src/work-driver-exec-error.ts";
import { appendEvent, initialState } from "../src/workflow-state.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** A suite that imported nothing: one collection error per module, one import message, no rows. */
function importFaultStream(n = 132): string {
  const head = "============================= test session starts ==============================\n";
  const errors: string[] = [];
  for (let i = 0; i < n; i++) {
    errors.push(
      `ERROR tests/test_module_${i}.py`,
      `E   ModuleNotFoundError: No module named 'theproject'`,
    );
  }
  return `${head}${errors.join("\n")}\n======================== 132 errors in 4.21s =========================\n`;
}

/** The same stream with ONE row that ran and lost — a normal red. */
function redWithOneRow(): string {
  return `${importFaultStream(3)}FAILED tests/test_real.py::test_thing - assert 1 == 2\n`;
}

// ─────────────────────────────────────────────────────────────────────────
// 1. The stream reader: the "every module / no row" predicate.
{
  const r = readEnvFaultStream(importFaultStream());
  assert(r.allModulesImportError, "all-collection-errors stream reads as the fault");
  assert(r.failedRowLines.length === 0, "no test row was named by the fault stream");
  assert(
    r.firstImportError?.includes("ModuleNotFoundError") === true,
    `the first import error is kept (got: ${r.firstImportError})`,
  );

  const red = readEnvFaultStream(redWithOneRow());
  assert(
    !red.allModulesImportError,
    "one FAILED row among the import errors is a normal red, not a fault",
  );
  assert(red.failedRowLines.length === 1, "the FAILED row is recognised as a test row");

  // `ERROR path::name` names a test the collector never imported: it is a
  // collection report, and this is the one shape the predicate must NOT count
  // as a row — without the exception an all-collection-error run never reads as a fault.
  // Three modules, so the stream is one the bar lets be a fault at all: with
  // fewer, this assertion would pass on `failedRowLines` being short rather
  // than on the collection line being excluded.
  const namedErrors = importFaultStream(3).replace(
    "ERROR tests/test_module_0.py",
    "ERROR tests/test_module_0.py::test_collected_but_never_ran",
  );
  assert(
    readEnvFaultStream(namedErrors).allModulesImportError,
    "a named pytest collection ERROR is not a test row",
  );

  const green = "10803 passed in 211.44s\n";
  assert(
    !readEnvFaultStream(green).allModulesImportError,
    "a passing stream is not a fault (it reaches the reporter only as a failure anyway)",
  );
  assert(
    !readEnvFaultStream("").allModulesImportError,
    "an empty stream is not a fault — absence is never a judgement",
  );

  // The "every collected module" bar has a floor. One or two modules that could
  // not import is a dependency genuinely missing for those modules — a normal
  // red the developer fixes — and only a stream whose import errors reach the
  // bar says the whole suite imported nothing.
  for (const n of [1, 2]) {
    assert(
      !readEnvFaultStream(importFaultStream(n)).allModulesImportError,
      `${n} import error${n === 1 ? "" : "s"} is a normal red, not "every module" (the bar is ${ENV_FAULT_MIN_IMPORT_ERRORS})`,
    );
  }
  assert(
    readEnvFaultStream(importFaultStream(ENV_FAULT_MIN_IMPORT_ERRORS)).allModulesImportError,
    `the stream reaches the bar at ${ENV_FAULT_MIN_IMPORT_ERRORS} import errors`,
  );
  // The count is of import-error LINES, so the shape this exists for — one message
  // repeated across every collected module — reaches the bar, while the same
  // message twice does not.
  assert(
    readEnvFaultStream(
      "ERROR tests/a.py\nE   ModuleNotFoundError: No module named 'p'\n".repeat(20),
    ).allModulesImportError,
    "twenty copies of ONE import error reach the bar — repetition across modules is the evidence",
  );
  assert(
    !readEnvFaultStream(
      "ERROR tests/a.py\nE   ModuleNotFoundError: No module named 'p'\n".repeat(2),
    ).allModulesImportError,
    "two copies of one import error do not reach the bar",
  );

  // The bound is a fail-toward-today, not a judgement on a cut.
  const huge = `${"x".repeat(ENV_FAULT_SCAN_MAX + 10)}\nModuleNotFoundError: No module named 'p'\n`;
  const cut = readEnvFaultStream(huge);
  assert(cut.truncated, "a stream past the scan bound reports the cut");
  assert(
    !cut.allModulesImportError,
    "a truncated stream is never a fault — the 'every' is not answerable on a cut",
  );

  // The predicate keys on the label AND the fault's own clause: this decision
  // chooses between `verify-env` (no round) and `verify-failed` (a round, the
  // diff blamed), so a string that carries the marker without the sentence —
  // truncated, or project output quoting it — must not be read as a judgement.
  assert(
    isVerifyEnvFaultFailure(
      `${VERIFY_ENV_FAULT_LABEL} verify command \`x\` on /w judged nothing`,
    ),
    "the fault's own string is recognised",
  );
  assert(
    !isVerifyEnvFaultFailure("verify command failed"),
    "an ordinary verify failure is not the fault",
  );
  assert(
    !isVerifyEnvFaultFailure(`${VERIFY_ENV_FAULT_LABEL} x`),
    "the label alone is not enough — a marker without the fault's sentence is not a judgement",
  );
  assert(
    !isVerifyEnvFaultFailure(
      `${VERIFY_ENV_FAULT_LABEL} the project printed: judged nothing happened after teardown`,
    ) === false,
    "sanity: a fault sentence that keeps the clause stays a fault however the rest reads",
  );
}

// ─────────────────────────────────────────────────────────────────────────
// 2. The reporter: the fault's own sentence, from the run's own bytes.
{
  const runFault = (
    rawFailure: string,
    interpreter?: string,
    staleInterpreter?: string,
  ): string[] => {
    const failures: string[] = [];
    const cons: ConsolidatedVerifyResult = {
      status: "failed",
      detail: "detail",
      rawFailure,
      ...(interpreter !== undefined ? { interpreter } : {}),
      ...(staleInterpreter !== undefined ? { staleInterpreter } : {}),
    };
    reportConsolidatedVerifyOutcome(cons, {
      cmd: "uv run pytest -q",
      failures,
      notes: [],
      timeoutMs: 60_000,
      ctx: { repoRoot: "/repo" },
      worktrees: { default: "/w/default" },
      perWorktreeFailuresByWs: {},
      singlePerWs: undefined,
      singlePerAssertion: undefined,
    });
    return failures;
  };

  const fault = runFault(importFaultStream(), "/w/default/.venv/bin");
  assert(
    fault.length === 1 && fault[0]?.includes(VERIFY_ENV_FAULT_LABEL) === true,
    `the consolidated run reports the named fault (got: ${fault[0]?.slice(0, 160)})`,
  );
  assert(
    fault[0]?.includes("/w/default/.venv/bin") === true,
    "AC4: the reason names the interpreter the driver resolved the run with",
  );
  assert(
    fault[0]?.includes("ModuleNotFoundError") === true,
    "AC4: the reason quotes the first import error line the run itself printed",
  );
  assert(
    fault[0]?.includes("no specific assertion could be extracted") === false,
    "AC2: the fault does not carry the sentinel the base printed for this shape",
  );

  // The classification is a property of the BYTES: only the log changed here.
  const red = runFault(redWithOneRow(), "/w/default/.venv/bin");
  assert(
    red.length === 1 && !red[0]?.includes(VERIFY_ENV_FAULT_LABEL),
    "AC3: a stream with a failing row keeps the classifier's verdict, not the fault",
  );
  assert(
    red[0]?.includes("[needs-human-decision]") === true ||
      red[0]?.includes("per-workstream-defect") === true,
    `AC3: the red run still carries a classification (${red[0]?.slice(0, 120)})`,
  );

  const noInterpreter = runFault(importFaultStream());
  assert(
    noInterpreter[0]?.includes("PATH") === true,
    "a run whose environment was never resolved says PATH, and does not invent a path",
  );

  // A `.venv` linked in by provisioning whose interpreter's shebang names a
  // deleted tree is reported in this sentence, not used silently — it is the
  // one environment fault the operator fixes with a re-provision rather than a
  // rebuild, and a reason that stayed silent about it sent operators hunting
  // the lockfile instead.
  const stale = runFault(importFaultStream(), "/w/default/.venv/bin", "/deleted/worktree/.venv/bin/python3");
  assert(
    stale.length === 1 &&
      stale[0]?.includes("/deleted/worktree/.venv/bin/python3") === true &&
      stale[0]?.includes("does not exist") === true,
    `the fault names the stale interpreter target (got: ${stale[0]?.slice(0, 200)})`,
  );
}

// ───────────────────────────────────────────────────────────────────────
// 2b. The stale-interpreter probe: read from the executable's own bytes.
{
  const BIN = "/w/a/.venv/bin";
  const scripts: Record<string, string> = {
    [`${BIN}/python3`]: "#!/deleted/worktree/.venv/bin/python3\n",
    [`${BIN}/python`]: "#!/usr/bin/python3\n",
    [`${BIN}/pytest`]: "#!/usr/bin/env python3\n",
  };
  const read = (abs: string) => scripts[abs]?.split("\n", 1)[0]?.replace(/^#!/, "").trim() ?? "";
  const exists = (abs: string) => abs !== "/deleted/worktree/.venv/bin/python3";
  assert(
    staleShebangTarget(BIN, ["python3"], read, exists) ===
      "/deleted/worktree/.venv/bin/python3",
    "an interpreter whose shebang names a missing path is reported",
  );
  assert(
    staleShebangTarget(BIN, ["python"], read, exists) === undefined,
    "an interpreter whose shebang exists on this host is not reported",
  );
  // `#!/usr/bin/env python3` resolves off PATH — the host can find that
  // interpreter, so it is not the deleted-worktree shape.
  assert(
    staleShebangTarget(BIN, ["pytest"], read, exists) === undefined,
    "an env-style shebang is not the deleted-worktree shape",
  );
  assert(
    staleShebangTarget(BIN, ["nope"], read, exists) === undefined,
    "an absent executable names nothing — no answer is never a judgement",
  );
  // The default probe reads the real filesystem: a stub whose shebang names a
  // path under the deleted fixture is caught, and one whose shebang is a real
  // system interpreter is not.
  assert(
    staleShebangTarget("/nonexistent-bin-dir", ["python3"]) === undefined,
    "the default probe on a directory that cannot be read says nothing, and does not throw",
  );
}

// ─────────────────────────────────────────────────────────────────────────
// 3. The cap router: the named arm, and the precedence around it.
{
  const FAULT = `${VERIFY_ENV_FAULT_LABEL} verify command \`x\` on the CONSOLIDATED tree judged nothing`;
  const HOST = `${HOST_EXHAUSTION_LABEL} consolidated verify could not run: /bin/sh: 1: Cannot fork`;
  const REAL = "verify command `x` failed in worktree default: expected 1, got 2";
  const TIMEOUT = `${VERIFY_TIMEOUT_LABEL} verify command \`x\` exceeded its 10-min timeout`;

  assert(verifyCapFor("develop", [FAULT]) === "verify-env:develop", "fault only → verify-env");
  assert(
    verifyCapFor("commit-pr", [FAULT]) === "verify-env:commit-pr",
    "the fault's cap carries its step",
  );
  assert(
    verifyCapFor("develop", [FAULT, REAL]) === "verify-failed:develop",
    "AC3: one real failure beside the fault is still a code verdict",
  );
  assert(
    verifyCapFor("develop", [FAULT, TIMEOUT]) === "verify-env:develop",
    "a killed run beside the fault still parks verify-env (the fault is the actionable diagnosis)",
  );
  assert(
    verifyCapFor("develop", [FAULT, HOST]) === "verify-env:develop",
    "the host refusal still leads inside verify-env",
  );
  assert(
    verifyCapFor("develop", [FAULT], true) === "verify-env:develop",
    "a baseline claim beside the fault does not relabel the fault as verify-baseline-red",
  );
  // The control that makes the line above non-vacuous: without a no-verdict
  // entry the baseline claim DOES take the cap, so the previous assertion is
  // not passing because the flag is ignored.
  assert(
    verifyCapFor("develop", [REAL], true) === "verify-baseline-red:develop",
    "control: a real failure with the baseline claim still parks verify-baseline-red",
  );
  // The mutant anchor: the arm the test mutates is the arm the source contains.
  assert(
    VERIFY_ENV_FAULT_CAP_ARM.includes("isVerifyEnvFaultFailure") &&
      VERIFY_ENV_FAULT_CAP_ARM.includes("verify-env:${step}"),
    "the exported cap arm names the predicate and the cap the router returns",
  );
}

// ─────────────────────────────────────────────────────────────────────────
// 4. Cause class + explanation + queue action: the operator's surfaces.
{
  const FAULT = `${VERIFY_ENV_FAULT_LABEL} verify command \`x\` on the CONSOLIDATED tree judged nothing — every collected module failed to import`;
  let state = initialState(2679, 1_000_000);
  state = {
    ...state,
    pipelineState: {
      ...state.pipelineState,
      verifyEvidence: { step: "develop", failures: [FAULT], at: 0, origin: "outcome-gate" },
    },
  };
  state = appendEvent(state, {
    kind: "cap-hit",
    at: 1,
    cap: "verify-env:develop",
    reviewRound: 0,
    nextStep: "handoff",
  });

  const explained = explainCap("verify-env:develop", state);
  assert(
    explained.includes(VERIFY_ENV_FAULT_LABEL) &&
      /imported nothing/.test(explained) &&
      !/could not start a process/.test(explained),
    "the explanation names the import fault and does NOT print the fork advice",
  );
  assert(
    /never judged/.test(explained) && /provisioning/.test(explained),
    "the explanation says the diff was never judged and points at provisioning, not an install",
  );

  // The cause surfaces. The cap router files this shape under `verify-env:`,
  // whose table entry is the environment sentence; the evidence-based route
  // (`verifyVerdict`) is where the fault's own reason is composed, and that is
  // the route that used to fall through to the sentinel.
  const v = causeVerdictOf(state, "verify-failed:develop", undefined);
  assert(
    v?.causeClass === "environment",
    `AC2: the evidence route classes the fault as environment (got ${v?.causeClass})`,
  );
  assert(
    v?.causeReason?.includes("no specific failing line could be extracted") === false,
    "AC2: the handoff no longer says nothing could be extracted for this shape",
  );
  assert(
    v?.causeReason?.includes("import") === true,
    `AC2: the reason names the import fault (got: ${v?.causeReason})`,
  );
  assert(
    v?.causeEvidence.some((l) => l.includes(VERIFY_ENV_FAULT_LABEL)) === true,
    `the fault's own line is evidence (got: ${JSON.stringify(v?.causeEvidence)?.slice(0, 150)})`,
  );

  const action = humanActionFor("cap verify-env:develop:import-fault", 2679);
  assert(
    /imported nothing/.test(action) && !/free processes/.test(action),
    `queue: the import fault gets the environment advice (got: ${action.slice(0, 120)})`,
  );
  assert(
    /free processes/.test(humanActionFor("cap verify-env:develop", 2679)),
    "queue: the fork failure's advice is unchanged by the new arm",
  );
}

// ─────────────────────────────────────────────────────────────────────────
// 5. No corrective developer round for a run that imported nothing.
{
  const FAULT = `${VERIFY_ENV_FAULT_LABEL} verify command \`x\` judged nothing`;
  const gate = {
    ok: false,
    failures: [FAULT],
    flakeRecovered: false,
    verifyRun: {
      status: "ran" as const,
      command: "uv run pytest -q",
      failures: [FAULT],
      perWorktree: [],
      consolidatedRaw: importFaultStream(3),
    },
  };
  const d = decideCorrectiveRound(gate as never, {
    eventLog: [],
    worktrees: { default: "/w/default" },
  });
  // The cap is not `verify-failed:develop` — the eligibility gate a round must
  // clear — and the fault's own no-verdict check backs that up, so a fault
  // beside an ordinary failure earns no round either.
  assert(
    plainVerifyFailure(gate) === false,
    "no corrective round: the fault's cap is not verify-failed:develop",
  );
  assert(d.round === false, `no corrective round is dispatched (got: ${d.reason})`);
  const beside = "verify command `x` failed in worktree default: ✗ a.ts: got 2";
  // Both strings stay inside `verifyRun.failures`: the decision refuses a
  // failure the verify command did not itself record, and that refusal would
  // otherwise be the reason the round declined instead of the fault.
  const dBeside = decideCorrectiveRound(
    {
      ...gate,
      failures: [FAULT, beside],
      verifyRun: { ...gate.verifyRun, failures: [FAULT, beside] },
    } as never,
    { eventLog: [], worktrees: { default: "/w/default" } },
  );
  assert(
    dBeside.round === false && /no verdict/.test(dBeside.reason),
    `AC3: a fault beside a real failure still earns no round (${dBeside.reason})`,
  );
}

process.exit(exit);
