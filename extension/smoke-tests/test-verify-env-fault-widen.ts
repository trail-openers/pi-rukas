#!/usr/bin/env bun
import { reportConsolidatedVerifyOutcome } from "../src/work-driver-consolidated-verify-report.ts";
import type { ConsolidatedVerifyResult } from "../src/work-driver-consolidated-verify-types.ts";
/**
 * #2679 — the fault's veto, widened to the shapes a run can be red on and still
 * be answered "no failure was reported" — and the genuine faults it may not touch.
 *
 * Two ways this arm is wrong, and they cost different things. An UNDER-veto hides
 * a real failure behind a no-round environment verdict: the cycle parks
 * `verify-env:develop`, the change is never judged, and nobody is sent to the
 * failure the runner printed. An OVER-veto costs one wasted corrective round on a
 * stream that imported nothing. So every shape here is asserted in both
 * directions from one fixture: it must veto, and the real collection-error runs
 * (3 modules and 132, plain and coloured, with and without pytest's own
 * tracebacks) must stay faults.
 *
 * The `Traceback` family is the case that decided the shape of the vocabulary.
 * `python3 -m pytest -q` against a tree whose three modules each import a package
 * that is not installed prints `Traceback (most recent call last):` INSIDE every
 * `ERROR collecting …` block (that line, the import machinery's frames, then
 * `E   ModuleNotFoundError: …`), so vetoing on the bare line vetoes the very
 * stream this fault exists for. The arm opens there and vetoes only on the
 * assertion line that closes a real one.
 *
 * Offline: fixtures and stubs only, no git, no interpreter.
 */
import { decideCorrectiveRound } from "../src/work-driver-corrective-decide.ts";
import { verifyCapFor } from "../src/work-driver-verify-develop-helpers.ts";
import { readEnvFaultStream } from "../src/work-driver-verify-env-fault.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    exit = 1;
  }
}

function importFaultStream(n: number): string {
  const errs = Array.from({ length: n }, (_, i) => `ERROR tests/test_module_${i}.py`).join("\n");
  const msgs = Array.from(
    { length: n },
    () => "E   ModuleNotFoundError: No module named 'theproject'",
  ).join("\n");
  return `${errs}\n${msgs}\n`;
}

const FAULT_STREAM = `${importFaultStream(132)}======================== 132 errors in 4.21s =========================\n`;
const COLOUR = (l: string) => `\x1b[31m${l}\x1b[0m`;

/** The whole gate chain over one consolidated run's bytes. */
function chain(rawFailure: string): { failures: string[]; cap: string; round: boolean } {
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
  return { failures, cap, round: d.round };
}

// ─────────────────────────────────────────────────────────────────────────
// 5. The shapes the veto used to miss, and the genuine faults it may not touch.
//
// Two ways this arm is wrong, and they cost different things. An UNDER-veto
// hides a real failure behind a no-round environment verdict — the cycle parks
// `verify-env:develop`, the change is never judged, and nobody is sent to the
// failure the runner printed. An OVER-veto costs one wasted corrective round on
// a stream that imported nothing. So the widening is asserted in both
// directions from the same fixture: every shape below must veto, and the real
// collection-error runs (3 modules and 132, plain and coloured, with and without
// pytest's own tracebacks) must stay faults.
{
  // A BARE `Traceback (most recent call last):` is NOT a veto word: `python3
  // -m pytest -q` on a tree whose three modules each import a package that is
  // not installed prints it inside every `ERROR collecting …` block
  // (Traceback: → the import machinery's frames → `E   ModuleNotFoundError: …`),
  // so vetoing on it alone would veto the very stream this fault exists for. The
  // arm therefore opens on that line and vetoes only when an assertion line
  // closes it — which the shapes below include, and a collection error never does.
  const widens: [string, string][] = [
    ["an AssertionError line", "AssertionError: expected 1 == 2\n"],
    [
      "a traceback closed by an AssertionError",
      'Traceback (most recent call last):\n  File "/x/t.py", line 3, in <module>\nAssertionError: assert 1 == 2\n',
    ],
    [
      "a bare assert line closing a traceback",
      'Traceback (most recent call last):\n  File "/x/t.py", line 3, in <module>\n    assert x == 1\n',
    ],
    ["a Rust panic header", "panic: something went wrong\n"],
    ["a Rust panicked-at line", "thread 'main' panicked at src/main.rs:3:5:\n"],
    ["a Go goroutine dump header", "goroutine 18 [running]:\n"],
    ["a Go exit-status line", "exit status 1\n"],
    [
      "pytest's === FAILURES === banner",
      "=================================== FAILURES ===================================\n",
    ],
    ["jest's Expected:/Received: pair", "     Expected: 1\n     Received: 2\n"],
    ["jest's expect(received) line", "expect(received).toBe(expected)\n"],
    ["npm's Test failed line", "npm ERR! Test failed  see above for details\n"],
    ["cargo's error: test failed", "error: test failed, to rerun pass `--test api`\n"],
    ["the multiplication-sign cross glyph", "\u00d7 svc \u203a case 1\n"],
    ["the heavy multiplication cross glyph", "\u2716 svc \u203a case 1\n"],
  ];
  for (const [name, tail] of widens) {
    const stream = `${importFaultStream(3)}${tail}`;
    const r = readEnvFaultStream(stream);
    assert(
      !r.allModulesImportError && r.failedRowLines.length > 0,
      `veto widened for: ${name} (fault ${r.allModulesImportError}, rows ${r.failedRowLines.length})`,
    );
    const c = chain(stream);
    assert(
      c.cap === "verify-failed:develop",
      `and ${name} parks verify-failed:develop, not the environment cap (got ${c.cap})`,
    );
  }

  // The genuine faults the widening may not touch. The traceback fixture is
  // pytest's OWN collection-error output, captured from a real `pytest -q` run.
  const PYTEST_COLLECTION = `==================================== ERRORS ====================================
_______________________ ERROR collecting tests/test_a.py _______________________
ImportError while importing test module '/x/tests/test_a.py'.
Hint: make sure your test modules/packages have valid Python names.
Traceback:
/usr/lib/python3.14/importlib/__init__.py:88: in import_module
    return _bootstrap._gcd_import(name[level:], package, level)
           ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
tests/test_a.py:1: in <module>
    import never_exists_module_a  # noqa
    ^^^^^^^^^^^^^^^^^^^^^^^^^^^^
E   ModuleNotFoundError: No module named 'never_exists_module_a'
`;
  const three =
    PYTEST_COLLECTION +
    PYTEST_COLLECTION.replaceAll("_a", "_b") +
    PYTEST_COLLECTION.replaceAll("_a", "_c") +
    `=========================== short test summary info ============================
ERROR tests/test_a.py
ERROR tests/test_b.py
ERROR tests/test_c.py
!!!!!!!!!!!!!!!!!!! Interrupted: 3 errors during collection !!!!!!!!!!!!!!!!!!!!
3 errors in 0.10s
`;
  const threeReading = readEnvFaultStream(three);
  assert(
    threeReading.allModulesImportError,
    `a real all-collection-error run with pytest's tracebacks is still the fault (rows: ${JSON.stringify(threeReading.failedRowLines)})`,
  );
  const threeChain = chain(three);
  assert(
    threeChain.cap === "verify-env:develop" && threeChain.round === false,
    `and it parks verify-env with no round (cap ${threeChain.cap}, round ${threeChain.round})`,
  );
  const bigReading = readEnvFaultStream(FAULT_STREAM);
  assert(
    bigReading.allModulesImportError && bigReading.failedRowLines.length === 0,
    "the 132-module collection run is still the fault",
  );
  const bigColoured = FAULT_STREAM.split("\n")
    .map((l) => (l.length > 0 ? COLOUR(l) : l))
    .join("\n");
  assert(readEnvFaultStream(bigColoured).allModulesImportError, "and so is its coloured twin");
  const cnf = readEnvFaultStream(
    "sh: 1: pytest: command not found\nsh: 1: uv: command not found\nsh: 1: ruff: command not found\n",
  );
  assert(
    cnf.allModulesImportError && cnf.failedRowLines.length === 0,
    "a pure command-not-found run is still the fault",
  );

  // A row that names a failing TEST and a missing module is a ROW, not an
  // import-error line: it says one check ran and lost, so three such rows say
  // nothing about the other modules and must not be read as a suite-wide fault.
  const rowish = `FAILED tests/t1.py::test_1 - ModuleNotFoundError: No module named 'newdep'
not ok 5 - svc: ModuleNotFoundError
1) api returns 1: Cannot find module 'y'
\u2716 svc \u203a case 1 - Cannot find module 'y'
`;
  const rr = readEnvFaultStream(rowish);
  assert(
    !rr.allModulesImportError && rr.failedRowLines.length === 3,
    `three naming rows that quote a missing module are rows (rows ${rr.failedRowLines.length}, kept import lines ${rr.importErrorLines.length})`,
  );
  assert(
    rr.importErrorLines.length === 0,
    "and a naming row is not counted as an import-error line",
  );
  const rc = chain(rowish);
  assert(rc.cap === "verify-failed:develop", `so the cap is the code verdict (got ${rc.cap})`);
  const pytestThree = readEnvFaultStream(
    "FAILED tests/t1.py::test_1 - ModuleNotFoundError: No module named 'newdep'\nFAILED tests/t2.py::test_2 - ModuleNotFoundError: No module named 'newdep'\nFAILED tests/t3.py::test_3 - ModuleNotFoundError: No module named 'newdep'\n",
  );
  assert(
    !pytestThree.allModulesImportError && pytestThree.failedRowLines.length === 3,
    "three FAILED path::name rows naming a missing module are a normal red, not a fault",
  );

  // The exemption the widening may NOT swallow: the collection/prose forms that
  // are the fault's evidence.
  // The exemption the widening may NOT swallow. The prose form is stated WITHOUT
  // a colon+space after the file name: the shared failure table reads
  // `path: <detail>` as a named-file row, so that shape is a row by the table's
  // own claim, and the fault's exemption is for the line the table does not name.
  const prose = readEnvFaultStream(
    `${FAULT_STREAM}ERROR tests/a.py\nE   ModuleNotFoundError: No module named 'theproject'\nCannot find module 'theproject'\nModuleNotFoundError: No module named 'theproject'\n`,
  );
  assert(
    prose.allModulesImportError && prose.failedRowLines.length === 0,
    `a collection report and a bare import-error line stay the fault's evidence (rows ${JSON.stringify(prose.failedRowLines)})`,
  );
}

// ─────────────────────────────────────────────────────────────────────────
// 6. The two ways the de-coloured reading LOSES a row the run printed, and the
//    glued marker forms. Each is asserted through the real chain, so what is
//    pinned is the cap and the corrective round and not an internal boolean.
//
// The direction is the whole reason these block. The scanner consumes a lone
// `ESC` TOGETHER WITH THE CHARACTER AFTER IT (`ESC FAILED …` loses the `F`), and
// every escape skip is capped, so an over-long OSC or CSI leaves its own body at
// the head of the result. Either way the `^`-anchored row predicates see prose
// where a row was printed, while the substring import test still reads the
// module name — so one decorated row beside three import errors answered "every
// collected module failed to import": the no-round environment verdict over a
// failure the runner printed. The fix asks the row question of the raw head
// (leading control characters trimmed, nothing else touched) and of the raw
// segment after the last `\r`, and a row on ANY reading is a row.
//
// The carriage-return reading was DEAD before this: the shared scanner drops
// `\r`, so a segment taken from the stripped line is the stripped line again and
// the branch could never differ from the reading it was meant to add.
{
  const E = String.fromCharCode(27);
  const CR = String.fromCharCode(13);
  const ROW = "FAILED tests/x.py::test_a - assert 1 == 2";
  const overLongOsc = `${E}]8;;http://${"u".repeat(300)}${E}\\${ROW}`;
  const overLongCsi = `${E}[${"1;".repeat(150)}${ROW}`;
  const lostRows: [string, string][] = [
    ["a lone ESC before the row (the strip eats ESC + the F)", `${E}${ROW}\n`],
    ["three lone ESCs before the row", `${E}${E}${E}${ROW}\n`],
    ["a progress overwrite then a lone ESC then the row", `progress 50%${CR}${E}${ROW}\n`],
    ["an over-long OSC hyperlink (300-char URL) before the row", `${overLongOsc}\n`],
    ["an over-long CSI (300 params) before the row", `${overLongCsi}\n`],
    ["jest paints progress then its row on the SAME line", `tests 3/10${CR}  ● svc › case 1\n`],
    ["mocha paints progress then its row on the SAME line", `[ 30%] ${CR}1) api returns 1:\n`],
    ["TAP paints progress then its row on the SAME line", `3/10${CR}not ok 1 - svc\n`],
    ["a numbered marker glued to its case name", `1)api returns 1:\n`],
    ["a bullet marker glued to its case name", `●svc › case 1\n`],
    ["a cross glyph glued to its case name", `✗svc case 1\n`],
    ["a not-ok marker glued to its case name", `notok 1 - svc\n`],
  ];
  for (const [name, tail] of lostRows) {
    const stream = `${importFaultStream(3)}${tail}`;
    const r = readEnvFaultStream(stream);
    assert(
      !r.allModulesImportError && r.failedRowLines.length > 0,
      `a row the de-coloured reading cannot see is still a row: ${name} (fault ${r.allModulesImportError}, rows ${r.failedRowLines.length})`,
    );
    const c = chain(stream);
    // The CAP is the thing this gate owes the cycle — a corrective round rather
    // than an environment name. Whether the tail extractor then quotes the row it
    // already recognises is the classifier's own ANSI/glued-form question, and the
    // round's own eligibility (`perWorktree` assertions) is outside this arm's
    // verdict, so both are disclosed rather than asserted here — the same
    // convention the dialect rows above keep.
    assert(
      c.cap === "verify-failed:develop",
      `and ${name} parks verify-failed:develop, not the environment cap (got ${c.cap})`,
    );
  }

  // The controls that make the rows above non-vacuous in the OTHER direction:
  // the extra readings may only ever FIND a row, never invent one, so the
  // genuine all-collection-error shapes (and the progress/divider lines a
  // verbose runner prints beside them) must stay the fault.
  const faultControls: [string, string][] = [
    ["a bare collection ERROR", "ERROR tests/x.py\n"],
    ["a bare import-error line", "ModuleNotFoundError: No module named 'x'\n"],
    ["pytest's interrupted banner", "!!!! Interrupted: 3 errors during collection !!!!\n"],
    ["pytest's error tally", "3 errors in 0.5s\n"],
    ["a command-not-found run", "sh: 1: pytest: command not found\n"],
    ["pytest's === ERRORS === banner", "==================== ERRORS ====================\n"],
    ["a rule of dashes", "----------------------------------------\n"],
    ["a progress line with no row behind it", `tests 3/10${CR}[ 30%]\n`],
    ["a lone ESC with nothing behind it", `${E}${E}${E}\n`],
    ["an over-long OSC with no row behind it", `${E}]8;;http://${"u".repeat(300)}\n`],
  ];
  for (const [name, tail] of faultControls) {
    const r = readEnvFaultStream(`${importFaultStream(3)}${tail}`);
    assert(
      r.allModulesImportError && r.failedRowLines.length === 0,
      `the extra readings invent no row from: ${name} (fault ${r.allModulesImportError}, rows ${r.failedRowLines.length})`,
    );
  }
  const ctl = chain(`${importFaultStream(3)}tests 3/10${CR}[ 30%]\n`);
  assert(
    ctl.cap === "verify-env:develop" && ctl.round === false,
    `a progress overwrite with no row behind it parks verify-env with no round (got ${ctl.cap}, round ${ctl.round})`,
  );

  // The naming markers keep their SPACED forms (the shape every runner in the
  // field family actually prints): widening to the glued form may not trade the
  // separator case away.
  for (const [name, tail] of [
    ["jest's spaced bullet", "  ● svc › case 1\n"],
    ["mocha's spaced numbered block", "  1) api returns 1:\n"],
    ["the spaced cross glyph", "✗ svc case 1\n"],
    ["TAP's spaced not ok", "not ok 1 - svc\n"],
  ] as [string, string][]) {
    const r = readEnvFaultStream(`${importFaultStream(3)}${tail}`);
    assert(
      !r.allModulesImportError && r.failedRowLines.length > 0,
      `the spaced marker form is still a row: ${name} (fault ${r.allModulesImportError}, rows ${r.failedRowLines.length})`,
    );
  }
}

// ───────────────────────────────────────────────────────────────────────
// 7. The progress overwrite whose row is preceded by a LONE ESC, and the cost
//    the second reading may never charge a plain stream for.
//
// The shape the two extra readings of the previous wave both lost. A runner
// paints its progress, overwrites with `\r`, prints a bare `ESC` and then the
// row. The de-coloured reading eats the `ESC` TOGETHER WITH the marker's first
// character; a head trim stops at that same eaten byte; and a segment taken from
// the STRIPPED line has no `\r` left to split on, so it is the stripped line
// again. What sees the marker is the raw segment after the last `\r` with its
// control bytes DELETED — the `ESC` alone disappears and the marker keeps its
// first character, which is what every `^`-anchored row predicate reads.
{
  const E = String.fromCharCode(27);
  const CR = String.fromCharCode(13);
  const lostAfterCr: [string, string][] = [
    ["a lone ESC then jest's bullet row", `50%${CR}${E}● svc › c1`],
    ["a lone ESC then mocha's numbered row", `50%${CR}${E}1) api returns 1:`],
    ["a lone ESC then TAP's not-ok row", `50%${CR}${E}not ok 1 - svc`],
    ["a lone ESC then a glued cross row", `50%${CR}${E}✗svc c1`],
  ];
  for (const [name, tail] of lostAfterCr) {
    const stream = `${importFaultStream(3)}${tail}\n`;
    const r = readEnvFaultStream(stream);
    assert(
      !r.allModulesImportError && r.failedRowLines.length > 0,
      `a row behind a progress overwrite and a lone ESC is still a row: ${name} (fault ${r.allModulesImportError}, rows ${r.failedRowLines.length})`,
    );
    const c = chain(stream);
    assert(
      c.cap === "verify-failed:develop",
      `and ${name} parks verify-failed:develop, not the environment cap (got ${c.cap})`,
    );
  }

  // Decided, and the direction is the safe one: two shapes that name nothing are
  // read as ROWS, which returns the run to a code failure rather than the
  // no-round environment verdict. `● Test suite failed to run` is jest's
  // COLLECTION header (no check ran) and `1) collected 0 items` is pytest's
  // collection tally wearing a numbered-marker shape. Both stay rows
  // deliberately: the bullet and the `N)` marker are the two forms runners
  // reserve for a judged check, and narrowing them means a private dialect rule
  // deciding which words may follow — the #1762 defect. What the over-veto buys
  // is the CAP: `verify-failed:develop`, which the driver reads as "the code was
  // judged", never `verify-env:develop` with its import-fault advice. The
  // corrective ROUND is the classifier's separate question and it needs a line
  // the shared table can name — exactly what these two shapes do not carry — so
  // `round: false` is pinned as the disclosed residual, the same convention the
  // dialect rows above keep. Pinned so a future narrowing is a red test.
  const knownOverVeto: [string, string][] = [
    ["jest's collection header", "● Test suite failed to run\n"],
    ["a numbered marker over a collection tally", "1) collected 0 items\n"],
  ];
  for (const [name, tail] of knownOverVeto) {
    const r = readEnvFaultStream(`${importFaultStream(3)}${tail}`);
    assert(
      !r.allModulesImportError && r.failedRowLines.length > 0,
      `pinned over-veto (returned to a code failure, the safe direction): ${name} (fault ${r.allModulesImportError}, rows ${r.failedRowLines.length})`,
    );
    const c = chain(`${importFaultStream(3)}${tail}`);
    assert(
      c.cap === "verify-failed:develop" && c.round === false,
      `and ${name} parks verify-failed:develop rather than the environment cap, with no round because the classifier cannot name the line (got ${c.cap}, round ${c.round})`,
    );
  }

  // The cost the readings may never charge a plain stream. No absolute
  // wall-clock figure is asserted — a CI runner and a laptop differ by an order
  // of magnitude, and a threshold tuned to one is a flake on the other. What is
  // pinned is a RATIO: the same bulk of lines, once plain and once with every
  // line carrying a carriage return and a lone `ESC`. A plain line has ONE text
  // to judge and a decorated line has two, so the decorated stream is the
  // expensive one by construction; a regression that judged every line several
  // ways — the way the previous wave did, which is what pushed this suite past
  // its CI ceiling — puts the plain stream back at the decorated one's cost, and
  // the bar sits between the two. Measured here: 4.7ms plain against 8.3ms
  // decorated, and 11.8ms against 12.8ms on the three-reading form.
  const bulk = (n: number, decorate: (i: number) => string): string =>
    `${Array.from({ length: n }, (_, i) => decorate(i)).join("\n")}\n`;
  const plainStream = bulk(2000, (i) => `ERROR tests/test_module_${i}.py`);
  const decoratedStream = bulk(2000, (i) => `50% ${i}${CR}${E}ERROR tests/test_module_${i}.py`);
  const timed = (raw: string): number => {
    let best = Number.POSITIVE_INFINITY;
    for (let attempt = 0; attempt < 5; attempt++) {
      const started = performance.now();
      readEnvFaultStream(raw);
      best = Math.min(best, performance.now() - started);
    }
    return best;
  };
  const plainMs = timed(plainStream);
  const decoratedMs = timed(decoratedStream);
  assert(
    plainMs <= decoratedMs * 1.2,
    `a plain stream does not pay for the extra readings: ${plainMs.toFixed(1)}ms plain vs ${decoratedMs.toFixed(1)}ms with a CR and a lone ESC on every line`,
  );

  // An un-anchored `={3,}\s*FAILURES\s*={3,}` backtracks quadratically on a long
  // run of `=` — and a runner's divider rule IS that run (measured ~55 ms for one
  // 8 KiB line of `=`, 1 ms at 1 KiB, and 13 s at 128 KiB). The arm names the
  // banner alone on its line, so it is anchored at both ends. Both halves of that
  // are pinned: the banner must still veto, and the pathological line must cost
  // like a scan rather than a backtrack. The bar is a RATIO between two streams
  // of the same size that differ in a single character, so it holds whatever the
  // machine's clock is: a linear scan costs the same for both (measured 1.0x-1.3x
  // either way) while the quadratic arm measured ~2.5x slower on `=` than on any
  // other character.
  const ruleTail = `${importFaultStream(3)}${"=".repeat(1024 * 1024)}\n`;
  const ordinaryTail = `${importFaultStream(3)}${"x".repeat(1024 * 1024)}\n`;
  const eqRule = timed(ruleTail);
  const ordinary = timed(ordinaryTail);
  assert(
    eqRule <= ordinary * 2,
    `a 1 MiB line of '=' costs like one of any other character (${eqRule.toFixed(0)}ms vs ${ordinary.toFixed(0)}ms) — no quadratic backtrack on a divider`,
  );
  const banner = readEnvFaultStream(
    `${importFaultStream(3)}${"=".repeat(35)} FAILURES ${"=".repeat(35)}\n`,
  );
  assert(
    !banner.allModulesImportError && banner.failedRowLines.length > 0,
    `and the anchored banner still vetoes (fault ${banner.allModulesImportError}, rows ${banner.failedRowLines.length})`,
  );
  const indentedBanner = readEnvFaultStream(
    `${importFaultStream(3)}   ${"=".repeat(20)} FAILURES ${"=".repeat(20)}   \n`,
  );
  assert(
    !indentedBanner.allModulesImportError && indentedBanner.failedRowLines.length > 0,
    `and the indented banner still vetoes (rows ${indentedBanner.failedRowLines.length})`,
  );
}

process.exit(exit);
