#!/usr/bin/env bun
/**
 * #2679 — the environment-fault scan's COST is a property of the gate, not of
 * the project's verbosity.
 *
 * The two shapes the reader must survive: 100k DISTINCT failure rows (an earlier
 * reader pushed every distinct one into an array and deduped each push with
 * `includes`, which is quadratic in the stream and unbounded in memory), and one
 * line of nothing but escape sequences (an earlier reader stripped SGR by
 * slicing the string once per escape, so one escape-dense line cost its length
 * squared). A gate that hangs on a project's verbose run has failed that project
 * exactly as surely as a wrong verdict, and it fails it with no message — so the
 * bound is asserted with the clock, not argued.
 *
 * The escape family is covered here too because the strip and the row predicate
 * are one pass over one line: a non-SGR CSI (`ESC[1A`, `ESC[2K`, `ESC[?25l`), an
 * OSC hyperlink, or a carriage-return progress overwrite used to leave the
 * escape in front of the row, and the `^`-anchored predicates then missed a row
 * the run had printed — turning a real red into a no-round environment verdict.
 *
 * Offline: fixtures only, no git, no interpreter.
 */
import { stripAnsiAndControl } from "../src/dispatch-deck-line.ts";
import { readEnvFaultStream } from "../src/work-driver-verify-env-fault.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const E = String.fromCharCode(27);

function bestOfFiveMs(fn: () => unknown): number {
  let best = Number.POSITIVE_INFINITY;
  for (let attempt = 0; attempt < 5; attempt++) {
    const t0 = performance.now();
    fn();
    best = Math.min(best, performance.now() - t0);
  }
  return best;
}

/**
 * One call to each strip so an equality row can compare them OUTSIDE the timed
 * loop: `bestOfFiveMs` discards what the closure returns, so the canary's output
 * checks cannot be taken from the measured runs.
 */
function bothStrips(text: string): [string, string] {
  return [sliceStripEscapes(text), stripAnsiAndControl(text)];
}

/**
 * The strip the cost bar exists to catch: SGR removed by RE-SLICING the string
 * once per escape, which is quadratic in the line. Kept here as the measured
 * reference for the canary row in section 6, and used by nothing else — the
 * shipped reader is `stripAnsiAndControl`'s single pass.
 */
function sliceStripEscapes(text: string): string {
  let out = text;
  for (let i = 0; i < out.length; i++) {
    if (out.charCodeAt(i) !== 27) continue;
    const close = out.indexOf("m", i);
    if (close < 0) break;
    out = out.slice(0, i) + out.slice(close + 1);
    i = -1;
  }
  return out;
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

/** Three import errors — the bar, so a veto is the only thing that can refuse the fault. */
const FAULT = importFaultStream(3);
const ROW = "FAILED tests/x.py::test_a - assert 1 == 2";

// ─────────────────────────────────────────────────────────────────────────
// 6. The scan's COST is bounded, and so is what it keeps.
//
// The two shapes this file's reader must not be asked to survive: 100k DISTINCT
// failure rows (the old reader pushed every distinct one into an array and
// deduped each push with `includes`, which is quadratic in the stream and
// unbounded in memory), and one line of nothing but escape sequences (the old
// reader stripped SGR by slicing the string once per escape, so a single
// escape-dense line cost its length squared). A gate that hangs on a project's
// verbose run has failed that project exactly as surely as a wrong verdict, and
// it fails it with no message.
{
  const QUADRATIC_BAR_MS = 12_000;
  const rows = Array.from(
    { length: 100_000 },
    (_, i) => `FAILED tests/t${i}.py::test_${i} - assert 1 == 2`,
  )
    .join("\n")
    .slice(0, 5 * 1024 * 1024);
  const started = performance.now();
  const r = readEnvFaultStream(rows);
  const ms = performance.now() - started;
  assert(
    ms < QUADRATIC_BAR_MS,
    `5 MiB of 100k distinct failure rows scans well under the per-file ceiling (took ${ms.toFixed(0)} ms, bar ${QUADRATIC_BAR_MS} ms)`,
  );
  assert(
    r.failedRowLines.length <= 3,
    `the kept rows are capped, not the whole stream (kept ${r.failedRowLines.length})`,
  );
  assert(!r.allModulesImportError, "rows that ran are never read as the fault");

  const distinct = Array.from(
    { length: 100_000 },
    (_, i) => `E   ModuleNotFoundError: No module named 'm${i}'\nERROR tests/x${i}.py`,
  )
    .join("\n")
    .slice(0, 5 * 1024 * 1024);
  const started2 = performance.now();
  const d = readEnvFaultStream(distinct);
  const ms2 = performance.now() - started2;
  assert(
    ms2 < QUADRATIC_BAR_MS,
    `5 MiB of many distinct import-error rows scans under the ceiling (took ${ms2.toFixed(0)} ms, bar ${QUADRATIC_BAR_MS} ms)`,
  );
  assert(
    d.importErrorLines.length <= 3 && d.failedRowLines.length === 0,
    `the import-error bar counts LINES while kept evidence stays capped (kept ${d.importErrorLines.length})`,
  );

  const escapeDense = `${E}[0m`.repeat((5 * 1024 * 1024) / 4);
  const started3 = performance.now();
  const e = readEnvFaultStream(escapeDense);
  const ms3 = performance.now() - started3;
  assert(
    ms3 < QUADRATIC_BAR_MS,
    `5 MiB of ESC[0m on ONE line scans under the ceiling (took ${ms3.toFixed(0)} ms, bar ${QUADRATIC_BAR_MS} ms)`,
  );
  assert(e.failedRowLines.length === 0, "a line of nothing but escapes names no row");

  // THE TRAP, measured and not assumed. ONE input at ONE n, so the ratio depends
  // only on the shape of each pass: a growth ratio across two sizes is a load
  // measurement whose distributions overlap, so either bar can be tripped by
  // another process while both strips are exactly as they are. Best of five inside
  // each time keeps a scheduler spike out of the smaller reading, and n is the
  // smallest size where the shipped reading sits well above the clock's resolution.
  const CANARY_N = 6_000;
  const SAME_INPUT_RATIO_BAR = 30;
  const canaryInput = `${E}[0m`.repeat(CANARY_N);
  const [canaryQuadraticOut, canaryShippedOut] = bothStrips(canaryInput);
  assert(
    canaryShippedOut === canaryQuadraticOut && canaryQuadraticOut === "",
    `on the timed canary line both strips keep nothing (shipped ${canaryShippedOut.length}, reference ${canaryQuadraticOut.length})`,
  );

  // Output is asserted where the strip has something to keep: a canary row on an
  // all-escape line says nothing about a pass that returns "" for every input,
  // and the ratio would read its ~0.0001 ms as speed. On a line that keeps one
  // character per escape, a no-op or a truncating strip is RED on the string.
  const KEPT_N = 1_000;
  const keptInput = `${E}[0mx`.repeat(KEPT_N);
  const [keptQuadraticOut, keptShippedOut] = bothStrips(keptInput);
  assert(
    keptShippedOut === "x".repeat(KEPT_N) && keptQuadraticOut === keptShippedOut,
    `the shipped single pass keeps every character the reference keeps, on ${KEPT_N} escapes with kept text between (kept ${keptShippedOut.length})`,
  );

  // And on the shapes the escape families above only cover through the reader:
  // kept text with the escapes of a decorated row around it.
  const mixedLine = `${E}[31mFAILED tests/x.py::test_a${E}[0m - assert 1 == 2${E}[m`;
  const mixedExpected = "FAILED tests/x.py::test_a - assert 1 == 2";
  const [mixedQuadraticOut, mixedShippedOut] = bothStrips(mixedLine);
  assert(
    mixedShippedOut === mixedExpected && mixedQuadraticOut === mixedShippedOut,
    `shipped and reference agree on a decorated row, non-empty (got ${JSON.stringify(mixedShippedOut)})`,
  );

  const quadraticMs = bestOfFiveMs(() => sliceStripEscapes(canaryInput));
  const shippedMs = bestOfFiveMs(() => stripAnsiAndControl(canaryInput));
  assert(
    quadraticMs > SAME_INPUT_RATIO_BAR * shippedMs,
    `the harness CAN see the quadratic strip it is guarding against: re-slicing once per escape took ${quadraticMs.toFixed(1)} ms against the shipped single pass's ${shippedMs.toFixed(3)} ms on the SAME ${CANARY_N.toLocaleString("en-US")}-escape line (${(quadraticMs / shippedMs).toFixed(1)}x, bar ${SAME_INPUT_RATIO_BAR}x), so the fast scans above are an observation and not a blind spot`,
  );

  // The kept evidence is bounded per LINE as well as in count: a runner that
  // prints a one-megabyte detail after a row cannot make the fault's reason
  // carry the document.
  const longRow = `FAILED tests/x.py::test_a - ${"d".repeat(100_000)}`;
  const lr = readEnvFaultStream(`${longRow}\n`);
  assert(
    lr.failedRowLines.length === 1 && (lr.failedRowLines[0]?.length ?? 0) < 400,
    `a kept row is length-bounded (kept ${lr.failedRowLines[0]?.length})`,
  );
}

// ─────────────────────────────────────────────────────────────────────────
// 2. Every escape family, and the carriage-return overwrite: each must keep the
//    row it decorates, so the run stays a code failure with its corrective round.
//
// The direction of the risk is the whole reason these are blocking: an escape
// the strip does not know is INVISIBLE to the `^`-anchored row predicates and
// VISIBLE to the substring import test, so a stream of three import errors plus
// one decorated row used to answer "every module failed to import" — the
// no-round environment verdict over a failure the runner printed.
{
  const decorated: [string, string][] = [
    ["a non-SGR CSI before the row (cursor move + erase + cursor hide)", `${E}[1A${E}[2K${E}[?25l${ROW}`],
    ["an OSC hyperlink wrapped around the row", `${E}]8;;http://x${E}\\${ROW}${E}]8;;${E}\\`],
    ["a carriage-return progress overwrite", `progress 50%\r${ROW}`],
    ["a 256-colour SGR pair around the row", `${E}[38;5;196m${ROW}${E}[0m`],
    ["a 256-colour pair with a background", `${E}[48;5;9;38;5;15m${ROW}${E}[m`],
    ["a two-char escape before the row", `${E}M${ROW}`],
    ["an OSC window-title sequence terminated by BEL", `${E}]0;title\x07${ROW}`],
  ];
  for (const [name, line] of decorated) {
    const r = readEnvFaultStream(`${FAULT}${line}\n`);
    assert(
      r.failedRowLines.length > 0 && !r.allModulesImportError,
      `${name}: the decorated row is a row and the run keeps its verdict (fault ${r.allModulesImportError}, rows ${r.failedRowLines.length})`,
    );
  }

  // The control that makes the rows above non-vacuous: the SAME three import
  // errors with no row at all IS the fault, so a passing row above is the strip
  // doing its job and not the fixture forgetting to be a fault.
  assert(
    readEnvFaultStream(FAULT).allModulesImportError,
    "control: the same three import errors with no row are still the fault",
  );

  // A row is never INVENTED by the extra reading: a line whose only content is
  // escapes names nothing, whatever the strip does to it.
  assert(
    readEnvFaultStream(`${FAULT}${E}[1A${E}[2K${E}[?25l${E}]8;;x${E}\\\n`).failedRowLines.length === 0,
    "a line of nothing but escapes names no row (the extra reading cannot invent one)",
  );

  // The published fault never carries the escapes of the line it quotes.
  const coloured = FAULT.split("\n")
    .map((l) => (l.length > 0 ? `${E}[31m${l}${E}[0m` : l))
    .join("\n");
  const cr = readEnvFaultStream(coloured);
  assert(
    cr.allModulesImportError && cr.failedRowLines.length === 0,
    "a fully coloured all-collection-error run is still the fault",
  );
  assert(
    (cr.firstImportError ?? "").includes(E) === false,
    `the kept evidence carries no escape bytes (got: ${JSON.stringify(cr.firstImportError)})`,
  );
}

process.exit(exit);
