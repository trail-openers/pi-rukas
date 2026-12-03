#!/usr/bin/env bun
/**
 * #1762 round 5 (section 2) — the veto sites and the secret guard, asserted on their own.
 *
 * Split out of `test-verify-failure-shapes-g-1762.ts` (AGENTS.md §12 file-size
 * limit). That file asks what the corrective round now SEES; the cases here are the
 * three predicates the round reads — the extractor, the record's line list, and the
 * credential guard — each asserted to be UNCHANGED where the fix was not supposed to
 * reach. They are the controls on the fix, which is a reason to keep them next to it
 * and a second reason to keep them under the cap.
 */

import {
  NO_EVENTS,
  perWtGate,
} from "./lib/verify-failure-shapes-gates.ts";
import { decideCorrectiveRound } from "../src/work-driver-corrective-decide.ts";
import { extractSpecificAssertion } from "../src/work-driver-verify-assertion.ts";
import {
  VERIFY_GATE_MAX_BUFFER,
  formatExecError,
} from "../src/work-driver-verify-develop-helpers.ts";
import {
  CMD,
  EXAMPLE_STREAM,
  PAYLOAD_MARKER,
  TALLY_LINE,
  TALLY_NAMES,
  WT,
  makeAssert,
} from "./lib/verify-failure-shapes-fixtures.ts";
import { consolidatedAssertionLines } from "../src/work-driver-verify-record.ts";
import { assertionLines } from "../src/work-driver-verify-record.ts";

const { assert, failed } = makeAssert();
// ── 3. the per-worktree route: the offline reproduction ──────────────────────
{
  const ex = Object.assign(new Error("Command failed: sh check.sh"), {
    stdout: EXAMPLE_STREAM,
    stderr: "",
  });
  const wrapper = formatExecError(
    ex,
    "timed out",
    `verify command \`${CMD}\` failed in ${WT}`,
    VERIFY_GATE_MAX_BUFFER,
  );
  assert(
    wrapper.startsWith(`verify command \`${CMD}\` failed in ${WT}: `),
    `wrapper: the harness sentence is what formatExecError produced (${JSON.stringify(wrapper.slice(0, 60))}…)`,
  );
  const lines = assertionLines(wrapper);
  assert(
    lines.length === 1 && lines[0] === PAYLOAD_MARKER,
    `per-worktree: assertionLines of the wrapper returns exactly the payload line (got ${JSON.stringify(lines)})`,
  );
  const d = decideCorrectiveRound(perWtGate(WT, wrapper), {
    eventLog: NO_EVENTS,
    worktrees: { default: WT },
  });
  assert(
    d.round === true && d.source === "per-workstream",
    `per-worktree: the corrective round is earned (got ${JSON.stringify(d)})`,
  );
  if (d.round) {
    assert(
      d.targets.length === 1 &&
        d.targets[0]?.id === "default" &&
        d.targets[0].lines.join("|") === PAYLOAD_MARKER,
      `per-worktree: the N=1 developer is given the payload line for its own worktree (got ${JSON.stringify(d.targets)})`,
    );
  }
  // The per-worktree path NEVER produces a joined tally line. `formatExecError`
  // does not guarantee a one-line record — when the tail fits its window it keeps
  // its newlines and indentation (see 3b, which is the real reproduction) — so what
  // is pinned here is the ROUTING: the per-worktree reader is `assertionLines`,
  // which has no harvest, and neither the joined tally nor the bare names appear.
  assert(
    !lines.some((l) => l.includes(": ") && l.endsWith(TALLY_NAMES[1])),
    `per-worktree: no joined tally line is ever produced here (got ${JSON.stringify(lines)})`,
  );
  assert(
    !assertionLines(wrapper).some((l) => l === `${TALLY_NAMES[0]}, ${TALLY_NAMES[1]}`),
    "per-worktree: the names are never emitted alone either",
  );
}

// ── 3b. the per-worktree route, TALLY-LAST: the wrapper keeps its indentation ─
{
  // The adversarial reproduction. `formatExecError` keeps the tail's newlines and
  // indentation whenever the tail fits its window, so a per-worktree stream whose
  // tally block sits at the END of the gate output (and carries no payload marker
  // after it) survives inside the wrapper with its indentation INTACT — the exact
  // shape the tally harvest reads. A harvest inside `assertionLines` therefore read
  // the block here too, and the developer was handed a SECOND line opening with the
  // harness's own sentence, for a `CORRECTIVE_MAX_LINES` slot.
  const tallyLast = [
    "ok 1 - a passing check",
    TALLY_LINE,
    `    ${TALLY_NAMES[0]}`,
    `    ${TALLY_NAMES[1]}`,
  ].join("\n");
  const ex = Object.assign(new Error("Command failed: sh check.sh"), {
    stdout: tallyLast,
    stderr: "",
  });
  const wrapper = formatExecError(
    ex,
    "timed out",
    `verify command \`${CMD}\` failed in ${WT}`,
    VERIFY_GATE_MAX_BUFFER,
  );
  assert(
    wrapper.includes("verify command") && wrapper.includes(TALLY_LINE),
    `tally-last: the wrapper keeps its own sentence AND the indented tally (${JSON.stringify(wrapper.slice(0, 70))}…)`,
  );
  // The premise the fix rests on: this wrapper really is multi-line, which is why
  // the unconditional harvest could see a tally block inside a per-worktree record.
  assert(
    wrapper.includes("\n    "),
    "tally-last: the tail's indentation survives into the per-worktree record",
  );
  const lines = assertionLines(wrapper);
  assert(
    !lines.some((l) => l.includes("verify command")),
    `tally-last per-worktree: no evidence line contains the harness wrapper sentence (got ${JSON.stringify(lines)})`,
  );
  assert(
    !lines.some((l) => l.includes(`: ${TALLY_NAMES.join(", ")}`)),
    `tally-last per-worktree: no joined tally line is produced here (got ${JSON.stringify(lines)})`,
  );
  const d = decideCorrectiveRound(perWtGate(WT, wrapper), {
    eventLog: NO_EVENTS,
    worktrees: { default: WT },
  });
  assert(
    d.round === true && d.source === "per-workstream",
    `tally-last: the round is still earned (got ${JSON.stringify(d)})`,
  );
  if (d.round) {
    const given = d.targets[0]?.lines ?? [];
    assert(
      !given.some((l) => l.includes("verify command")),
      `tally-last: the developer is never given the harness sentence (got ${JSON.stringify(given)})`,
    );
    assert(
      !given.some((l) => l.includes(`: ${TALLY_NAMES.join(", ")}`)),
      `tally-last: the developer is never given a joined tally (got ${JSON.stringify(given)})`,
    );
  }
  // And the consolidated route still harvests the very same raw stream — the fix
  // moved the harvest to the caller that holds a raw stream, it did not remove it.
  const cons = consolidatedAssertionLines(tallyLast);
  assert(
    cons.includes(`${TALLY_LINE}: ${TALLY_NAMES.join(", ")}`),
    `tally-last consolidated: the joined tally is still present (got ${JSON.stringify(cons)})`,
  );
}


// ── 2. the veto sites now ask "the bare marker shape", not "any FAILED:" ─────
{
  assert(
    extractSpecificAssertion(PAYLOAD_MARKER, PAYLOAD_MARKER) === PAYLOAD_MARKER,
    `extractor: a payload-bearing marker line IS the specific assertion (got ${JSON.stringify(extractSpecificAssertion(PAYLOAD_MARKER, PAYLOAD_MARKER))})`,
  );
  assert(
    extractSpecificAssertion("FAILED: smoke-tests/test-x.ts", "FAILED: smoke-tests/test-x.ts") !== PAYLOAD_MARKER,
    "extractor: a bare marker still reports absence (the #798 defect stays closed)",
  );
  assert(
    assertionLines("FAILED: smoke-tests/test-x.ts").length === 0,
    "veto: a bare marker offers no line to the developer",
  );
  assert(
    assertionLines(PAYLOAD_MARKER).join("|") === PAYLOAD_MARKER,
    `veto: the payload marker is offered (got ${JSON.stringify(assertionLines(PAYLOAD_MARKER))})`,
  );
  // The count-summary exemption and the secret guard are unchanged.
  // The summary exemption is UNCHANGED and stays absence: `extractSpecificAssertion`
  // never returns the count summary (its own gate refuses a line the table does not
  // say NAMES a check), and the count-summary exception exists so the reader does
  // not silently drop the line that carries the count.
  const SUMMARY = "FAILED: 2 test(s) — a.ts, b.ts";
  const { NO_SPECIFIC_ASSERTION } = await import("../src/work-driver-verify-assertion.ts");
  assert(
    extractSpecificAssertion(SUMMARY, SUMMARY) === NO_SPECIFIC_ASSERTION,
    `summary exemption unchanged: a count summary alone still reports absence (got ${JSON.stringify(extractSpecificAssertion(SUMMARY, SUMMARY))})`,
  );
  assert(
    extractSpecificAssertion(`${SUMMARY}\n\u2717 a.ts: expected 1, got 2`, `${SUMMARY}\n\u2717 a.ts: expected 1, got 2`) === "\u2717 a.ts: expected 1, got 2",
    "summary exemption unchanged: the summary never displaces the real assertion beside it",
  );
  const secretish = "FAILED: a_test.sh: expected api_key = zX9cVbNm0pQwErTy, got nothing";
  assert(
    !assertionLines(secretish).some((l) => l.includes("zX9cVbNm0pQwErTy")),
    "LOOKS_LIKE_SECRET unchanged: a credential inside a payload detail is not offered",
  );
}


console.log(failed() ? "\nFAILED" : "\nAll #1762 per-worktree and veto-site checks passed.");
process.exit(failed() ? 1 : 0);
