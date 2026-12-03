#!/usr/bin/env bun
/**
 * #2799 (cases A–E) — the develop and product-smoke gates must not kill a suite
 * for being chatty, and a chatty RED must keep the line that says why it failed.
 * Each case drives the REAL executor with a real child: only the executor knows
 * when its own bound breaks, which is the fact the fix turns on.
 *
 * What an overflow then SAYS and what it COSTS — the sentence, the cap, the
 * mutation control, and the executor's retention maths — is in
 * `test-verify-per-worktree-output-overflow-report.ts`.
 *
 * Run:
 *   cd extension && bun smoke-tests/test-verify-per-worktree-output-overflow.ts
 */

import { VERIFY_SUITE_TIMEOUT_ENV } from "../src/work-driver-verify-budget.ts";
import {
  VERIFY_TIMEOUT_LABEL,
  isTimedOutKill,
  verifyCapFor,
} from "../src/work-driver-verify-develop-helpers.ts";
import {
  assert,
  FAIL_LINE,
  FLOOD,
  OVERFLOW_LABEL,
  failedCount,
  makeWorktree,
  perWorktreeGate,
  printer,
  scratch,
  setKnob,
  smokeGate,
  tearDown,
} from "./lib/verify-overflow-harness.ts";

async function main(): Promise<void> {
  const worktree = makeWorktree("base");

  // ── A: the per-worktree develop gate tolerates a chatty green ──────────
  {
    const t0 = Date.now();
    const r = await perWorktreeGate(printer("stdout", 0), worktree);
    assert(
      r.failures.length === 0,
      `A: a 5 MiB stdout run that exits 0 passes the per-worktree gate (${r.failures[0]?.slice(0, 160) ?? "no failure"})`,
    );
    assert(
      Date.now() - t0 < 30_000,
      `A: the flooding run finished in seconds (${Date.now() - t0} ms)`,
    );
  }

  // ── B: the smoke gate tolerates a chatty green ────────────────────────
  {
    const r = await smokeGate(printer("stdout", 0), worktree);
    assert(
      r.failures.length === 0,
      `B: a 5 MiB stdout run that exits 0 passes the smoke gate (${r.failures[0]?.slice(0, 160) ?? "no failure"})`,
    );
  }

  // ── C: a chatty RED keeps the failing line, and says nothing about time ─
  {
    const r = await perWorktreeGate(printer("stdout", 1, FAIL_LINE), worktree);
    const text = r.failures.join("\n");
    assert(r.failures.length === 1, "C: the run produced one failure");
    assert(
      text.includes(FAIL_LINE),
      `C: the failure text still carries the LAST line of the run (${text.slice(-200)})`,
    );
    assert(
      !text.includes(VERIFY_TIMEOUT_LABEL),
      `C: an output overflow is not reported as a timeout (${text.slice(0, 200)})`,
    );
    assert(!text.includes(VERIFY_SUITE_TIMEOUT_ENV), "C: an output overflow names no time knob");
    // A normal red still caps as a red: the overflow mark must not steal the
    // cap from a run that reached a verdict.
    assert(
      verifyCapFor("develop", [text]) === "verify-failed:develop",
      `C: a chatty red still caps verify-failed:develop (got ${verifyCapFor("develop", [text])})`,
    );
  }

  // ── D: the same on stderr ──────────────────────────────────────────────
  {
    const r = await perWorktreeGate(printer("stderr", 1, FAIL_LINE), worktree);
    const text = r.failures.join("\n");
    assert(
      text.includes(FAIL_LINE) && !text.includes(VERIFY_TIMEOUT_LABEL),
      `D: a 5 MiB stderr run that exits 1 keeps its last line and is not a timeout (${text.slice(-200)})`,
    );
  }
}

await main();
tearDown();
const failures = failedCount();
console.log(
  failures === 0
    ? "\nAll develop-gate output-overflow checks passed"
    : `\n${failures} develop-gate output-overflow checks failed`,
);
process.exit(failures === 0 ? 0 : 1);
