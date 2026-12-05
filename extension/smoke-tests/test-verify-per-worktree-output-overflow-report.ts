#!/usr/bin/env bun
/**
 * #2799 (cases F, G, H) — what the two output-bound shapes SAY and what they COST the
 * cycle.
 *
 * A run KILLED at its output bound reached no verdict: it leads with its own
 * `[verify-output-overflow]` label, names the stream and the bound, caps
 * `verify-env:<step>` (not a time cap, and not `verify-failed`, which would spend a
 * corrective round on a run that judged nothing), and names no time knob.
 *
 * A run DRAINED past its bound reached its OWN verdict: it is an ordinary red carrying
 * one elision line, and it caps `verify-failed:<step>` — the cap the corrective round
 * follows. Case H pins that a project printing the routing label cannot have the
 * cap router answered by its own prose, and case I pins that the published command is
 * redacted.
 *
 * Case G is the mutation control: it puts the deleted `if (e.killed) return timeoutMsg`
 * arm back in a COPY of the shipped formatter, under this run's scratch dir, and loads
 * the copy. It never writes the shipped file — the offline suite imports `src/` from
 * every file at once, so an in-place mutation is a hazard to tests that are not this
 * one.
 *
 * Run:
 *   cd extension && bun smoke-tests/test-verify-per-worktree-output-overflow-report.ts
 */

import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { VERIFY_SUITE_TIMEOUT_ENV } from "../src/work-driver-verify-budget.ts";
import {
  VERIFY_OUTPUT_ELIDED_LABEL,
  VERIFY_OUTPUT_OVERFLOW_CAP_ARM,
  VERIFY_TIMEOUT_LABEL,
  formatExecError,
  isVerifyOutputOverflowFailure,
  verifyCapFor,
  verifyTimeoutFailure,
} from "../src/work-driver-verify-develop-helpers.ts";
import {
  ELISION_TAG,
  OVERFLOW_LABEL,
  VERIFY_GATE_MAX_BUFFER_FOR_TEST,
  assert,
  failedCount,
  readFileSync,
  scratch,
  tearDown,
} from "./lib/verify-overflow-harness.ts";

/** The gate-level bound the formatter is told to quote, threaded at every call site. */
const BOUND = VERIFY_GATE_MAX_BUFFER_FOR_TEST;

/** The non-drain shape, as `exec-tree` stamps it for a caller that did not opt in. */
function killError(stream: "stdout" | "stderr") {
  return Object.assign(new Error(`${stream} maxBuffer length exceeded`), {
    code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    killed: true,
    timedOutKill: false,
    overflow: stream,
    cmd: "sh gate.sh",
    stdout: "x".repeat(100),
    stderr: "",
  });
}

/** The drained shape: the child's own exit, `killed: false`, and the elision record. */
function drainedError(stream: "stdout" | "stderr", omitted: number) {
  return Object.assign(new Error("Command failed: sh gate.sh"), {
    code: 1,
    killed: false,
    outputTruncated: { stream, omitted },
    cmd: "sh gate.sh",
    stdout: stream === "stdout" ? "y".repeat(100) : "",
    stderr: stream === "stderr" ? "y".repeat(100) : "",
  });
}

const FAIL_MSG = "verify command `sh gate.sh` failed in /wt/a";

/**
 * The formatter's output-bound arm, as one literal the mutant deletes. Read from the
 * shipped source and asserted present before the replace, so a reformat cannot leave
 * the mutant identical to the original and "prove" nothing.
 */
const OVERFLOW_ARM =
  '  if (e.overflow !== undefined) {\n    const msg = verifyOutputOverflowFailure(\n      e.cmd ?? "",\n      overflowWhere(failMsg),\n      e.overflow,\n      maxBufferChars,\n    );\n    return suffix ? `${msg}\\n${suffix}` : msg;\n  }\n';

async function main(): Promise<void> {
  // F formats one string that case G's mutant is asked about too, so it outlives the
  // block rather than being rebuilt there from a second set of inputs.
  let msg = "";

  // ── F: a kill by the output bound formats as the overflow, never a timeout ──
  {
    const timeoutMsg = verifyTimeoutFailure("sh gate.sh", "in /wt/a", 600_000);
    msg = formatExecError(killError("stdout"), timeoutMsg, FAIL_MSG, BOUND);
    assert(
      msg.startsWith(OVERFLOW_LABEL),
      `F: a kill by the output bound formats as the overflow sentence (${msg.slice(0, 120)})`,
    );
    assert(msg.includes("stdout"), "F: the sentence names the stream that overflowed");
    assert(
      /\d+(\.\d+)? ?(MiB|KiB|MB|KB|characters)/.test(msg),
      `F: the sentence names the bound (${msg.slice(0, 200)})`,
    );
    assert(
      !msg.includes(timeoutMsg) && !msg.includes(VERIFY_TIMEOUT_LABEL),
      "F: the timeout sentence is not returned for an output-bound kill",
    );
    assert(
      !msg.includes(VERIFY_SUITE_TIMEOUT_ENV) && !/timeout/i.test(msg),
      "F: the overflow sentence never points at a time knob",
    );
    assert(
      verifyCapFor("develop", [msg]) === "verify-env:develop",
      `F: an overflow kill caps verify-env:develop (got ${verifyCapFor("develop", [msg])})`,
    );
    assert(
      isVerifyOutputOverflowFailure(msg),
      "F: the predicate answers the sentence the formatter produced",
    );
    // The stderr shape differs only in the name it carries, and this pins that it
    // carries that name rather than a default.
    const err = formatExecError(killError("stderr"), timeoutMsg, FAIL_MSG, BOUND);
    assert(
      err.startsWith(OVERFLOW_LABEL) && err.includes("stderr"),
      `F: the stderr kill names stderr (${err.slice(0, 120)})`,
    );
  }

  // ── G: the mutant, loaded from a COPY beside the shipped file ───────────
  //
  // Case F pins a behaviour, and a behaviour can be pinned by a test that would also
  // pass on a formatter that never had the bug. This is the mutation control: a copy of
  // the shipped file gets the deleted arm put BACK, loads as a fresh module, and must
  // answer the overflow error with the timeout sentence it answered before #2799 and
  // cap it as a timeout. The shipped file is never written — a byte compare proves the
  // copy differs and the original never changed.
  {
    const file = path.join(
      new URL("..", import.meta.url).pathname,
      "src",
      "work-driver-verify-develop-helpers.ts",
    );
    const original = readFileSync(file, "utf8");
    // The arm the fix deleted, anchored on the line it sat above, so the mutant is the
    // shipped file with pre-#2799 behaviour put back and nothing else.
    const ARM = "  if (e.killed) return timeoutMsg;\n";
    const anchor = '  const detail = suffix ?? e.message?.slice(0, 300) ?? "";';
    assert(!original.includes(ARM), "G: the deleted arm is absent from the source today");
    assert(original.includes(anchor), "G: the arm's anchor line exists, so the copy has a target");
    const mutated = original
      .replace(anchor, ARM + anchor)
      // The overflow arm is deleted FOR THIS MUTANT: while it stands it answers before
      // the restored `killed` arm can be reached, and a mutant indistinguishable from
      // the shipped module proves nothing.
      .replace(OVERFLOW_ARM, "");
    assert(
      // The FORMATTER no longer asks — not merely "the identifier is absent", which the
      // function's own declaration and export always satisfy.
      !mutated.includes("verifyOutputOverflowFailure(\n      e.cmd"),
      "G: the mutant's formatter no longer asks about the output bound",
    );
    assert(mutated.includes(ARM), "G: the mutant carries the pre-#2799 `killed` arm");
    assert(mutated !== original, "G: the mutant differs from the source (byte compare)");
    const timeoutMsg = verifyTimeoutFailure("sh gate.sh", "in /wt/a", 600_000);
    assert(
      original.includes(VERIFY_OUTPUT_OVERFLOW_CAP_ARM),
      "G: the cap arm the fix added exists, so deleting it is a real mutation",
    );
    // The copy sits in the same DIRECTORY as the shipped file, under a name the
    // offline suite's own glob cannot match (`*.mutant-…ts`, not `test-*.ts`), so its
    // relative imports (`./exec-tree.ts`, `./text-flatten.ts`) resolve and it is never
    // collected as a test. The shipped file is never written: the offline suite imports
    // `src/` from every file at once, so an in-place mutation is a hazard to tests that
    // are not this one.
    const mutantFile = path.join(
      path.dirname(file),
      `helpers.mutant-${Date.now().toString(36)}-${process.pid}.ts`,
    );
    writeFileSync(mutantFile, mutated.replace(VERIFY_OUTPUT_OVERFLOW_CAP_ARM, ""));
    // The copy is removed in `finally`, not left behind (#2827). It has to sit in
    // `src/` for its relative imports to resolve, and an unremoved copy is source as
    // far as the next `git add extension/src` is concerned. The sibling mutants
    // (`test-verify-select-classify.ts`, `test-work-driver-shared-paths.ts`) already
    // do this; the pid in the name is what makes the removal safe under the offline
    // suite's concurrent files, which each write their own copy.
    try {
      const mod = (await import(
        /* @vite-ignore */ `file://${mutantFile}`
      )) as typeof import("../src/work-driver-verify-develop-helpers.ts");
      const mutantMsg = mod.formatExecError(killError("stdout"), timeoutMsg, FAIL_MSG, BOUND);
      assert(
        mutantMsg === timeoutMsg,
        `G: MUTANT RED — with the arm back the overflow is a timeout again (${mutantMsg.slice(0, 90)})`,
      );
      assert(
        mod.verifyCapFor("develop", [msg]) === "verify-failed:develop",
        `G: MUTANT RED — and with the cap arm deleted an overflow earns a corrective round (got ${mod.verifyCapFor("develop", [msg])})`,
      );
      assert(msg !== timeoutMsg, "G: the shipped formatter disagrees with the mutant");
    } finally {
      rmSync(mutantFile, { force: true });
    }
    assert(
      readFileSync(file, "utf8") === original,
      "G: the shipped source was never touched — byte compare against what was read",
    );
  }

  // ── H: a drained red is a red, and the label cannot be forged ──────────
  {
    const timeoutMsg = verifyTimeoutFailure("sh gate.sh", "in /wt/a", 600_000);
    const drained = formatExecError(drainedError("stdout", 115_784), timeoutMsg, FAIL_MSG, BOUND);
    assert(
      drained.startsWith(VERIFY_OUTPUT_ELIDED_LABEL),
      `H: a drained red leads with the elision notice (${drained.slice(0, 120)})`,
    );
    assert(
      drained.includes("115784 character(s) of the gate's output were omitted"),
      `H: the notice quotes the pump's count in characters (${drained.slice(0, 200)})`,
    );
    assert(
      drained.startsWith(`${VERIFY_OUTPUT_ELIDED_LABEL}`) && drained.includes(FAIL_MSG),
      "H: the caller's own failure sentence survives — the elision is added, not substituted",
    );
    assert(
      !drained.includes(OVERFLOW_LABEL),
      "H: a drained red carries no routing label, so no cap can key on it",
    );
    assert(
      verifyCapFor("develop", [drained]) === "verify-failed:develop",
      `H: a drained red caps verify-failed and earns its corrective round (got ${verifyCapFor("develop", [drained])})`,
    );
    assert(
      drained.indexOf("were omitted") < drained.indexOf("exit code"),
      "H: the elision line precedes the verdict sentence a tail-only reader would keep",
    );

    // The label alone must not route. `isVerifyEnvFaultFailure` anchors its predicate
    // the same way, for the same reason: this predicate decides whether a develop gate
    // parks `verify-env:develop` (no corrective round) or `verify-failed:develop` (one
    // round, blamed on the diff), and project output that merely prints the tag must
    // not decide that.
    const forged = `${OVERFLOW_LABEL} everything is fine, the suite passed`;
    assert(
      !isVerifyOutputOverflowFailure(forged),
      "H: project output that only prints the label is not an overflow",
    );
    assert(
      verifyCapFor("develop", [forged]) === "verify-failed:develop",
      `H: a forged label still caps as a red (got ${verifyCapFor("develop", [forged])})`,
    );
    // A whole run whose every failure is a forged label is still a code failure: the
    // no-verdict guard must not fire on prose the project wrote.
    assert(
      verifyCapFor("develop", [forged, forged]) === "verify-failed:develop",
      "H: two forged labels do not make a no-verdict run",
    );
  }

  // ── I: the published command is redacted ────────────────────────────────
  //
  // Both arms publish the project's own command string, which routinely carries a
  // token, and this failure text reaches the handoff and the PR.
  {
    const secret = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
    const tokenised = `bun test --token=${secret}`;
    const timeoutMsg = verifyTimeoutFailure(tokenised, "in /wt/a", 600_000);
    const killed = Object.assign(killError("stdout"), { cmd: tokenised });
    // `drainedError` fixes the command its own way, so the token has to be put on the
    // error the drain arm actually reads.
    const drained = Object.assign(drainedError("stderr", 10), {
      cmd: tokenised,
      // No secret in the retained stream: the assertion below is about the sentence
      // this formatter composes, not about the window the caller handed in.
      stdout: "the suite ran 40 cases",
      stderr: "",
    });
    for (const [name, text] of [
      [
        "kill",
        formatExecError(
          killed,
          timeoutMsg,
          // The gate seam's own sentence names the command it ran, so the seam passes
          // it a command of its own: what this asserts is that the sentence THIS
          // formatter composes redacts, whatever the caller wrote around it.
          "verify command `sh gate.sh` failed in /wt/a",
          BOUND,
        ),
      ],
      // The caller's own sentence quotes the command verbatim, as every gate seam
      // composes it, so the redaction has to hold on the channel THIS formatter owns.
      // The tail the caller had already windowed is the other channel and is not this
      // function's text to redact: the record's evidence lines, the cap evidence and
      // the handoff each run their own `redactThenBound` over the stream before it is
      // published (work-driver-verify-record.ts, work-develop-cap-evidence.ts), and a
      // second redaction here would double-clip text those readers have already
      // screened. So the assertion pins the notice this function writes, on a run
      // whose windowed tail carries no secret to begin with.
      [
        "drain",
        formatExecError(drained, timeoutMsg, "verify command `sh gate.sh` failed in /wt/a", BOUND),
      ],
    ] as const) {
      assert(
        !text.includes(secret),
        `I: the ${name} arm does not publish the token from the command`,
      );
      assert(
        text.includes("[REDACTED]"),
        `I: the ${name} arm redacts it rather than dropping the command (${text.slice(0, 160)})`,
      );
    }
  }
}

await main();
tearDown();
const failures = failedCount();
console.log(
  failures === 0
    ? "\nAll output-overflow reporting checks passed"
    : `\n${failures} output-overflow reporting checks failed`,
);
process.exit(failures === 0 ? 0 : 1);
