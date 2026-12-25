#!/usr/bin/env bun
/**
 * #2943 — the repeated-message bound as the SPAWN wires it: one steer to the child,
 * one end, and a record that is not a kill cause.
 *
 * `review-repeat-detector.ts` decides what it saw; this is the other half — the seam
 * `spawn.ts` hands it. Two things can only be observed here and nowhere else:
 *
 *   - the ORDER and the CHANNEL: the steer goes to the driver's steer seam when the caller
 *     has one (so the lifecycle line names its source) and to raw stdin when it does not
 *     (a lens child has no seam — the same fallback `armChildBound` uses); the end is the
 *     SIGTERM/SIGKILL escalation on the child, after the steer, never instead of it;
 *   - what the end LEAVES BEHIND. `boundedPartial` carries the bound, the turns, the tokens
 *     and the message the child was holding, and the result's `ok` and `killCause` are
 *     untouched — a reviewer with a partial review in hand is not a failed dispatch, and
 *     every consumer of `killCause` reads a member as something that went wrong.
 */

import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import type { SteerDelivery, SteerSource } from "../src/dispatch-steer.ts";
import { wireReviewSupervisors } from "../src/spawn-review-supervisors.ts";
import { FIXER_ROLE } from "../src/lean/step-budget.ts";
import { boundedLaneEnd } from "../src/spawn-repeat-bound.ts";
import type { DispatchResult } from "../src/types.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const WANDER = "I'll start by orienting on the repo.";

/** Each case gets its own probe fingerprints. The #1827 bound wiring shares this harness and
 *  feeds the success-keyed loop detector, whose counters only clear on a CHANGED tool result:
 *  re-issuing one exact command across cases is a different child's story, not this one. */
function freshProbes(): void {
  probeSeq += 1000;
}

/**
 * One turn of the wandering shape: the child's fixed sentence on its own assistant turn,
 * then `probes` tool calls opening the NEXT turn. That is the real stream shape (a turn ends
 * when its tool calls are issued), and it matters here: `ChildProgress.observeTurn` compares
 * the pair `[lastText, lastTool]`, so text and tools on ONE message would read as a changed
 * pair every turn. Putting the probes on their own turn is what makes this the shape no
 * existing detector sees — the sentence never changes, the probes always differ.
 */
function said(text: string, probes: number): PiJsonEvent[] {
  const prose = {
    type: "message_end",
    message: { role: "assistant", stopReason: "endTurn", content: [{ type: "text", text }] },
  } as unknown as PiJsonEvent;
  if (probes === 0) return [prose];
  const tools = {
    type: "message_end",
    message: {
      role: "assistant",
      stopReason: "toolUse",
      content: Array.from({ length: probes }, (_, i) => ({
        type: "toolCall" as const,
        id: `tc-${String(i)}-${String(probeSeq++)}`,
        name: "bash",
        // A DIFFERENT probe every turn: the loop detector's fingerprint is fresh each time,
        // which is exactly why it cannot be the detector for this shape.
        arguments: { command: `rg thing-${String(probeSeq)} src/` },
      })),
    },
  } as unknown as PiJsonEvent;
  return [prose, tools];
}

let probeSeq = 0;

interface Harness {
  steers: { message: string; source: SteerSource | undefined }[];
  stdinWrites: string[];
  kills(): number;
  armed(): number;
  observe(event: PiJsonEvent | null): void;
  apply(result: DispatchResult): void;
  /** What the child wrote to its own stdin (the no-steer-seam fallback). */
  stdin(): string[];
}

/** The whole wiring the spawn builds for one reviewer child, over a fake child. */
function harness(opts: {
  role: string;
  /** Omit it to model a caller with NO steer seam (a lens child): the ask must still reach
   *  the child, on stdin — the fallback `armChildBound` uses. */
  steer?: (message: string, source: SteerSource) => void;
  windows?: { steer: number; kill: number };
  /** #2969 — the named reviewer seat: a worker-role child that IS a reviewer. */
  seat?: true;
}): Harness {
  const stdin = new PassThrough();
  const stdinWrites: string[] = [];
  stdin.on("data", (c: Buffer) => stdinWrites.push(c.toString("utf8")));
  let kills = 0;
  const child = {
    kill: () => {
      kills++;
      return true;
    },
    stdin,
    on: () => undefined,
  } as unknown as ChildProcess;
  const steers: Harness["steers"] = [];
  let boundArmedCalls = 0;
  // The steer seam the caller would pass. `SteerDelivery` answers `boolean | undefined`, and
  // the bound wraps the call in a `try` because a child that is already gone throws on stdin:
  // a fixture that THROWS here is read as "the child died", and then the steer is silently
  // skipped while the kill still fires — which would have hidden AC1's own ordering. So the
  // seam records and succeeds, the way a live child's does.
  const seam: SteerDelivery = (message: string, source: SteerSource) => {
    steers.push({ message, source });
    opts.steer?.(message, source);
    return true;
  };
  const wired = wireReviewSupervisors({
    child,
    role: opts.role,
    opts: {
      ...(opts.steer === undefined ? {} : { onSteer: seam }),
      ...(opts.seat === undefined ? {} : { reviewerSeat: opts.seat }),
    },
    completePrompt: () => undefined,
    armBound: () => {
      boundArmedCalls++;
    },
    boundArmed: () => boundArmedCalls > 0,
    reported: () => false,
    willRetry: () => false,
    usage: () => ({ turns: 212, tokens: 40_000_000 }),
    boundMs: 0,
    exited: () => false,
  });
  return {
    steers,
    stdinWrites,
    kills: () => kills,
    armed: () => boundArmedCalls,
    observe: (e) => wired.supervisors.observe(e),
    apply: (r) =>
      wired.supervisors.apply(
        r,
        () => undefined,
        () => undefined,
      ),
    stdin: () => stdinWrites,
  };
}

/** The two windows, for one case only (the detector reads them at construction). */
async function windows<T>(steer: number, kill: number, body: () => T | Promise<T>): Promise<T> {
  const STEER = "PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS";
  const KILL = "PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS";
  const saved: [string, string | undefined][] = [
    [STEER, process.env[STEER]],
    [KILL, process.env[KILL]],
  ];
  process.env[STEER] = String(steer);
  process.env[KILL] = String(kill);
  try {
    return await body();
  } finally {
    for (const [n, v] of saved) {
      if (v === undefined) delete process.env[n];
      else process.env[n] = v;
    }
  }
}

const cleanResult = (): DispatchResult => ({
  role: "code-review-specialist",
  ok: true,
  exitCode: 0,
  ms: 1234,
  text: WANDER,
  toolUses: [],
});

// (W1) a reviewer that repeats one message: ONE steer with its own source tag, then the kill.
await windows(3, 2, () => {
  const h = harness({ role: "code-review-specialist", steer: () => undefined });
  freshProbes();
  const seen: string[] = [];
  for (let i = 0; i < 9; i++) for (const e of said(WANDER, 1)) h.observe(e);
  const order = `${h.steers.length === 1 ? "steer" : "no-steer"}/${String(h.kills())}-kills`;
  seen.push(order);
  assert(h.steers.length === 1, `(W1) exactly one steer landed (${seen.join(",")})`);
  assert(
    h.steers[0]?.source === "driver-review-repeat",
    `(W1) the steer names its own source (${String(h.steers[0]?.source)})`,
  );
  assert(h.kills() === 1, `(W1) the child was ended once (${String(h.kills())})`);
  assert(h.armed() === 1, "(W1) the end arms the one-way bound flag");
});

// (W1b) the steer arrives BEFORE the end, and the end waits its own window.
await windows(3, 2, () => {
  const h = harness({ role: "code-review-specialist", steer: () => undefined });
  freshProbes();
  const events: string[] = [];
  for (let i = 0; i < 9; i++) {
    for (const e of said(WANDER, 1)) h.observe(e);
    events.push(`${h.steers.length > 0 ? "S" : "-"}${h.kills() > 0 ? "K" : "-"}`);
  }
  // Turn 4 is the 3rd repeat (the first message is not a repeat): the steer is already out
  // while the kill has not fired; the kill lands two turns later.
  const steerFirst = events.findIndex((e) => e.includes("S"));
  const killAt = events.findIndex((e) => e.includes("K"));
  assert(
    steerFirst >= 0 && killAt > steerFirst,
    `(W1b) the steer precedes the end (${events.join(" ")})`,
  );
});

// (W2) the steer is ADVISORY: it does not arm the bound, so the other seams keep working.
await windows(2, 50, () => {
  const h = harness({ role: "code-review-specialist", steer: () => undefined });
  freshProbes();
  for (let i = 0; i < 6; i++) for (const e of said(WANDER, 1)) h.observe(e);
  assert(h.steers.length === 1, "(W2) the steer fired");
  assert(h.armed() === 0, "(W2) a steer never arms the bound");
  assert(h.kills() === 0, "(W2) and ends nothing");
});

// (W3) no steer seam (a lens child): the steer still reaches the child, on stdin.
await windows(2, 40, () => {
  const h = harness({ role: "code-review-specialist", steer: undefined });
  freshProbes();
  for (let i = 0; i < 5; i++) for (const e of said(WANDER, 1)) h.observe(e);
  const wrote = h.stdin().join("");
  assert(
    h.steers.length === 0 &&
      /"type":"steer"/.test(wrote) &&
      /report from what you have/i.test(wrote),
    `(W3) without a steer seam the ask is written to stdin (${wrote.slice(0, 40)})`,
  );
});

// (W4) the record: bound, turns, tokens, the message it was holding — and NO kill cause.
await windows(2, 1, () => {
  const h = harness({ role: "code-review-specialist", steer: () => undefined });
  freshProbes();
  for (let i = 0; i < 6; i++) for (const e of said(WANDER, 1)) h.observe(e);
  const r = cleanResult();
  h.apply(r);
  const b = r.boundedPartial;
  assert(b !== undefined, "(W4) the result carries the bound's facts");
  assert(b?.bound === "repeat", `(W4) the bound is named (${String(b?.bound)})`);
  assert(b?.turns === 212 && b?.tokens === 40_000_000, "(W4) the child's own counters ride along");
  assert(b?.lastMessage === WANDER, `(W4) the message it was holding (${String(b?.lastMessage)})`);
  assert(
    typeof b?.unchangedTurns === "number" && b.unchangedTurns >= 3,
    "(W4) the unchanged count",
  );
  assert(r.killCause === undefined, "(W4) it is NOT a kill cause");
  assert(r.ok === true, "(W4) and the child is not read as a failed dispatch");
});

// (W5) a developer child carries none of this, however it repeats.
await windows(1, 1, () => {
  const h = harness({ role: "developer" });
  freshProbes();
  for (let i = 0; i < 8; i++) for (const e of said(WANDER, 1)) h.observe(e);
  const r = cleanResult();
  h.apply(r);
  assert(h.kills() === 0, "(W5) a developer child is never ended by it");
  assert(r.boundedPartial === undefined, "(W5) and its result gains no bound record");
});

// (W6) AC2 for a RUN bound: a reviewer killed by the wall clock keeps the same facts on the
// result, read from the cause the attribution passes already wrote.
{
  const h = harness({ role: "adversarial-developer" });
  const r: DispatchResult = { ...cleanResult(), role: "adversarial-developer" };
  r.ok = false;
  r.killCause = "child-bound";
  r.killBudgetMs = 1_080_000;
  r.exitCode = null;
  r.text = "reading the diff now";
  h.apply(r);
  const b = r.boundedPartial;
  assert(
    b?.bound === "child-bound",
    `(W6) the wall clock's end is recorded too (${String(b?.bound)})`,
  );
  assert(b?.budgetMs === 1_080_000, "(W6) with the bound the operator set");
  assert(r.killCause === "child-bound", "(W6) and its kill cause stands untouched");
}

// (W7) a `repeat` end is never overwritten by the run-bound reader, and vice versa.
await windows(2, 1, () => {
  const h = harness({ role: "code-review-specialist", steer: () => undefined });
  freshProbes();
  for (let i = 0; i < 6; i++) for (const e of said(WANDER, 1)) h.observe(e);
  const r: DispatchResult = {
    ...cleanResult(),
    killCause: "child-bound",
    killBudgetMs: 5,
  } as DispatchResult;
  h.apply(r);
  assert(r.boundedPartial?.bound === "repeat", "(W7) the earlier, sharper record stands");
});

// (W8) a child that varied its text is left alone entirely.
await windows(2, 1, () => {
  const h = harness({ role: "code-review-specialist", steer: () => undefined });
  freshProbes();
  for (let i = 0; i < 20; i++) for (const e of said(`reading ${String(i)}`, 1)) h.observe(e);
  const r = cleanResult();
  h.apply(r);
  assert(
    h.kills() === 0 && r.boundedPartial === undefined,
    "(W8) a converging reviewer is untouched",
  );
});

// (W9) the lane-blocking set of `boundedLaneEnd` is the STALL-shaped ends and nothing else.
// A `token-budget` kill is the self-inflicted cap: the child was writing its review when its
// own ceiling cut it, and #952 keeps that prose as a partial review (test-lens-lane-cause.ts
// (6b), test-lens-kill-child.ts 1d) — so it must not be a bounded lane end. `loop` and
// `review-skill-reread` are their own diagnoses and stay out for the same reason `applyRunBoundPartial`
// leaves them alone (test-review-bounded-salvage.ts S1b).
{
  for (const cause of [
    "inactivity",
    "tool-inactivity",
    "no-progress",
    "stall",
    "child-bound",
  ] as const) {
    assert(
      boundedLaneEnd(cause) === true,
      `(W9) "${cause}" is a stalled lane — a bound ended a child that was working`,
    );
  }
  for (const cause of ["token-budget", "loop", "review-skill-reread", undefined] as const) {
    assert(
      boundedLaneEnd(cause) === false,
      `(W9) "${String(cause)}" is not a stalled lane — its own evidence rule owns the row`,
    );
  }
}

// (W10) #2969 AC1 — the NAMED SEAT arms the bound for a worker-role child. The lean proof
// reviewer is dispatched under `developer` (it must write its checks), so the role alone gives
// it nothing; the seat flag on ITS dispatch is what arms the steer-then-end here.
await windows(3, 2, () => {
  const h = harness({ role: "developer", steer: () => undefined, seat: true });
  freshProbes();
  for (let i = 0; i < 9; i++) for (const e of said(WANDER, 1)) h.observe(e);
  assert(
    h.steers.length === 1,
    `(W10) the seat child is steered once (${String(h.steers.length)})`,
  );
  assert(
    h.steers[0]?.source === "driver-review-repeat",
    `(W10) the steer names the repeat bound (${String(h.steers[0]?.source)})`,
  );
  assert(h.kills() === 1, `(W10) the seat child is ended once (${String(h.kills())})`);
  const r = { ...cleanResult(), role: "developer" };
  h.apply(r);
  assert(
    r.boundedPartial?.bound === "repeat",
    "(W10) the end stamps boundedPartial with bound=repeat",
  );
  assert(r.killCause === undefined, "(W10) and sets NO killCause — it is not a failed dispatch");
  assert(r.ok === true, "(W10) the child still reads as an ordinary end, not a kill");
});

// (W11) #2969 AC1 / AC4 arm (b) — the flag belongs to ONE dispatch. The other developer children of
// the same step carry the same role and none of the flag, and stay outside the bound entirely.
await windows(1, 1, () => {
  for (const role of ["developer", FIXER_ROLE]) {
    const h = harness({ role, steer: () => undefined });
    freshProbes();
    for (let i = 0; i < 12; i++) for (const e of said(WANDER, 1)) h.observe(e);
    const r = { ...cleanResult(), role };
    h.apply(r);
    assert(h.steers.length === 0, `(W11) an unmarked \`${role}\` child is never steered`);
    assert(h.kills() === 0, `(W11) an unmarked \`${role}\` child is never ended`);
    assert(r.boundedPartial === undefined, `(W11) and its result gains no bound record`);
  }
});

// (W12) #2969 AC3 — a CONVERGING seat child is untouchable: assistant text that keeps changing
// with live tool output between the turns earns neither a steer nor an end.
await windows(2, 1, () => {
  const h = harness({ role: "developer", steer: () => undefined, seat: true });
  freshProbes();
  for (let i = 0; i < 20; i++) for (const e of said(`now reading ${String(i)}`, 1)) h.observe(e);
  const r = { ...cleanResult(), role: "developer" };
  h.apply(r);
  assert(h.steers.length === 0, "(W12) a converging reviewer is never steered");
  assert(h.kills() === 0 && r.boundedPartial === undefined, "(W12) and never ended");
});

// (W13) #2969 — `PI_ENSEMBLE_DISPATCH_CAPS=0` builds no detector in the seat either: like every
// sibling bound, the master switch off means the seat is bounded by nothing.
await windows(1, 1, () => {
  const SAVED = process.env.PI_ENSEMBLE_DISPATCH_CAPS;
  process.env.PI_ENSEMBLE_DISPATCH_CAPS = "0";
  try {
    const h = harness({ role: "developer", steer: () => undefined, seat: true });
    freshProbes();
    for (let i = 0; i < 12; i++) for (const e of said(WANDER, 1)) h.observe(e);
    const r = { ...cleanResult(), role: "developer" };
    h.apply(r);
    assert(h.steers.length === 0, "(W13) caps off: the seat builds no detector, so no steer");
    assert(h.kills() === 0 && r.boundedPartial === undefined, "(W13) caps off: and ends nothing");
  } finally {
    if (SAVED === undefined) delete process.env.PI_ENSEMBLE_DISPATCH_CAPS;
    else process.env.PI_ENSEMBLE_DISPATCH_CAPS = SAVED;
  }
});

// (W14) #2969 — the seat flag does NOT make a worker child a reviewer to the role-keyed seams:
// the skill re-read cap still needs a `reviewSkillPath` the seat never has, and the post-verdict
// stop still needs `verdictStop` (which the seat never opts into). A seat child that re-reads its
// skill and prints a `VERDICT:` line is bounded by NEITHER.
await windows(50, 50, () => {
  const saved = process.env.PI_ENSEMBLE_REVIEW_SKILL_READS;
  process.env.PI_ENSEMBLE_REVIEW_SKILL_READS = "1";
  try {
    const h = harness({ role: "developer", steer: () => undefined, seat: true });
    freshProbes();
    for (let i = 0; i < 8; i++)
      h.observe({
        type: "tool_execution_start",
        toolName: "read",
        args: { path: "/skills/proof/SKILL.md" },
      } as unknown as PiJsonEvent);
    assert(h.kills() === 0, "(W14) the seat carries no skill re-read cap (no reviewSkillPath)");
    const r = { ...cleanResult(), role: "developer" };
    h.apply(r);
    assert(
      r.reviewStopReason === undefined,
      "(W14) and no post-verdict stop (no verdictStop opt-in)",
    );
  } finally {
    if (saved === undefined) delete process.env.PI_ENSEMBLE_REVIEW_SKILL_READS;
    else process.env.PI_ENSEMBLE_REVIEW_SKILL_READS = saved;
  }
});

process.exit(exit);
