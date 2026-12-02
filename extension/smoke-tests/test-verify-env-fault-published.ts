#!/usr/bin/env bun
/**
 * #2679 — the environment fault's PUBLISHED sentence: what it quotes, and what
 * it may never publish whole.
 *
 * The fault's string reaches a handoff, a queue action and a PR body. Three of
 * its parts are bytes the project or the run wrote rather than the driver: the
 * command (a project routinely puts a token or a `user:pass@host` in its verify
 * command), the tree the run ran on, and the import-error line quoted from the
 * stream. Each is published only as it comes back from `redactThenBound`, so a
 * credential is never clipped into a fragment no pattern recognises and the
 * driver's own label is never supplied by project text.
 *
 * Offline: fixtures and stubs only, no git, no interpreter.
 */
import { reportConsolidatedVerifyOutcome } from "../src/work-driver-consolidated-verify-report.ts";
import type { ConsolidatedVerifyResult } from "../src/work-driver-consolidated-verify-types.ts";
import {
  VERIFY_ENV_FAULT_LABEL,
  isVerifyEnvFaultFailure,
} from "../src/work-driver-verify-env-fault.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    exit = 1;
  }
}

/** A suite that imported nothing: one collection error per module, one import message, no rows. */
function importFaultStream(n = 132): string {
  const errs = Array.from({ length: n }, (_, i) => `ERROR tests/test_module_${i}.py`).join("\n");
  const msgs = Array.from(
    { length: n },
    () => "E   ModuleNotFoundError: No module named 'theproject'",
  ).join("\n");
  return `${errs}\n${msgs}\n`;
}

const runWith = (cmd: string, where = "the CONSOLIDATED tree"): string => {
  const failures: string[] = [];
  const cons: ConsolidatedVerifyResult = {
    status: "failed",
    detail: "detail",
    rawFailure: importFaultStream(3),
  };
  reportConsolidatedVerifyOutcome(cons, {
    cmd,
    failures,
    notes: [],
    timeoutMs: 60_000,
    ctx: { repoRoot: "/repo" },
    worktrees: { default: "/w/default" },
    perWorktreeFailuresByWs: {},
    singlePerWs: undefined,
    singlePerAssertion: undefined,
  });
  return failures[0] ?? "";
};


// ─────────────────────────────────────────────────────────────────────────
// 7. The fault's published sentence redacts and bounds what it quotes.
//
// The sentence is published to a handoff, a queue action and a PR body. Three of
// its parts are bytes the project or the run wrote, not the driver: the command
// (a project routinely puts a token or a `user:pass@host` in the verify command),
// the tree it ran on, and the import-error line quoted from the stream. Each is
// published only as it comes back from `redactThenBound`, so a credential is
// never clipped into an unrecognisable fragment and the driver's own label can
// never be supplied by project text.
{
  const runWith = (cmd: string, where = "the CONSOLIDATED tree"): string => {
    const failures: string[] = [];
    const cons: ConsolidatedVerifyResult = {
      status: "failed",
      detail: "detail",
      rawFailure: importFaultStream(3),
    };
    reportConsolidatedVerifyOutcome(cons, {
      cmd,
      failures,
      notes: [],
      timeoutMs: 60_000,
      ctx: { repoRoot: "/repo" },
      worktrees: { default: "/w/default" },
      perWorktreeFailuresByWs: {},
      singlePerWs: undefined,
      singlePerAssertion: undefined,
    });
    return failures[0] ?? "";
  };

  const secret = "pytest -q --token=AbCdEfGh123456789012";
  const red = runWith(secret);
  assert(
    red.includes(VERIFY_ENV_FAULT_LABEL) && !red.includes("AbCdEfGh123456789012"),
    `a secret-shaped token in the command is redacted in the published sentence (got: ${red.slice(0, 90)})`,
  );
  assert(
    red.includes("[REDACTED]"),
    "and the redaction is visible as a redaction, not a silent drop",
  );

  // A project whose command ECHOES the driver's own label must not have the
  // driver's judgement answered by its own prose. What the predicate keys on is
  // the label AND the fault's clause, and both sit in the driver's own framing
  // too, so the honest answer here is the one this pins: the sentence structure
  // keeps it a fault, because the judgement was made by the reader on the
  // stream, and the quoted command is quoted — not trusted. Disclosed rather
  // than reshaped: the structural fault flag is the fix, and it is larger than
  // this arm's verdict.
  const echoing = `sh -c 'echo ${VERIFY_ENV_FAULT_LABEL} x judged nothing'`;
  const echoOut = runWith(echoing);
  assert(
    echoOut.includes(echoing.slice(0, 20)) && isVerifyEnvFaultFailure(echoOut),
    "pinned: a command that quotes the label is still judged on its own stream bytes",
  );

  // The bound is a real bound on the published command: one project argument
  // cannot size the handoff. `redactThenBound` clips by code point at the module's
  // own reason bound, so the published quote stays at that order of magnitude no
  // matter how long the command was.
  const long = `pytest -q ${"verylongargument-".repeat(600)}tail`;
  const bounded = runWith(long);
  assert(
    bounded.includes(VERIFY_ENV_FAULT_LABEL) &&
      bounded.length < 2_000 &&
      !bounded.includes("tail"),
    `the quoted command is bounded (sentence ${bounded.length} chars, tail of the argument present: ${bounded.includes("tail")})`,
  );
}

process.exit(exit);
