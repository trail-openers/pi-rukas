#!/usr/bin/env bun
/**
 * `stripAnsiAndControl` is one pass over one line, so its cost is linear.
 *
 * A strip that re-slices the string once per escape costs the line's length
 * squared, and a caller that runs it on a project's verbose output then hangs
 * with no message. The bound is asserted with the clock against that reference
 * shape, and the two are held to the same output.
 *
 * Offline: fixtures only, no git, no interpreter.
 */
import { stripAnsiAndControl } from "../src/dispatch-deck-line.ts";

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
 * reference for the canary row below, and used by nothing else — the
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

{
  // THE TRAP, measured and not assumed. ONE input at ONE n, so the ratio depends
  // only on the shape of each pass: a growth ratio across two sizes is a load
  // measurement whose distributions overlap, so either bar can be tripped by
  // another process while both strips are exactly as they are. Best of five inside
  // each time keeps a scheduler spike out of the smaller reading. The ratio grows with n, so n is
  // large enough to leave the bar far below it: a busy runner read 27x at 6,000 escapes.
  const CANARY_N = 18_000;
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
}

process.exit(exit);
