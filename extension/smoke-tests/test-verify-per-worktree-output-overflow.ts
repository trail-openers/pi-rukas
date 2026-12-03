#!/usr/bin/env bun
/**
 * #2799 (cases A–E) — the develop and product-smoke gates must not kill a suite
 * for being chatty, and a chatty RED must keep the line that says why it failed.
 * Each case drives the REAL executor with a real child: only the executor knows
 * when its own bound breaks, which is the fact the fix turns on.
 *
 * A drained run is judged on its own exit — exit 0 passes, exit 1 is an ordinary
 * red quoted from its tail — and the only thing the elision adds to a red's text
 * is the explicit line naming what was omitted. What an overflow kill (the
 * non-drain shape) SAYS and what it COSTS — the sentence, the cap, the mutation
 * control and the executor's retention maths — is in
 * `test-verify-per-worktree-output-overflow-report.ts` and
 * `test-verify-per-worktree-output-overflow-executor.ts`.
 *
 * Run:
 *   cd extension && bun smoke-tests/test-verify-per-worktree-output-overflow.ts
 */

import { VERIFY_SUITE_TIMEOUT_ENV } from "../src/work-driver-verify-budget.ts";
import {
  VERIFY_OUTPUT_ELIDED_LABEL,
  VERIFY_TIMEOUT_LABEL,
  verifyCapFor,
} from "../src/work-driver-verify-develop-helpers.ts";
import {
  ELISION_TAG,
  FAIL_LINE,
  OVERFLOW_LABEL,
  assert,
  failedCount,
  gateFlood,
  makeWorktree,
  perWorktreeGate,
  smokeGate,
  tearDown,
} from "./lib/verify-overflow-harness.ts";

async function main(): Promise<void> {
  // ONE worktree for every case: it is a committed repo the gate reads nothing out
  // of, and one `git init` per case bought nothing but time.
  const worktree = makeWorktree("base");
  // ONE flooding child per printer shape: cases A and B read the same green stdout
  // run through two gates, and re-printing ~3.5 MB for the second tells us nothing
  // the first did not.
  const green = gateFlood("stdout", 0);

  // ── A: the per-worktree develop gate tolerates a chatty green ──────────
  {
    const r = await perWorktreeGate(green, worktree);
    assert(
      r.failures.length === 0,
      `A: a run past the output bound that exits 0 passes the per-worktree gate (${r.failures[0]?.slice(0, 160) ?? "no failure"})`,
    );
  }

  // ── B: the smoke gate tolerates a chatty green ────────────────────────
  {
    const r = await smokeGate(green, worktree);
    assert(
      r.failures.length === 0,
      `B: a run past the output bound that exits 0 passes the smoke gate (${r.failures[0]?.slice(0, 160) ?? "no failure"})`,
    );
  }

  // ── C: a chatty RED is an ordinary red, with the omitted count said ─────
  //
  // The revised design (#2799 fix wave): a drained non-zero exit is NOT an overflow
  // event. It is the run's own verdict — the real exit code, `killed: false` — so it
  // caps `verify-failed:develop` and earns the corrective round like any other red.
  // What the bound decided is how much was quoted, and the failure text says that
  // plainly: one line naming the omitted characters, BEFORE the tail window.
  {
    const r = await perWorktreeGate(gateFlood("stdout", 1, FAIL_LINE), worktree);
    const text = r.failures.join("\n");
    assert(r.failures.length === 1, "C: the run produced one failure");
    assert(
      text.includes(FAIL_LINE),
      `C: the failure text still carries the LAST line of the run (${text.slice(-200)})`,
    );
    assert(
      text.startsWith(VERIFY_OUTPUT_ELIDED_LABEL),
      `C: the failure text LEADS with the elision notice (${text.slice(0, 120)})`,
    );
    assert(
      /character\(s\) of the gate's output were omitted between the head and the tail/.test(text),
      `C: the failure text says how much was omitted (${text.slice(0, 200)})`,
    );
    assert(
      text.indexOf("were omitted between the head and the tail") < text.lastIndexOf(FAIL_LINE),
      "C: the omitted-count line sits BEFORE the tail window, so a tail-only reader still sees it",
    );
    assert(
      !text.includes(VERIFY_TIMEOUT_LABEL),
      `C: a chatty red is not reported as a timeout (${text.slice(0, 200)})`,
    );
    assert(!text.includes(VERIFY_SUITE_TIMEOUT_ENV), "C: a chatty red names no time knob");
    assert(
      !text.includes(OVERFLOW_LABEL),
      "C: a chatty red does not carry the no-verdict overflow label",
    );
    assert(
      !text.includes("the run reached no verdict"),
      "C: a chatty red never says it reached no verdict — its exit code is the verdict",
    );
    // A normal red still caps as a red: the elision must not steal the cap from a
    // run that reached a verdict.
    assert(
      verifyCapFor("develop", [text]) === "verify-failed:develop",
      `C: a chatty red still caps verify-failed:develop (got ${verifyCapFor("develop", [text])})`,
    );
  }

  // ── D: the same on stderr ──────────────────────────────────────────────
  {
    const r = await perWorktreeGate(gateFlood("stderr", 1, FAIL_LINE), worktree);
    const text = r.failures.join("\n");
    assert(
      text.includes(FAIL_LINE) && !text.includes(VERIFY_TIMEOUT_LABEL),
      `D: a run past the bound on stderr that exits 1 keeps its last line and is not a timeout (${text.slice(-200)})`,
    );
    assert(
      text.includes("stderr") &&
        text.includes("were omitted between the head and the tail"),
      `D: the failure names the stream that overflowed and the count dropped (${text.slice(0, 220)})`,
    );
  }

  // ── E: the elision notice is not the routing label ─────────────────────
  //
  // The notice sits inside the project's own stream, so its tag is `[output elided]`.
  // Were it the cap label, a project that printed the driver's own marker — or the
  // notice itself, which is what a chatty gate that replays its log does — would have
  // `isVerifyOutputOverflowFailure` answered by its own prose and a real code failure
  // would lose its corrective round.
  {
    const r = await perWorktreeGate(gateFlood("stdout", 1, FAIL_LINE), worktree);
    const raw = r.records.map((rec) => rec.raw ?? "").join("\n");
    assert(
      raw.includes(ELISION_TAG),
      `E: the drained stream carries the elision notice (${raw.slice(262100, 262240)})`,
    );
    assert(
      !raw.includes(OVERFLOW_LABEL),
      "E: the routing label never appears inside the project's own stream",
    );
    assert(
      !raw.includes(VERIFY_TIMEOUT_LABEL),
      "E: the timeout label never appears inside the project's own stream either",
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
