#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-proof-bound-end-done — #2996: a bound-ended proof reviewer REPORTS what it
 * filed instead of reporting error, and saying so costs the run nothing in merge authority.
 *
 * The arm keeps the ended child's findings, so it may also say what they are. When a bound that
 * ENDED the child mid-work is what stopped it, the step ends `done` in the disclose-only form — the
 * reason names the bound, the turns and the salvaged count, and the findings ride the record and the
 * handback like any unproven findings. Three facts have to hold at once, and each is a row here:
 *
 *  - the bound list is CLOSED (the resolutions name it): repeat, child-bound, inactivity,
 *    tool-inactivity, no-progress and stall salvage to `done`; `token-budget` — the seat's cumulative
 *    token ceiling, which is what the step's turns/tokens levers mean — stays `incomplete`, as does a
 *    stop the step's own clock or budget produced;
 *  - the DECISION keys on the grammar-valid KEPT count, not the disclosure: an all-invalid reply is
 *    still `incomplete` with its SKIPPED rows;
 *  - the review is still NOT complete: `facts.complete` is set only on the genuine done path, so the
 *    certificate read off the driven run keeps `review-incomplete` (a salvaged HIGH is counted as
 *    unproven, which withholds nothing by itself) with an empty blocking set, and the host's `reviewComplete` — which reads only
 *    the outcome kind — stays false. Setting the completion fact on this arm turns the certificate
 *    row red, and letting the arm's `done` through `reviewCompleteOf` turns the host row red.
 *
 * The rows drive the real review step (only the reviewer child is stubbed) and read the certificate
 * off the outcome, never off hand-written facts.
 */
import { keepBoundEndFindings } from "../src/lean-direct-proof-review-bound-end.ts";
import { directReviewCause } from "../src/lean-direct-review-switch.ts";
import { reviewCompleteOf } from "../src/headless/work-lean-pr.ts";
import type { BoundedBound } from "../src/spawn-repeat-bound.ts";
import type { DispatchResult } from "../src/types.ts";
import type { Step } from "../src/lean/state.ts";
import {
  REGRESSION_CHECK,
  direct,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { defaultConfig } from "../src/lean/config.ts";
import {
  BRANCH,
  type DispatchSpec,
  cleanupRoots,
  depsWith,
  result,
} from "./lib/lean-review-fixtures.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { BOUND, FINDING, WANDER, seat, type Dispatch } from "./lib/lean-proof-seat-shared.ts";

const { assert, failures } = makeAssert();

/** The bounds whose end salvages into a disclose-only `done` (the resolutions' closed list), and the
 *  refused member: a token ceiling the seat spent is a budget fact, not a review that returned. */
const DONE_BOUNDS: readonly (BoundedBound | undefined)[] = [
  "repeat",
  "child-bound",
  "inactivity",
  "tool-inactivity",
  "no-progress",
  "stall",
  undefined,
];

// ── (D1) every bound on the done list, driven through the real step: kind done, the finding kept as
// unproven, and the reason naming the bound, the turns and the salvaged count.
for (const bound of DONE_BOUNDS) {
  const tag = `D1 ${String(bound)}`;
  const { r } = await seat(`${WANDER}\n${FINDING}`, {
    bound: bound ?? "repeat",
    turns: 212,
    tokens: 40_000_000,
    ...(bound === undefined ? {} : { unchangedTurns: 120 }),
  });
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done",
    `(${tag}) the bound-ended review is done, disclose-only (${r.outcome?.kind}: ${reason || r.threw?.message})`,
  );
  assert(
    /disclose-only/.test(reason) && reason.includes(`bound=${String(bound ?? "repeat")}`),
    `(${tag}) the reason names the bound (${reason.slice(0, 120)})`,
  );
  assert(
    // The BOUND's own counter, the one `applyRunBoundPartial` stamped from the supervisor's
    // `usage()` — not the dispatch's reported total (the fixture's `usage.turns` is another number).
    new RegExp(`turns=${String(BOUND.turns)}`).test(reason),
    `(${tag}) the reason names the turns (${reason.slice(0, 160)})`,
  );
  assert(
    /KEPT: HIGH unproven \(ended by the/.test(reason),
    `(${tag}) the reason discloses the salvaged finding`,
  );
  assert(
    r.outcome?.findings === 1 && r.outcome?.proven === 0 && r.outcome?.unproven === 1,
    `(${tag}) the finding is kept as unproven (${String(r.outcome?.findings)}/${String(r.outcome?.proven)}/${String(r.outcome?.unproven)})`,
  );
  assert(
    (r.outcome?.directSalvage ?? []).length === 1 &&
      /HIGH add\(\) subtracts its operands/.test((r.outcome?.directSalvage ?? [""])[0]),
    `(${tag}) the record carries the salvaged row (${JSON.stringify(r.outcome?.directSalvage)})`,
  );
}

// ── (D2) the refused member and the step's own stop stay `incomplete`: a budget breach is the one
// fact the counters exist for, and reading it as a returned review takes it off the record.
{
  const { r } = await seat(`${WANDER}\n${FINDING}`, {
    bound: "token-budget",
    turns: 9,
    tokens: 200_000,
    budgetTokens: 100_000,
  });
  assert(
    r.outcome?.kind === "error" && /^review incomplete: /.test(r.outcome.message ?? ""),
    `(D2) a token-budget end is still incomplete, never done (${r.outcome?.kind}: ${r.outcome?.reason})`,
  );
  assert(
    r.outcome?.findings === 1 && r.outcome?.unproven === 1,
    `(D2) its findings still ride the incomplete arm (${String(r.outcome?.findings)}/${String(r.outcome?.unproven)})`,
  );
  assert(
    (r.outcome?.directSalvage ?? []).length === 1 &&
      (r.outcome?.directSalvage ?? [])[0]?.includes("add() subtracts its operands"),
    "(D2) the refused arm still records the finding it kept",
  );
}
{
  // The step's own clock, not a bound's: a `child-bound` kill cause with the child's bound stamped
  // is the minutes lever's own disclosure (`step-budget.fired`), and no bound record is written —
  // the step stopped this child, which is the normal case and the honest answer.
  const dispatch: Dispatch = async (spec: DispatchSpec) => {
    put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
    return result({
      role: "developer",
      text: `${WANDER}\n${FINDING}`,
      killCause: "child-bound",
      killBudgetMs: 60_000,
      ms: 61_000,
    });
  };
  const r = await direct(dispatch, {
    loadConfig: async () => ({
      ...defaultConfig(),
      budgets: { ...defaultConfig().budgets, review: { turns: 0, tokens: 0, minutes: 1 } },
    }),
  });
  assert(
    r.outcome?.kind === "error" &&
      /^review incomplete: review stopped:/.test(r.outcome.message ?? ""),
    `(D2) a step-clock stop stays incomplete on the step's own sentence (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
  assert(
    !/bound=/.test(r.outcome?.reason ?? ""),
    `(D2) and no bound is named for a stop no bound produced (${r.outcome?.reason})`,
  );
}

// ── (D3) the decision keys on the KEPT count: a reply with nothing grammar-valid in it is today's
// `incomplete`, unchanged, and keeps its SKIPPED rows on the reason.
{
  const prose = Array.from(
    { length: 3 },
    (_, i) =>
      `HIGH: the parser in a.ts drops the trailing newline on line ${String(i)} and the caller cannot tell`,
  ).join("\n");
  const { r } = await seat(`${WANDER}\n${prose}`, { bound: "inactivity", turns: 4, tokens: 1000 });
  assert(
    r.outcome?.kind === "error",
    `(D3) an all-invalid reply is still incomplete (${r.outcome?.kind}: ${r.outcome?.reason})`,
  );
  assert(
    /SKIPPED:/.test(r.outcome?.reason ?? ""),
    "(D3) and its prose-stated lines are still disclosed",
  );
  assert(
    (r.outcome?.directSalvage ?? []).length === 3 &&
      (r.outcome?.directSalvage ?? []).every((row) => row.includes("HIGH:")),
    `(D3) prose-stated findings are retained for the handback (${JSON.stringify(r.outcome?.directSalvage)})`,
  );
}

// ── (D4) CRITICAL #1 of #2996, and the detector for the mutant that sets the completion fact on the
// new arm: the certificate read off the DRIVEN run keeps `review-incomplete`, counts the salvaged HIGH
// as unproven, and the blocking set stays empty.
{
  const { r } = await seat(`${WANDER}\n${FINDING}`, BOUND);
  const cert = r.outcome?.directCertificate;
  assert(
    r.outcome?.kind === "done" && cert !== undefined,
    `(D4) the driven run is done and carries its certificate (${r.outcome?.kind})`,
  );
  assert(
    cert?.causes.includes("review-incomplete") === true,
    `(D4) a bound-cut done stays fail-closed: review-incomplete on the causes (${cert?.causes.join(",")})`,
  );
  assert(
    cert?.review.unproven === 1,
    `(D4) the salvaged HIGH is disclosed as an unproven HIGH (${JSON.stringify(cert?.review)})`,
  );
  assert(
    cert?.review.complete === false && cert.review.blocking === 0,
    `(D4) no new path to a certified head: complete false, blocking 0 (${JSON.stringify(cert?.review)})`,
  );
  assert(
    (cert?.causes.length ?? 0) > 0,
    `(D4) and the head certifies nothing (${cert?.causes.join(",")})`,
  );
}

// ── (D5) HIGH of #2996: the host-facing answer is unchanged for a bound-cut review. `reviewCompleteOf`
// reads the outcome kind alone, so the arm's `done` is exactly the kind that would read as complete.
{
  const { r } = await seat(`${WANDER}\n${FINDING}`, BOUND);
  const steps: Step[] = [
    { key: "7:direct:0", state: "direct", startedAt: 1, outcome: { kind: "delivered", directHead: r.head } },
    { key: "7:publish:0", state: "publish", startedAt: 2, outcome: { kind: "ok", publishedHead: r.head, prUrl: "https://example.invalid/pull/1" } },
    { key: "7:review:0", state: "review", startedAt: 3, ...(r.outcome ? { outcome: r.outcome } : {}) },
  ];
  assert(
    r.outcome?.kind === "done" && reviewCompleteOf(steps) === false,
    `(D5) a bound-cut review is not a complete review to the host (${r.outcome?.kind}, ${String(reviewCompleteOf(steps))})`,
  );
  // The premise: the same log with the genuine done arm's record reads complete, so the row above
  // fails for the bound-cut fact and not for a log that could never read true.
  const genuine: Step[] = steps.map((s) =>
    s.state === "review" ? { ...s, outcome: { kind: "done", reason: s.outcome?.reason } } : s,
  );
  assert(
    reviewCompleteOf(genuine) === true,
    "(D5) and a review that returned is complete (the reader is not inert)",
  );
}

// ── (D6) AC3: the handback for a cut review names the bound, the turns and the salvaged rows, built
// from the SAME rows the reason's KEPT clause was built from — not from the clipped `said=` text.
{
  const said = "I was still reading the diff when I was stopped.";
  const { r } = await seat(`${WANDER}\n${FINDING}`, { ...BOUND, lastMessage: said });
  const steps: Step[] = [
    { key: "7:direct:0", state: "direct", startedAt: 1, outcome: { kind: "delivered", directHead: r.head } },
    { key: "7:publish:0", state: "publish", startedAt: 2, outcome: { kind: "ok", publishedHead: r.head } },
    { key: "7:review:0", state: "review", startedAt: 3, ...(r.outcome ? { outcome: r.outcome } : {}) },
  ];
  const cause = directReviewCause(steps, r.head);
  assert(
    r.outcome?.kind === "done",
    `(D6) the row drove a bound-cut done (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
  assert(
    /^review ended at its repeat bound after \d+ turns with 1 salvaged finding: HIGH add\(\) subtracts its operands/.test(
      cause ?? "",
    ),
    `(D6) the handback names the bound, the turns and the salvaged row (${cause})`,
  );
  assert(
    (cause ?? "").includes("the head stays a draft because") &&
      !(cause ?? "").includes(`said="${said}"`),
    `(D6) the child's last message is not the vehicle for the findings (${cause})`,
  );
  assert(
    !(cause ?? "").includes("review approved the direct head"),
    "(D6) and the ordinary done sentence is not reused for a cut review",
  );
}

// ── (D7) CRITICAL #2 of #2996, settled by execution: a bound record is stamped for a child a bound
// ended, but the salvage must never turn a child that FAILED into a `done` that kept findings. Each
// failure shape rides the arm it rode before, whatever the bound record says.
for (const [tag, over] of [
  ["ok false", { ok: false }],
  ["killCause", { killCause: "abort" }],
  ["errorStop", { errorStop: "the provider refused the prompt" }],
] as const) {
  const { r } = await seat(`${WANDER}\n${FINDING}`, BOUND, over);
  assert(
    r.outcome?.kind === "error",
    `(D7) a bound end with ${tag} set stays incomplete, never a salvaged done (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
  );
  assert(
    !/KEPT:/.test(r.outcome?.reason ?? ""),
    `(D7) and ${tag} is not dressed up with kept findings`,
  );
  assert(
    (r.outcome?.directSalvage ?? []).length === 0,
    `(D7) and ${tag} records no salvaged rows (${JSON.stringify(r.outcome?.directSalvage)})`,
  );
}
{
  // The premise for the rows above, read where the decision is made: for a real run-bound end the
  // dispatcher hands the arm a result that is ok, un-killed and un-stopped, which is why the step's
  // two failure guards cannot see it and the arm exists at all.
  const { wireReviewSupervisors } = await import("../src/spawn-review-supervisors.ts");
  const { PassThrough } = await import("node:stream");
  const child = { kill: () => true, stdin: new PassThrough(), on: () => undefined } as never;
  const saved: [string, string | undefined][] = [
    ["PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS", process.env.PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS],
    ["PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS", process.env.PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS],
  ];
  process.env.PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS = "2";
  process.env.PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS = "1";
  const wired = wireReviewSupervisors({
    child,
    role: "developer",
    opts: { reviewerSeat: true },
    completePrompt: () => undefined,
    armBound: () => undefined,
    boundArmed: () => false,
    reported: () => false,
    willRetry: () => false,
    usage: () => ({ turns: 212, tokens: 40_000_000 }),
    boundMs: 0,
    exited: () => false,
  });
  const repeated = (n: number): unknown => ({
    type: "message_end",
    message: {
      role: "assistant",
      stopReason: "toolUse",
      content: [
        { type: "toolCall", id: `t${String(n)}`, name: "bash", arguments: { command: `rg x${String(n)}` } },
      ],
    },
  });
  for (let i = 0; i < 12; i++) {
    wired.supervisors.observe({
      type: "message_end",
      message: { role: "assistant", stopReason: "endTurn", content: [{ type: "text", text: WANDER }] },
    } as never);
    wired.supervisors.observe(repeated(i) as never);
  }
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const end = {
    role: "developer",
    ok: true,
    exitCode: 0,
    ms: 1000,
    text: WANDER,
    toolUses: [],
  } as DispatchResult;
  wired.supervisors.apply(end, () => undefined, () => undefined);
  assert(
    end.boundedPartial?.bound === "repeat" && end.ok === true && end.killCause === undefined && end.errorStop === undefined,
    `(D7) a real run-bound end arrives ok, un-killed and un-stopped (${JSON.stringify(end.boundedPartial)})`,
  );
  // And the other half of the premise: the failure shapes are not what a bound end produces, so no
  // row above asks the arm to choose between two facts it never gets together.
  const { r: premise } = await seat(`${WANDER}\n${FINDING}`, BOUND);
  const ended: DispatchResult = { ...end, text: `${WANDER}\n${FINDING}` };
  const failing: DispatchResult = { ...ended, ok: false };
  const salvaged = await keepBoundEndFindings(depsWith({}), {
    scratch: premise.wt,
    head: premise.head,
    base: premise.baseSha,
    result: ended,
  }).then(
    (k) => k.keptCount,
    () => -1,
  );
  const stillSalvages = await keepBoundEndFindings(depsWith({}), {
    scratch: premise.wt,
    head: premise.head,
    base: premise.baseSha,
    result: failing,
  }).then(
    (k) => k.keptCount,
    () => -1,
  );
  assert(
    salvaged > 0 && stillSalvages > 0,
    `(D7) the reader reads findings whatever the flags (ok/un-ok: ${String(salvaged)}/${String(stillSalvages)}), so the step decides, not the reader`,
  );
}

void (null as unknown as Dispatch | DispatchSpec | typeof reviewer);
cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-proof-bound-end-done");
