#!/usr/bin/env bun
/**
 * #1762 — the failure-line table read through the STREAM readers.
 *
 * The second half of the suite split from `test-verify-failure-shapes-1762.ts`
 * (AGENTS.md §12 file-size limit). Where the first half asks the table one line
 * at a time, every case here feeds a whole stream to a reader — the attributed
 * tail extractor, `formatExecError` and the corrective-round decider — and
 * asserts what the driver would hand a developer. (The ci tier's own output
 * window — #1770 and round 3 — is the sibling file
 * `test-verify-failure-shapes-h-1762.ts`.)
 *
 * The project-runner fixtures are the shape from work-413 / work-518.
 */

import { causeVerdictOf } from "../src/work-driver-cause-class.ts";
import {
  NO_SPECIFIC_ASSERTION,
  extractSpecificAssertion,
} from "../src/work-driver-consolidation-classify.ts";
import { decideCorrectiveRound } from "../src/work-driver-corrective-decide.ts";
import type { CorrectiveGateView } from "../src/work-driver-corrective-decide.ts";
import { extractAttributedTail } from "../src/work-driver-exec-error.ts";
import {
  VERIFY_GATE_MAX_BUFFER,
  formatExecError,
} from "../src/work-driver-verify-develop-helpers.ts";
import {
  FAILURE_LINE_SCAN_MAX,
  classifyFailureLine,
  failureLines,
  harnessInnerLine,
  isHarnessEchoLine,
  isSuccessLine,
} from "../src/work-driver-verify-failures.ts";
import { separatorScanWindow } from "../src/work-driver-verify-inner-line.ts";
import { isNonAssertionLine } from "../src/work-driver-consolidation-classify.ts";
import { splitLines, splitLinesWithOffsets } from "../src/work-driver-verify-support.ts";
import { assertionLines } from "../src/work-driver-verify-record.ts";
import type { WorkState } from "../src/workflow-state.ts";
import {
  CHECKS_BLOCK,
  CHECK_DETAIL,
  CMD,
  PASSING,
  RUST_PANIC_MESSAGE,
  TIMING,
  WT,
  makeAssert,
  rustPanicHeader,
} from "./lib/verify-failure-shapes-fixtures.ts";

const { assert, failed } = makeAssert();
// ── 8. a project-runner-shaped per-worktree failure earns the corrective round ───────
{
  const VERIFY_CMD = "bash scripts/verify.sh";
  const text = `verify command \`${VERIFY_CMD}\` failed in ${WT}: ${CHECKS_BLOCK}\n${CHECK_DETAIL}`;
  const gate: CorrectiveGateView = {
    ok: false,
    failures: [text],
    verifyRun: {
      status: "ran",
      command: VERIFY_CMD,
      failures: [text],
      perWorktree: [{ cwd: WT, text }],
    },
  };
  const d = decideCorrectiveRound(gate, {
    eventLog: [],
    worktrees: { a: WT },
  });
  assert(
    d.round === true,
    `corrective: a project-runner-shaped per-worktree failure earns the round (${JSON.stringify(d)})`,
  );
  if (d.round) {
    assert(
      (d.targets[0]?.lines ?? []).some((l) => l.includes(CHECKS_BLOCK)),
      `corrective: the developer is given the failed-checks block (got ${JSON.stringify(d.targets[0]?.lines)})`,
    );
  }
}

// ── 9. what the reader RETURNS is the gate's line, not harness text ─────────
// `harnessInnerLine` returns the first cut whose stream classifies, so two
// kinds of the harness's own writing can ride along into the field labelled
// "the specific assertion": the separator padding a command or cwd containing
// `: ` leaves in front of the gate's output, and the deps hint's diagnosis when
// the cut lands on the colon inside the hint. Classification is unchanged by
// either — these assert only what a developer is shown.
{
  // (a) Separator padding. `host:8080` and `host:9090` put `: ` in the command
  // and the run's cwd, so the first candidate the builder's scan accepts is
  // one of those and the returned stream opened with `: : : …`.
  const PADDED =
    `verify command \`${CMD} run host:8080 and host:9090\` failed in ${WT}` +
    `${": ".repeat(12)}a.ts: 3 failed`;
  assert(
    harnessInnerLine(PADDED) === "a.ts: 3 failed",
    `padding: harnessInnerLine strips the leading separators (got ${JSON.stringify(harnessInnerLine(PADDED))})`,
  );
  assert(
    extractSpecificAssertion(PADDED, PADDED) === "a.ts: 3 failed",
    `padding: extractSpecificAssertion returns the gate line, unpadded (got ${JSON.stringify(extractSpecificAssertion(PADDED, PADDED))})`,
  );
  {
    const gate: CorrectiveGateView = {
      ok: false,
      failures: [PADDED],
      verifyRun: {
        status: "ran",
        command: `${CMD} run host:8080 and host:9090`,
        failures: [PADDED],
        perWorktree: [{ cwd: WT, text: PADDED }],
      },
    };
    const d = decideCorrectiveRound(gate, { eventLog: [], worktrees: { a: WT } });
    assert(d.round === true, `padding: the padded line still earns the round (${JSON.stringify(d)})`);
    if (d.round) {
      assert(
        (d.targets[0]?.lines ?? []).join("|") === "a.ts: 3 failed",
        `padding: the developer is given the bare gate line (got ${JSON.stringify(d.targets[0]?.lines)})`,
      );
    }
  }

  // (b) The deps hint's own prose. Both shapes that carry a `: ` of their own
  // reach the gate's tail through that colon, so the returned stream opened
  // with the harness's diagnosis: `node_modules is empty: scripts/gate.sh: …`.
  const GATE_LINE = "scripts/gate.sh: failed checks (1)";
  const HINTED: Array<[string, string]> = [
    [
      "hook-failed",
      `verify command \`${CMD}\` failed in ${WT} — the \`.pi/worktree-setup\` hook failed ` +
        `during provisioning: node_modules is empty: ${GATE_LINE}`,
    ],
    [
      "generic",
      `verify command \`${CMD}\` failed in ${WT} — this looks like missing dependencies ` +
        `in the worktree: node_modules is empty: ${GATE_LINE}`,
    ],
  ];
  for (const [shape, line] of HINTED) {
    assert(
      harnessInnerLine(line) === GATE_LINE,
      `hint prose (${shape}): the returned line is the gate's, with no hint text (got ${JSON.stringify(harnessInnerLine(line))})`,
    );
    assert(
      extractSpecificAssertion(line, line) === GATE_LINE,
      `hint prose (${shape}): the specific assertion names no hint prose (got ${JSON.stringify(extractSpecificAssertion(line, line))})`,
    );
    assert(
      assertionLines(line).join("|") === GATE_LINE,
      `hint prose (${shape}): the corrective round is given only the gate line (got ${JSON.stringify(assertionLines(line))})`,
    );
  }

  // (c) #1762 round 3 — the secret guard reaches UNWRAPPED inner lines. A
  // multi-line stream is not one line, so `extractSpecificAssertion` refuses
  // the wrapper and never sees the lines beneath it; `assertionLines` unwraps
  // them itself, and used to offer every one of them without the #807 guard. A
  // credential the gate echoed therefore reached the corrective-round prompt,
  // the handoff and the forge comment as "an assertion the developer can act
  // on". Same predicate now, on both routes.
  {
    const SECRET = `ghp_${"a".repeat(36)}`; // the shape the lens named, verbatim
    const secretLine = `api_key = ${SECRET}`;
    // A multi-line stream behind the wrapper: the guard only applies to
    // UNWRAPPED lines, because a single-line stream already goes through the
    // extractor's own `isNonAssertionLine`.
    const leaked =
      `verify command \`${CMD}\` failed in ${WT}: ${secretLine}\n${CHECKS_BLOCK}`;
    const offered = assertionLines(leaked);
    assert(
      !offered.some((l) => l.includes("ghp_") || l.includes("api_key")),
      `inner secret: no credential-shaped inner line is offered (got ${JSON.stringify(offered)})`,
    );
    assert(
      offered.includes(CHECKS_BLOCK),
      `inner secret: the guard drops only the secret line — the gate's failure is still offered (got ${JSON.stringify(offered)})`,
    );
    assert(
      extractSpecificAssertion(leaked, leaked) === CHECKS_BLOCK,
      `inner secret: the extractor agrees on the same stream (got ${JSON.stringify(extractSpecificAssertion(leaked, leaked))})`,
    );
    // An echoed command inside the wrapper is harness/CI echo, not an assertion
    // — the same guard, the same refusal the bare `$ …` line earns.
    const echoed =
      `verify command \`${CMD}\` failed in ${WT}: $ bun run check\n${CHECKS_BLOCK}`;
    assert(
      !assertionLines(echoed).some((l) => l.startsWith("$ ")),
      `inner echo: an echoed command inside the wrapper is not offered (got ${JSON.stringify(assertionLines(echoed))})`,
    );
    // And a secret ALONE behind the wrapper earns nothing: absence, not the
    // token.
    const onlySecret = `verify command \`${CMD}\` failed in ${WT}: ${secretLine}`;
    assert(
      assertionLines(onlySecret).length === 0,
      `inner secret: a wrapper whose only content is a secret offers no line (got ${JSON.stringify(assertionLines(onlySecret))})`,
    );
    // The leak this item names, and the shape that is actually reachable here.
    // `LOOKS_LIKE_SECRET` is KEYWORD-shaped (`api_key = …`), so a bare `ghp_…`
    // passes it and the arm of this fix that changes behaviour is the other half
    // of the same item: `splitLines` over `split("\n")`. A gate that broke its
    // lines with `\r` handed `assertionLines` the token and the tally as ONE
    // "line", and neither route's guard ever saw the pair as two — so the token
    // went to the developer, the handoff and the forge comment whole. Splitting
    // first is what lets the guard judge the token at all; the guard is what
    // refuses it, and both halves are pinned here.
    //
    // What the guard alone does NOT close is recorded rather than papered over:
    // a credential welded INSIDE prose that is itself an assertion
    // (`✗ auth check with ghp_… failed`) satisfies `classifyFailureLine`, so it
    // is an assertion by this module's contract and the keyword-shaped #807
    // guard does not name it. Redacting that shape is `redactSecrets`' job and
    // belongs to a separate change — see the report.
    // (c1) The `\r` stream: the case that leaked. The token line and the gate's
    // tally must come back split, guarded, and with the tally intact.
    const crSecret = `verify command \`${CMD}\` failed in ${WT}: ${SECRET}\r${CHECKS_BLOCK}`;
    const crOffered = assertionLines(crSecret);
    assert(
      !crOffered.some((l) => l.includes("ghp_") || l.includes("\r")),
      `inner secret (\\r): a carriage-return stream is split and guarded (got ${JSON.stringify(crOffered)})`,
    );
    assert(
      crOffered.length === 1 && crOffered[0] === CHECKS_BLOCK,
      `inner secret (\\r): exactly the gate line survives (got ${JSON.stringify(crOffered)})`,
    );
    const crMarker = `verify command \`${CMD}\` failed in ${WT}: FAILED: a.ts\r${CHECKS_BLOCK}`;
    assert(
      assertionLines(crMarker).join("|") === CHECKS_BLOCK,
      `inner marker (\\r): a bare FAILED: marker inside the wrapper is not offered (got ${JSON.stringify(assertionLines(crMarker))})`,
    );
  }

  // And the two removals are only removals: a wrapper with nothing assertable
  // behind it still reports absence, and still keeps its deps hint.
  const hintOnly =
    `verify command \`${CMD}\` failed in ${WT} — the \`.pi/worktree-setup\` hook failed ` +
    "during provisioning: node_modules is empty\nnothing to see here";
  assert(
    extractSpecificAssertion(hintOnly, hintOnly) === NO_SPECIFIC_ASSERTION,
    `hint prose: a hint with no gate failure still reports absence (got ${JSON.stringify(extractSpecificAssertion(hintOnly, hintOnly))})`,
  );
}

// ── 8. #2341 fix wave — a runner's bare completion token is not the panic's message ──
// libtest run with `--nocapture` prints each test's completion token on its OWN
// line (`ok`, `FAILED`, `ignored`). The line directly under a panic header is then
// the runner's tally, not the message the header's trailing colon promises, and
// none of the join guards see it: `isLibtestVerdictLine` is anchored `^test\s+…`
// and the classifier answers `undefined` for a bare token, so the token rode into
// the quoted assertion — `thread 'a::t' panicked at src/a.rs:7:5: ok` — which is
// what a [baseline-red] reader would have been sent to debug.
{
  const header = rustPanicHeader("a::tests::t", "src/a.rs:7:5");
  for (const completion of ["ok", "FAILED", "ignored", "measured", "passed", "failed", "ok."]) {
    const joined = extractSpecificAssertion(`${header}\n${completion}`, `${header}\n${completion}`);
    assert(
      joined === header,
      `nocapture: a bare \`${completion}\` under a panic header is never joined into the assertion (got ${JSON.stringify(joined)})`,
    );
  }
  // The refusal is of the completion token, not of the message line: a real
  // message still joins, which is the pair the nessie handoff needed.
  const real = extractSpecificAssertion(`${header}\n${RUST_PANIC_MESSAGE}`, `${header}\n${RUST_PANIC_MESSAGE}`);
  assert(
    real === `${header} ${RUST_PANIC_MESSAGE}`,
    `nocapture: a real message line still joins (got ${JSON.stringify(real)})`,
  );
}

// ── 10. #2341 F1 — the whole location-less, code-less `error:` dialect is target-level ─
// An `error:` line carrying neither a file location nor an identity code names
// a TARGET or a PROCESS, never a check — it may never be quoted or buy SAME.
{
  for (const line of [
    "error: failed to run custom build command for `nessie v0.1.0`",
    "error: linking with `cc` failed: exit status: 1",
    "error: build failed",
    "error: multiple candidates for `--bin` found",
  ]) {
    const got = classifyFailureLine(line);
    assert(
      got !== undefined && got.shape === "cargo-summary" && got.namesTest === false,
      `dialect: ${JSON.stringify(line.slice(0, 48))} is cargo-summary and names no check (got ${JSON.stringify(got)})`,
    );
    assert(
      extractSpecificAssertion(`noise from the run\nnoise from the run\n${line}`, `noise from the run\nnoise from the run\n${line}`) ===
        NO_SPECIFIC_ASSERTION,
      `dialect: a stream whose only error: line is ${JSON.stringify(line.slice(0, 48))} reports honest absence (got ${JSON.stringify(extractSpecificAssertion(`noise from the run\nnoise from the run\n${line}`, `noise from the run\nnoise from the run\n${line}`))})`,
    );
  }
}

console.log(failed() ? "\nFAILED" : "\nAll #1762/#1770 stream-reader checks passed.");
process.exit(failed() ? 1 : 0);
