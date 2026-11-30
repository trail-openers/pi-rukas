#!/usr/bin/env bun
/**
 * #2745 — the adversarial seat's verdict, rescued from the two format failures
 * bench cycles c45/c46b recorded as lean review errors ("no VERDICT marker"):
 *
 *   (a) the seat copied the role prompt's own `## Output Format` template, fence
 *       and all, so its correct `VERDICT:` line sat inside a ``` block;
 *   (b) the seat wrote a complete structured review and a `REASONING SUMMARY`
 *       with no `VERDICT` token at all.
 *
 * AC1: the template in `agents-base/adversarial-developer.md` is not fenced, so a
 * seat that copies it (filling in its one value) signs a readable verdict.
 * AC2: both shapes reach the re-ask exactly once, and the round record says
 * whether the re-ask ran and whether it succeeded — `verdictFromReask: true` on a
 * recovered verdict, `false` on a failed one. The switch's off arm keeps its
 * pre-feature record (pinned by `test-adversarial-verdict-reask-off-arm.ts`).
 *
 * The re-ask is the loop's injected seam; no model and no child is reached.
 */

import { readFileSync } from "node:fs";
import type { ReaskOutcome, VerdictReaskFn } from "../src/adversarial-verdict-reask-child.ts";
import { readAdversarialVerdict } from "../src/adversarial-verdict-read.ts";
import type { DispatchResult } from "../src/types.ts";
import type { AdversarialOutcome } from "../src/work-driver-adversarial-types.ts";
import {
  DIFF,
  FENCE,
  armReviewer,
  isolateLedger,
  setNextTranscript,
} from "./lib/adversarial-reask-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
isolateLedger();

const { runAdversarialLoop } = await import("../src/adversarial.ts");

// ── AC1: the role prompt's output template, copied, is a readable verdict ───
const PROMPT = readFileSync(
  new URL("../../agents-base/adversarial-developer.md", import.meta.url),
  "utf8",
);
const MENU = "[CRITICAL_ISSUES_FOUND|ISSUES_FOUND|MINOR_OBSERVATIONS|APPROVED]";
/** The `## Output Format` section: its heading up to the next bold rule block. */
const template = PROMPT.slice(
  PROMPT.indexOf("## Output Format"),
  PROMPT.indexOf("**Mandatory rules for findings:**"),
);
assert(
  template.startsWith("## Output Format") && template.includes(`VERDICT: ${MENU}`),
  "(AC1) the prompt still carries its output template and the verdict menu line",
);
assert(!template.includes(FENCE), "(AC1) the output template is not inside a ``` fence");
const copied = template.replace(MENU, "ISSUES_FOUND");
assert(
  readAdversarialVerdict(copied) === "ISSUES_FOUND",
  `(AC1) a seat that copies the template with its value filled in signs a readable verdict (read ${String(readAdversarialVerdict(copied))})`,
);

// ── AC2: both c45/c46b shapes reach the re-ask once, and the record says how it went
const BODY = [
  "CRITICAL ISSUES:",
  "",
  "ISSUES:",
  "1. Silent fallback: the bound path swallows the error - src/a.ts:12",
  '   Quote: "catch {}"',
  "   Reasoning: the caller cannot tell a timeout from success",
  "",
  "MINOR_OBSERVATIONS:",
  "",
  "TESTED SCENARIOS:",
  "- the bound path with a hung child",
  "",
  "REASONING SUMMARY:",
  "I attacked the bound path; the error is swallowed.",
];
const SHAPES = [
  {
    name: "(a) the fenced template copy",
    reply: ["Review complete.", "", FENCE, "VERDICT: ISSUES_FOUND", "", ...BODY, FENCE].join("\n"),
  },
  { name: "(b) a full review with no VERDICT token", reply: BODY.join("\n") },
];
for (const shape of SHAPES) {
  assert(
    readAdversarialVerdict(shape.reply) === undefined,
    `${shape.name}: the reader finds no verdict in the reply`,
  );
}

let calls = 0;
let answer: ReaskOutcome | "reject" = { ok: false, reason: "no-answer" };
const reask: VerdictReaskFn = async () => {
  calls++;
  if (answer === "reject") throw new Error("seam rejected");
  return answer;
};

/** `transcript`: what the reviewer's dispatch reports as its session file; the
 * default is the fixture's path, `""`/`null` (→ undefined) the no-session cases. */
async function drive(reply: string, transcript?: string | null): Promise<DispatchResult> {
  calls = 0;
  armReviewer({ reply });
  if (transcript !== undefined) setNextTranscript(transcript ?? undefined);
  return runAdversarialLoop(
    {
      diff: DIFF,
      context: "verdict rescue",
      workCwd: process.cwd(),
      branch: "fix/verdict-rescue",
      reportOnly: true,
      reportRound: 1,
      reportVerdict: "routed",
      verdictReask: reask,
    },
    new AbortController().signal,
    "job-verdict-rescue",
  );
}

for (const shape of SHAPES) {
  answer = { ok: true, text: "VERDICT: ISSUES_FOUND" };
  const won = await drive(shape.reply);
  const wonRecord = won.adversarialRounds?.[0];
  assert(
    calls === 1 &&
      wonRecord?.verdictFromReask === true &&
      wonRecord.verdictParsed === true &&
      wonRecord.status === "ISSUES_FOUND",
    `(AC2) ${shape.name}: the re-ask ran once and the round records a recovered verdict (asked ${String(calls)}, record ${JSON.stringify(wonRecord)})`,
  );

  // Each way an ask can fail, and the kind the round record must name for it.
  const failures: Array<[ReaskOutcome | "reject", string]> = [
    [{ ok: false, reason: "no-answer" }, "no-answer"],
    [{ ok: false, reason: "no-session" }, "no-session"],
    [{ ok: false, reason: "timeout" }, "timeout"],
    [{ ok: false, reason: "spawn-failed" }, "spawn-failed"],
    ["reject", "spawn-failed"],
    [{ ok: true, text: "I already gave my verdict above." }, "unreadable"],
  ];
  for (const [failed, kind] of failures) {
    answer = failed;
    const lost = await drive(shape.reply);
    const lostRecord = lost.adversarialRounds?.[0];
    assert(
      calls === 1 &&
        lost.loopOutcome === "infra-failure" &&
        lost.adversarialRounds?.length === 1 &&
        lostRecord?.verdictFromReask === false &&
        lostRecord.reaskFailure === kind &&
        lostRecord.verdictParsed === false,
      `(AC2) ${shape.name}: a failed re-ask (${JSON.stringify(failed)}) ran once, stays the infra-failure, and its round records verdictFromReask false with reaskFailure ${kind} (asked ${String(calls)}, rounds ${JSON.stringify(lost.adversarialRounds)})`,
    );
  }
  assert(
    !("reaskFailure" in (wonRecord ?? {})),
    `(AC2) ${shape.name}: a recovered round names no failure`,
  );

  // A dispatch that named no session file: no child is asked, so no attempt is
  // recorded — the record is the pre-feature one (adversarial-usage.ts RoundRecord).
  for (const transcript of ["", null]) {
    answer = { ok: true, text: "VERDICT: ISSUES_FOUND" };
    const none = await drive(shape.reply, transcript);
    assert(
      calls === 0 &&
        none.loopOutcome === "infra-failure" &&
        Array.isArray(none.adversarialRounds) &&
        none.adversarialRounds.length === 0,
      `(AC2) ${shape.name}: transcript ${JSON.stringify(transcript)} — no child asked, no attempt recorded (asked ${String(calls)}, rounds ${JSON.stringify(none.adversarialRounds)})`,
    );
  }
  setNextTranscript(undefined);
}

// The /work driver's `adversarial-round` event carries the record's re-ask fields.
{
  const { roundsRecords } = await import("../src/work-driver-adversarial-reentry.ts");
  const { outcomeEvents } = await import("../src/work-driver-adversarial-fanout-events.ts");
  answer = { ok: false, reason: "no-session" };
  const lost = await drive(SHAPES[0]?.reply ?? "");
  const events = outcomeEvents(
    [{ id: "ws", records: roundsRecords(lost) } as unknown as AdversarialOutcome],
    false,
  ).filter((e) => e.kind === "adversarial-round");
  const ev = events[0] as { verdictFromReask?: boolean; reaskFailure?: string } | undefined;
  assert(
    events.length === 1 && ev?.verdictFromReask === false && ev.reaskFailure === "no-session",
    `(AC2) the adversarial-round event carries verdictFromReask false and reaskFailure no-session (got ${JSON.stringify(events)})`,
  );
}

// The off arm attempts nothing and records nothing new.
await withEnv({ PI_ENSEMBLE_ADVERSARIAL_VERDICT_REASK: "0" }, async () => {
  const off = await drive(SHAPES[0]?.reply ?? "");
  assert(
    calls === 0 && Array.isArray(off.adversarialRounds) && off.adversarialRounds.length === 0,
    `(AC2) switch off: no re-ask and the pre-feature empty round list (asked ${String(calls)}, rounds ${JSON.stringify(off.adversarialRounds)})`,
  );
});

if (failures() > 0) process.exit(1);
console.log("\nall verdict-rescue cases passed");
