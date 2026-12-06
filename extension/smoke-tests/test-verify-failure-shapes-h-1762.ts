#!/usr/bin/env bun
/**
 * #1770 / #1762 round 3 — what the CI tier stores when its verify command fails.
 *
 * Split out of `test-verify-failure-shapes-b-1762.ts` (AGENTS.md §12 file-size
 * limit), which reads the failure-line table through the stream readers. The two
 * sections here ask a different question — not which line a stream contains, but
 * whether the tier keeps any of the stream at all: #1770 opened a run whose whole
 * evidence was `Command failed: <cmd>`, and round 3 opened the head-clip that
 * stored 4 KB of build noise and cut the failing line off the bottom. Both are
 * properties of `runVerifyFull`'s window, so they have their own file.
 */

import { CHECKS_BLOCK, CHECK_DETAIL, makeAssert } from "./lib/verify-failure-shapes-fixtures.ts";
import {
  VERIFY_FULL_OUTPUT_MAX,
  runVerifyFull,
} from "../src/work-driver-verify-full.ts";

const { assert, failed } = makeAssert();

// ── 7. #1770 — the ci tier keeps stdout ──────────────────────────────────────
{
  const failing = Object.assign(new Error("Command failed: bash scripts/verify.sh --full"), {
    stdout: `${CHECKS_BLOCK}\n${CHECK_DETAIL}`,
    stderr: "",
  });
  const exec = async (): Promise<{ stdout: string; stderr?: string }> => {
    throw failing;
  };
  const run = await runVerifyFull("bash scripts/verify.sh --full", "/w", 5000, exec);
  assert(run.outcome === "failure", "1770: a rejected run is a failure");
  assert(
    run.output.includes(CHECKS_BLOCK),
    `1770: the evidence carries the failing line, not just the command (got ${JSON.stringify(run.output.slice(0, 120))})`,
  );
  assert(
    run.output !== "Command failed: bash scripts/verify.sh --full",
    "1770: Command failed alone is no longer a valid evidence tail",
  );
}

// ── 7b. #1762 round 3 — the tier keeps the TAIL, and redacts BEFORE clipping ─
// `storeTierOutput` kept the HEAD of the redacted stream. Every reader of this
// field wants the failure, and a gate prints its report at the END: a 50 KB
// suite log whose assertion fails on the last line was stored as 4 KB of build
// noise with the failure cut off the bottom — the same "the evidence says
// nothing" symptom #1770 opened. Redaction still runs on the FULL text first,
// so a token that straddles the cut can never survive as an unrecognisable
// fragment.
{
  const NOISE = "build step 4712: compiling crate index (dep tree 91%)\n".repeat(900); // ~42 KB
  const SECRET = `ghp_${"A1b2C3d4".repeat(5)}`; // GitHub token shape, 44 chars
  assert(NOISE.length > 40_000, `1770 tail: the noise alone is >4 KB (got ${NOISE.length})`);
  const secretLine = `api_key = ${SECRET}`;
  // The failure sits at the very end, ~40 KB past what a head-clip kept; the
  // secret sits inside the final 4 KB, so a clip-first implementation would
  // have cut through it.
  const stream = `${NOISE}\n${secretLine}\n${CHECKS_BLOCK}\n${CHECK_DETAIL}`;
  assert(
    stream.indexOf(CHECKS_BLOCK) > VERIFY_FULL_OUTPUT_MAX,
    `1770 tail: the failure line sits past what a head-clip kept (${stream.indexOf(CHECKS_BLOCK)} chars from the start)`,
  );
  const failing = Object.assign(new Error("Command failed: bash scripts/verify.sh --full"), {
    stdout: stream,
    stderr: "",
  });
  const exec = async (): Promise<{ stdout: string; stderr?: string }> => {
    throw failing;
  };
  const run = await runVerifyFull("bash scripts/verify.sh --full", "/w", 5000, exec);
  assert(run.output.length <= VERIFY_FULL_OUTPUT_MAX, "1770 tail: the stored output is bounded");
  assert(
    run.output.includes(CHECKS_BLOCK),
    `1770 tail: the failure at the END of a 50 KB stream survives (got ${JSON.stringify(run.output.slice(-120))})`,
  );
  assert(
    run.output.includes(CHECK_DETAIL),
    "1770 tail: the line beneath the tally survives too",
  );
  assert(
    !run.output.includes(SECRET) && !run.output.includes("ghp_"),
    `1770 tail: a secret near the cut is redacted, not clipped into a fragment (got ${JSON.stringify(run.output.slice(-160))})`,
  );
  assert(
    run.output.includes("[REDACTED]"),
    "1770 tail: the redaction happened, on the full text, before the tail was taken",
  );
  assert(
    run.output.split("\n")[0] !== NOISE.split("\n")[0],
    `1770 tail: the head of the stream is no longer what is stored (got ${JSON.stringify(run.output.slice(0, 60))})`,
  );
  // A code-point TAIL is only a tail if the cut is measured from the end of the
  // text, not from the end of the first `\n`-delimited chunk: a gate that
  // reports on one very long line after a short preamble is the common shape,
  // and a head-clip (or a slice of `split("\n")[0]`) loses the failure there.
  const oneLine = `preamble\n${"z".repeat(20_000)}${CHECKS_BLOCK}`;
  const longFailing = Object.assign(new Error("Command failed: bash scripts/verify.sh --full"), {
    stdout: oneLine,
    stderr: "",
  });
  const longRun = await runVerifyFull("bash scripts/verify.sh --full", "/w", 5000, async () => {
    throw longFailing;
  });
  assert(
    longRun.output.includes(CHECKS_BLOCK),
    `1770 tail: a failure at the end of one long line survives the tail (got ${JSON.stringify(longRun.output.slice(-80))})`,
  );
}

console.log(failed() ? "\nFAILED" : "\nAll #1770 ci-tier output checks passed.");
process.exit(failed() ? 1 : 0);
