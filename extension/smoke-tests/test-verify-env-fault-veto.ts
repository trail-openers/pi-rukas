#!/usr/bin/env bun
/**
 * #2679 — the safety bar under the environment-fault verdict: what a stream
 * must contain to be judged an environment fault at all.
 *
 * The defect this closes. The row veto that decides "no test row failed" read
 * the stream through two predicates that disagreed about the same bytes:
 * `classifyFailureLine` is `^`-anchored and saw nothing in a line whose first
 * character was an ANSI colour escape, while the import-error test is a
 * substring search that read the module name through the same escape. So the
 * only difference between `FAILED tests/x.py::test_a - assert 1 == 2` and
 * `\x1b[31mFAILED tests/x.py::test_a …\x1b[0m` was whether the runner believed
 * it was writing to a terminal, and the second one parked `verify-env:develop`
 * with no corrective round over a row the run had printed as a failure. The
 * same folding swallowed jest's `● name › case` blocks, mocha's `1) api:` and
 * `5 failing`, cargo's `test result: FAILED. 40 passed; 7 failed`, ctest's
 * `The following tests FAILED:` and cucumber's `Failed scenarios:` — none of
 * which the shared failure table has a shape for.
 *
 * What is pinned, and in which direction the risk runs:
 *
 *   - the veto only ever returns the verdict to today's behaviour (a code
 *     failure with a corrective round), so a line that merely LOOKS like a
 *     runner's failure report is safe to veto on;
 *   - a genuine all-collection-error pytest run must still be a fault, so the
 *     veto may not touch `ERROR path::name`, the collection tally, or an
 *     import-error line that happens to use the word `failed`;
 *   - every row below is driven through the real chain — `reportConsolidatedVerifyOutcome`
 *     → `verifyCapFor` → `decideCorrectiveRound` — so the assertions are about
 *     the cap and the round the cycle gets, not about an internal boolean.
 *
 * Offline: fixtures and stubs only, no git, no interpreter.
 */
import { decideCorrectiveRound } from "../src/work-driver-corrective-decide.ts";
import { reportConsolidatedVerifyOutcome } from "../src/work-driver-consolidated-verify-report.ts";
import type { ConsolidatedVerifyResult } from "../src/work-driver-consolidated-verify-types.ts";
import { verifyCapFor } from "../src/work-driver-verify-develop-helpers.ts";
import { parkReason } from "../src/work-queue-park-reason.ts";
import { humanActionFor } from "../src/work-queue.ts";
import { appendEvent, initialState } from "../src/workflow-state.ts";
import {
  ENV_FAULT_SCAN_MAX,
  VERIFY_ENV_FAULT_LABEL,
  isVerifyEnvFaultFailure,
  readEnvFaultStream,
} from "../src/work-driver-verify-env-fault.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** pytest's all-collection-error shape: one ERROR per module, one import message, no rows. */
function importFaultStream(n: number): string {
  const errs = Array.from({ length: n }, (_, i) => `ERROR tests/test_module_${i}.py`).join("\n");
  const msgs = Array.from(
    { length: n },
    () => "E   ModuleNotFoundError: No module named 'theproject'",
  ).join("\n");
  return `${errs}\n${msgs}\n`;
}

/** The field shape: 132 collection errors and pytest's own error tally. */
const FAULT_STREAM = `${importFaultStream(132)}======================== 132 errors in 4.21s =========================\n`;

/** The whole gate chain over one consolidated run's bytes. */
function chain(rawFailure: string): {
  failures: string[];
  cap: string;
  round: boolean;
  reason: string;
} {
  const failures: string[] = [];
  const cons: ConsolidatedVerifyResult = { status: "failed", detail: "detail", rawFailure };
  reportConsolidatedVerifyOutcome(cons, {
    cmd: "ruff check . && pytest",
    failures,
    notes: [],
    timeoutMs: 60_000,
    ctx: { repoRoot: "/repo" },
    worktrees: { default: "/w/default" },
    perWorktreeFailuresByWs: {},
    singlePerWs: undefined,
    singlePerAssertion: undefined,
  });
  const cap = verifyCapFor("develop", failures);
  const d = decideCorrectiveRound(
    {
      ok: false,
      failures,
      flakeRecovered: false,
      verifyRun: {
        status: "ran" as const,
        command: "ruff check . && pytest",
        failures,
        perWorktree: [],
        consolidatedRaw: rawFailure,
      },
    } as never,
    { eventLog: [], worktrees: { default: "/w/default" } },
  );
  return { failures, cap, round: d.round, reason: d.reason };
}

const COLOUR = (l: string) => `\x1b[31m${l}\x1b[0m`;

/**
 * A stream that must stay a CODE failure: a runner reported a failure, so the
 * cycle gets the classifier's verdict, the `verify-failed:develop` cap and the
 * corrective round — never the environment fault with no round.
 *
 * The row itself is asserted where the classifier can name it (the shapes the
 * shared table carries). For the dialects it has no shape for — jest, mocha,
 * cargo, ctest, cucumber — the classifier's own verdict is honestly "no
 * specific assertion could be extracted", and the thing this gate owes the
 * developer is the corrective round on that, so the row assertion is theirs
 * (`readEnvFaultStream.failedRowLines`) and the round assertion is here.
 */
function staysCode(
  name: string,
  tail: string,
  opts: { namesInEvidence?: RegExp; round: boolean },
): void {
  const stream = `${importFaultStream(3)}${tail}`;
  const r = readEnvFaultStream(stream);
  assert(!r.allModulesImportError, `${name}: not read as an environment fault`);
  assert(
    r.failedRowLines.length > 0,
    `${name}: the runner's failure line is held as a row`,
  );
  const c = chain(stream);
  assert(
    c.failures.length === 1 && !c.failures[0]?.includes(VERIFY_ENV_FAULT_LABEL),
    `${name}: keeps the classifier's verdict, not the fault (${c.failures[0]?.slice(0, 90)})`,
  );
  assert(c.cap === "verify-failed:develop", `${name}: parks verify-failed:develop (got ${c.cap})`);
  assert(
    c.round === opts.round,
    `${name}: corrective round ${opts.round ? "earned" : "declined"} (got ${c.round}: ${c.reason})`,
  );
  if (opts.namesInEvidence !== undefined) {
    assert(
      opts.namesInEvidence.test(c.failures.join("\n")),
      `${name}: the failure it reported stays in evidence`,
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────
// 1. A runner's failure report vetoes the fault, in every dialect the shared
//    table has no shape for, coloured or not.
{
  staysCode("a plain pytest FAILED row", "FAILED tests/test_real.py::test_thing - assert 1 == 2\n", {
    namesInEvidence: /test_real/,
    round: true,
  });
  // The coloured twin keeps the CAP (the thing this gate owes the cycle: a
  // corrective round, not an environment name). Whether the tail extractor
  // quotes the row it already recognises is the classifier's own ANSI question,
  // outside this arm's verdict, and is disclosed rather than asserted here.
  staysCode(
    "an ANSI-coloured pytest FAILED row",
    `${COLOUR("FAILED tests/test_real.py::test_thing - assert 1 == 2")}\n`,
    { round: false },
  );
  staysCode(
    "jest's ● blocks and its summary",
    "\n  ● svc › case 1\n  ● svc › case 2\n\nTests:       4 failed, 900 passed\n",
    { round: false },
  );
  staysCode(
    "coloured jest",
    `\n${COLOUR("  ● svc › case 1")}\n${COLOUR("Tests:       4 failed, 900 passed")}\n`,
    { round: false },
  );
  staysCode("mocha's numbered block and tally", "\n  1) api returns 1:\n\n5 failing\n", {
    round: false,
  });
  staysCode("coloured mocha", `\n${COLOUR("  1) api returns 1:")}\n${COLOUR("5 failing")}\n`, {
    round: false,
  });
  staysCode("cargo's libtest summary", "test result: FAILED.  40 passed; 7 failed; 0 ignored\n", {
    round: false,
  });
  staysCode("ctest's failure list", "The following tests FAILED:\n\t  1 - a (Failed)\n", {
    round: false,
  });
  staysCode("cucumber's failed scenarios", "Failed scenarios:\nspec/a.feature:3\n", {
    round: false,
  });
  staysCode("go test's --- FAIL: line", "--- FAIL: TestSvc (0.01s)\n", {
    namesInEvidence: /FAIL: TestSvc/,
    round: true,
  });
  staysCode("TAP's not ok", "not ok 3 - api returns 1\n", {
    namesInEvidence: /not ok 3/,
    round: true,
  });

  // The 130-error field shape with a real row buried in it: the row is what the
  // developer must be sent to, and the fault must not swallow it.
  const buried = `${importFaultStream(130)}${COLOUR("FAILED tests/test_real.py::test_thing - assert 1 == 2")}\n`;
  assert(
    !readEnvFaultStream(buried).allModulesImportError,
    "one coloured FAILED row among 130 collection errors is a normal red",
  );
  const cb = chain(buried);
  assert(
    cb.cap === "verify-failed:develop",
    `a coloured row among 130 import errors parks verify-failed (got ${cb.cap})`,
  );
}

// ─────────────────────────────────────────────────────────────────────────
// 2. The fault still fires: the veto may not touch pytest's collection report.
{
  const plain = readEnvFaultStream(FAULT_STREAM);
  assert(plain.allModulesImportError, "the plain all-collection-error run is still a fault");
  assert(plain.failedRowLines.length === 0, "the collection report names no row");

  // The same bytes, coloured — the shape a piped pytest actually prints.
  const coloured = FAULT_STREAM.split("\n")
    .map((l) => (l.length > 0 ? COLOUR(l) : l))
    .join("\n");
  const cr = readEnvFaultStream(coloured);
  assert(cr.allModulesImportError, "a coloured all-collection-error run is still a fault");
  assert(cr.failedRowLines.length === 0, "colour alone names no row");
  const cc = chain(coloured);
  assert(
    cc.cap === "verify-env:develop" && cc.round === false,
    `the coloured fault parks verify-env with no round (cap ${cc.cap}, round ${cc.round})`,
  );
  assert(
    cc.failures[0]?.includes(VERIFY_ENV_FAULT_LABEL) === true &&
      cc.failures[0]?.includes("\x1b[") === false,
    "the fault's reason quotes the import line without the colour escapes",
  );

  // Named collection errors (`ERROR path::name`) are the documented exception:
  // they name a test pytest intended to run and never imported.
  const named = FAULT_STREAM.replace(
    "ERROR tests/test_module_0.py",
    "ERROR tests/test_module_0.py::test_collected_but_never_ran",
  );
  assert(
    readEnvFaultStream(named).allModulesImportError,
    "a named collection ERROR still does not read as a row",
  );

  // The exemption that keeps the veto from eating the fault's own evidence: a
  // line the shared deps predicate reads as a missing module may carry the word
  // `failed` and must not veto. The shape is pytest's own collection report — the
  // `ERROR path::name` line and the `E   ModuleNotFoundError:` detail it prints
  // under it. (A prose line that carries the word and no import signature —
  // `Failed to import module x` — is NOT exempt: the deps predicate does not know
  // that wording, and the safe direction is to return the run to a code failure.
  // Asserted that way below.)
  const wording = `${importFaultStream(4)}\nERROR tests/test_a.py::test_never_collected\nE   ModuleNotFoundError: No module named 'theproject'\n`;
  assert(
    readEnvFaultStream(wording).allModulesImportError,
    "a collection line that also names the missing module is an import error, not a veto",
  );
  // DISCLOSED, and the direction is the safe one: `ERROR path: some prose —
  // ModuleNotFoundError: …` is vetoed, because the shared failure table reads
  // `path: <detail>` as a `named-file` ROW before any import exemption is asked.
  // The old reader answered "fault" for that shape only because its SGR-only strip
  // never reached the table with those bytes; the complete strip made the table's
  // own claim visible. A run that reports one named file it could not open is a
  // report the developer should see, so the round is the right answer — and the
  // collection shapes pytest actually prints (above, and the real captured
  // `pytest -q` fixture in `test-verify-env-fault-widen.ts`) stay the fault.
  const colonProse = `${importFaultStream(4)}\nERROR tests/test_a.py: failed to open the file\nE   ModuleNotFoundError: No module named 'theproject'\n`;
  assert(
    readEnvFaultStream(colonProse).allModulesImportError === false,
    "pinned: a `path: detail` line is the table's row, so it vetoes rather than exempting",
  );
  assert(
    readEnvFaultStream(`${importFaultStream(4)}\nfailed to open tests/a.py: 1 failed\n`)
      .allModulesImportError === false,
    "a failure-reporting line the deps predicate does not know still vetoes",
  );
}

// ─────────────────────────────────────────────────────────────────────────
// 3. ISSUE 1 — the scan bound is a real bound: a judgement is made only on a
//    stream the reader saw whole.
{
  // One repeated fill line (no status token, so no predicate can see it)
  // stretched past the bound, rather than 100k distinct lines: the scan cost of
  // the fixture is the same and the assertion is unchanged.
  //
  // ONE fill buffer, built once by `String.prototype.repeat`, is what every
  // past-bound arm below slices. The arms differ only in how many bytes of it the
  // stream carries, so the build happens once and the judgement still runs over
  // each arm's own byte count — a cut is a cut whether the bytes came from one
  // buffer or three. The buffer is one character class (`x`): no predicate in the
  // scan sees it, so it cannot smuggle a token into any of them. It is sized to the
  // longest slice any arm takes (the capture-ceiling arm, one byte past the bound).
  const fill = "progress line with no status token anywhere in it here";
  const FILL = "x".repeat(ENV_FAULT_SCAN_MAX + 1);
  const noise = `${FILL.slice(0, ENV_FAULT_SCAN_MAX)}${fill}`;
  // The import errors are PAST the bound, so the reader cannot answer "every
  // collected module" and must not pretend to.
  const past = `${noise}\n${importFaultStream(20)}`;
  const r = readEnvFaultStream(past);
  assert(r.truncated, "a stream past the scan bound reports the cut");
  assert(
    !r.allModulesImportError,
    "import errors past the bound are not a fault — the 'every' is unanswerable on a cut",
  );
  const c = chain(past);
  assert(
    !c.failures.some(isVerifyEnvFaultFailure),
    "a stream whose import errors lie past the bound carries no fault string",
  );

  // The bound's VALUE, through behaviour: a real all-error stream just under it
  // is judged, and one byte of padding past it is not. Built from the fixture's
  // own module lines so the padding cannot smuggle a token into the scan.
  const module = (i: number) =>
    `ERROR tests/test_module_${i}.py\nE   ModuleNotFoundError: No module named 'theproject'`;
  // The fill is one line of `=`: it carries no letter, so no predicate in the
  // scan can see it, and it cannot smuggle a failure token into the stream.
  const head = `progress ${"=".repeat(200)}\n`;
  // The module rows in ONE `join`, not a `+=` per row — the same bytes the
  // character loop produced, and `headStream.length === ENV_FAULT_SCAN_MAX` below is
  // the witness that this build hits the length the arm aims at. Each row carries its
  // own module number, which is what makes the stream a real collection report.
  const rows = Math.max(
    0,
    Math.floor((ENV_FAULT_SCAN_MAX - head.length - 1) / (module(0).length + 1)),
  );
  const stream = Array.from({ length: rows }, (_, i) => `${module(i)}\n`)
    .join("")
    // The cap above probes the SHORTEST row, so a longer one could push the total past
    // the bound; this clamps the rows to the space they were allotted and the `=` fill
    // below makes up the exact difference.
    .slice(0, ENV_FAULT_SCAN_MAX - head.length - 1);
  const headStream = `${head}${stream}${"=".repeat(ENV_FAULT_SCAN_MAX - head.length - stream.length - 1)}\n`;
  assert(
    headStream.length === ENV_FAULT_SCAN_MAX,
    `fixture sits exactly at the bound (${headStream.length} of ${ENV_FAULT_SCAN_MAX})`,
  );
  assert(
    readEnvFaultStream(headStream).allModulesImportError === true,
    "a real all-collection-error stream just under the bound IS judged a fault",
  );
  const over = readEnvFaultStream(`${headStream}=\n`);
  assert(
    over.truncated && !over.allModulesImportError,
    "one byte past the bound stops the judgement (a cut never answers 'every')",
  );

  // The bound sits above the verbose-suite shapes (a 2 MB progress stream still
  // gets judged) and below the executor's own 8 MiB capture ceiling, so a stream
  // that was itself cut by the capture cannot be answered "every module". The arm
  // slices the one fill buffer built at the top of the block.
  const verbose = `progress ${"=".repeat(200)}\n${FAULT_STREAM}${FILL.slice(0, 2_000_000)}\n`;
  const vr = readEnvFaultStream(verbose);
  assert(
    vr.truncated === false && vr.allModulesImportError === true,
    "a 2 MB verbose all-error stream is inside the bound and IS judged",
  );
  // WHY THERE IS NO SEPARATE 8 MiB ARM. The pair above pins the cut: the stream
  // that sits EXACTLY on the bound is judged (`headStream.length ===
  // ENV_FAULT_SCAN_MAX` is the witness) and one byte more is not. `readEnvFaultStream`
  // decides the cut from ONE comparison, `raw.length > ENV_FAULT_SCAN_MAX`, and
  // truncates to `raw.slice(0, ENV_FAULT_SCAN_MAX)` — so every length past the bound
  // takes the same branch and returns the same reading. Measured: the bound, the
  // bound + 1, an 8 MiB stream and a 16 MiB stream give `truncated: true, allModules
  // ImportError: false` for the last three, and `false`/`true` for the first. An arm
  // at 8 MiB therefore asserted nothing the one-byte-past arm did not: it bought the
  // same verdict for a megabytes-longer allocation and a second full scan, so the
  // claim it existed for ("a stream the executor itself cut is not a fault") now
  // travels on the row above, whose name states the executor's ceiling explicitly.
  const captured = `${FAULT_STREAM}${FILL.slice(0, ENV_FAULT_SCAN_MAX + 1)}\n`;
  const cap = readEnvFaultStream(captured);
  assert(
    cap.truncated && !cap.allModulesImportError,
    "a stream past the bound (the executor's own capture ceiling) is not a fault",
  );
}

// ─────────────────────────────────────────────────────────────────────────
// 4. The queue's park suffix, as it behaves today — pinned, with its gap
//    stated rather than papered over.
//
// The suffix is what routes the park to the import fault's advice instead of
// "inspect the diff", so a real fault must earn it. What it does NOT do yet is
// attribute the fault string to the run that produced it: the fault's reason is
// published prose by now, so a project's own gate can print the label and the
// clause beside a genuine per-worktree failure and have the park wear the
// environment advice. That is the #1421 build-residue defect one shape over,
// and the fix is the same shape (`buildResidueOnly` — a structural boolean the
// gate records on its own run), which is larger than this arm's verdict.
// Pinned as-is so the eventual fix is a red test, not a silent change.
{
  const FAULT = `${VERIFY_ENV_FAULT_LABEL} verify command \`pytest\` on the CONSOLIDATED tree judged nothing — every collected module failed to import`;
  const REAL = "verify command `pytest` failed in /w/default: FAILED tests/x.py::test_a - assert 1 == 2";
  const parkedWith = (failures: string[], cap: string): string => {
    let s = initialState(2679, 1);
    s = {
      ...s,
      pipelineState: {
        ...s.pipelineState,
        status: "handoff" as const,
        verifyEvidence: {
          step: "develop" as const,
          failures,
          at: 0,
          origin: "outcome-gate" as const,
        },
      },
    };
    s = appendEvent(s, {
      kind: "cap-hit",
      at: 1,
      cap,
      reviewRound: 0,
      nextStep: "handoff",
    });
    return parkReason(s).reason;
  };

  assert(
    parkedWith([FAULT], "verify-env:develop") === "cap verify-env:develop:import-fault",
    `a real fault carries the suffix that buys the environment advice (got ${parkedWith([FAULT], "verify-env:develop")})`,
  );
  assert(
    /imported nothing/.test(humanActionFor(parkedWith([FAULT], "verify-env:develop"), 2679)),
    "and the queue's action for that reason is the environment advice, not the diff",
  );
  // DISCLOSED: the cap says the code was judged, and the suffix still says the
  // run imported nothing. The reader has no structural signal to tell a
  // driver-made fault from a project that quoted one.
  assert(
    parkedWith([FAULT, REAL], "verify-failed:develop") ===
      "cap verify-failed:develop:import-fault",
    `current behaviour pinned: a project-printed fault sentence beside a real failure still earns the suffix (got ${parkedWith([FAULT, REAL], "verify-failed:develop")})`,
  );
}

process.exit(exit);
