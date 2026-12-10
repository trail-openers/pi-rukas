#!/usr/bin/env bun
/**
 * #2943 AC1 — a reviewer that repeats ONE assistant message is steered, then ended.
 *
 * The field shape the ticket names: a reviewer writes one orientation sentence and then
 * spends hundreds of turns running probes under it. Every existing repetition detector
 * needs repetition of one *thing* — the loop detector fingerprints tool+args, so a fresh
 * probe is a fresh fingerprint, and `ChildProgress` counts any tool result as progress —
 * so the alternating probe/prose shape resets their windows every cycle. The one signal it
 * leaves is the assistant's own last text, unchanged, across turns regardless of what ran
 * between them. That is what this pins.
 *
 * The criterion's own rows:
 *  - both escalation steps happen, and in ORDER: one steer first, the end only after a
 *    further window of the same message;
 *  - tool traffic between the turns does NOT reset the counter (traffic is what hides the
 *    stall);
 *  - a reviewer that says something NEW every turn is never cut (the negative row);
 *  - both windows are the operator's knobs, and the bound is off with the caps off.
 */

import type { PiJsonEvent } from "../src/pi-event-shapes.ts";
import {
  DEFAULT_REPEAT_TURNS,
  createRepeatDetector,
  repeatKillTurns,
  repeatSteerText,
  repeatSteerTurns,
} from "../src/review-repeat-detector.ts";
import { isReviewerRole } from "../src/review-bounds.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** One assistant `message_end` holding exactly `text`, with `n` tool calls under it. */
function said(text: string, n = 0): PiJsonEvent {
  return {
    type: "message_end",
    message: {
      role: "assistant",
      stopReason: n > 0 ? "toolUse" : "endTurn",
      content: [
        { type: "text", text },
        ...Array.from({ length: n }, (_, i) => ({
          type: "toolCall" as const,
          id: `tc-${String(i)}`,
          name: "bash",
          // A DIFFERENT probe each turn: the loop detector's fingerprint is fresh every
          // time, which is exactly why it cannot be the detector for this shape.
          arguments: { command: `rg pattern-${String(i)} src/` },
        })),
      ],
    },
  } as unknown as PiJsonEvent;
}

/** An errored turn carrying the same text: not a turn of work, so it must not count. */
function saidErrored(text: string): PiJsonEvent {
  return {
    type: "message_end",
    message: { role: "assistant", stopReason: "error", content: [{ type: "text", text }] },
  } as unknown as PiJsonEvent;
}

const WANDER = "I'll start by orienting on the repo.";
const KEYS = ["PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS", "PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS"];

/** Run a case with both windows set to `steer`/`kill` turns. */
async function withWindows<T>(
  steer: string | undefined,
  kill: string | undefined,
  body: () => T | Promise<T>,
): Promise<T> {
  const saved = KEYS.map((k) => [k, process.env[k]] as const);
  if (steer === undefined) delete process.env["PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS"];
  else process.env["PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS"] = steer;
  if (kill === undefined) delete process.env["PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS"];
  else process.env["PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS"] = kill;
  try {
    return await body();
  } finally {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// (A1) both steps, in order: steer at the first window, end a further window later.
await withWindows("3", "2", () => {
  const d = createRepeatDetector({ steer: 3, kill: 2 });
  const events: string[] = [];
  for (let i = 0; i < 10; i++) {
    const ev = d.observe(said(WANDER));
    if (ev !== null) events.push(`${ev.kind}@${String(ev.turns)}`);
  }
  assert(
    events.join(",") === "steer@3,kill@5",
    `(A1) steer then end, in that order, on one repeated message (${events.join(",") || "none"})`,
  );
  assert(d.steerTriggered() && d.killTriggered(), "(A1) both flags recorded");
  assert(d.unchangedTurns() === 9, `(A1) the counter keeps counting after the end (${String(d.unchangedTurns())})`);
  assert(d.lastText() === WANDER, "(A1) the repeated message is kept for the record");
});

// (A1b) at most one of each: a child that keeps repeating after the end is not steered twice.
await withWindows("2", "1", () => {
  const d = createRepeatDetector({ steer: 2, kill: 1 });
  let steers = 0;
  let kills = 0;
  for (let i = 0; i < 20; i++) {
    const ev = d.observe(said(WANDER));
    if (ev?.kind === "steer") steers++;
    if (ev?.kind === "kill") kills++;
  }
  assert(steers === 1 && kills === 1, `(A1b) one steer and one end, ever (${String(steers)}/${String(kills)})`);
});

// (A1c) the tool traffic between the turns does NOT reset the window — the whole point.
await withWindows("3", "2", () => {
  const d = createRepeatDetector({ steer: 3, kill: 2 });
  const seen: string[] = [];
  for (let i = 0; i < 8; i++) {
    const ev = d.observe(said(WANDER, 2)); // same sentence, two fresh probes each turn
    if (ev !== null) seen.push(ev.kind);
  }
  assert(
    seen.join(",") === "steer,kill",
    `(A1c) distinct tool calls never reset the unchanged-text counter (${seen.join(",") || "never"})`,
  );
});

// (A1d) NEGATIVE ROW: a reviewer that says something new every turn is never cut.
await withWindows("3", "2", () => {
  const d = createRepeatDetector({ steer: 3, kill: 2 });
  const seen: string[] = [];
  for (let i = 0; i < 40; i++) {
    const ev = d.observe(said(`reading file ${String(i)} of the diff`, 1));
    if (ev !== null) seen.push(ev.kind);
  }
  assert(seen.length === 0, `(A1d) a converging reviewer is not steered or ended (${seen.join(",")})`);
  assert(d.unchangedTurns() === 0, "(A1d) its counter never moved");
});

// (A1e) a changed message RESETS the counter: two stalls must each earn their own windows.
await withWindows("3", "2", () => {
  const d = createRepeatDetector({ steer: 3, kill: 2 });
  const seen: string[] = [];
  for (let i = 0; i < 4; i++) {
    const ev = d.observe(said(WANDER));
    if (ev !== null) seen.push(ev.kind);
  }
  assert(seen.join(",") === "steer", `(A1e) the first stall earns the steer (${seen.join(",")})`);
  const fresh: string[] = [];
  for (let i = 0; i < 4; i++) {
    const ev = d.observe(said(`new sentence ${String(i)}`));
    if (ev !== null) fresh.push(ev.kind);
  }
  assert(
    fresh.length === 0,
    `(A1e) a child that starts reporting again is not ended by the old stall (${fresh.join(",")})`,
  );
});

// (A1f) an errored/aborted turn is not a turn of work.
await withWindows("2", "1", () => {
  const d = createRepeatDetector({ steer: 2, kill: 1 });
  const seen: string[] = [];
  for (let i = 0; i < 6; i++) {
    const ev = d.observe(saidErrored(WANDER));
    if (ev !== null) seen.push(ev.kind);
  }
  assert(seen.length === 0, `(A1f) an errored turn never advances the bound (${seen.join(",")})`);
});

// (A1k) A DIFFERENT assistant text RESETS the counter, however the texts alternate. The
// surviving-mutant row: a detector that counted every turn of text — and so never reset on a
// new sentence — trips on nothing else in this file. A1c varies what ran BETWEEN the turns and
// A1d varies the text every turn; this is the shape between them, two texts each repeated often
// enough to cross both windows IF NOTHING RESET, but never twice in a row. The rule is exact
// equality with the PREVIOUS text (`review-repeat-detector.ts`), so nothing here advances the
// counter at all — not merely past the steer, but ever. Drop the reset and this run crosses both
// windows on accumulated turns alone, which is the mutant this row exists to catch.
await withWindows("3", "2", () => {
  const d = createRepeatDetector({ steer: 3, kill: 2 });
  const seen: string[] = [];
  for (let i = 0; i < 200; i++) {
    const ev = d.observe(said(i % 2 === 0 ? WANDER : "Now checking the error paths.", 1));
    if (ev !== null) seen.push(ev.kind);
  }
  assert(
    seen.length === 0,
    `(A1k) two alternating messages never reach the steer or the end (${seen.join(",") || "never"})`,
  );
  assert(
    d.unchangedTurns() === 0 && !d.steerTriggered() && !d.killTriggered(),
    "(A1k) a different text resets the counter, so it never moved",
  );
});

// (A1l) A turn with no assistant text (tool calls only) neither advances nor RESETS the
// counter — the code's documented rule: such a turn says nothing about the message the child is
// holding. So a long tool-only stretch in the middle of one held sentence still earns both steps
// (the A1c shape across a gap), and a tool-only stretch after a NEW sentence does not hand the
// child a repeat of the sentence it abandoned.
await withWindows("3", "2", () => {
  const d = createRepeatDetector({ steer: 3, kill: 2 });
  const saidWithoutText = (): PiJsonEvent => said("", 3) as unknown as PiJsonEvent;
  const seen: string[] = [];
  const feed = (e: PiJsonEvent) => {
    const ev = d.observe(e);
    if (ev !== null) seen.push(ev.kind);
  };
  feed(said(WANDER));
  for (let i = 0; i < 5; i++) feed(saidWithoutText());
  feed(said(WANDER));
  feed(said(WANDER));
  assert(
    d.unchangedTurns() === 2 && seen.length === 0,
    `(A1l) silent turns do not advance the counter (${String(d.unchangedTurns())} unchanged, ${seen.join(",") || "nothing"})`,
  );
  feed(said(WANDER));
  assert(d.steerTriggered(), "(A1l) the held sentence still earns its steer across the gap");
  feed(said(WANDER));
  feed(said(WANDER));
  assert(d.killTriggered(), "(A1l) and still earns its end (60 turns of tools hid nothing)");
  const d2 = createRepeatDetector({ steer: 3, kill: 2 });
  d2.observe(said(WANDER));
  d2.observe(said("a new sentence", 2));
  for (let i = 0; i < 5; i++) d2.observe(saidWithoutText());
  d2.observe(said(WANDER));
  assert(
    d2.unchangedTurns() === 0 && !d2.steerTriggered(),
    `(A1l) silent turns do not reset it to a repeat of the abandoned sentence (${String(d2.unchangedTurns())})`,
  );
});

// (A1g) the steer text demands a REPORT, not a wrap-up, and names the turns it counted.
{
  const t = repeatSteerText(61);
  assert(
    /report from what you have already read/i.test(t) && t.includes("61"),
    "(A1g) the steer demands a report from what the child already read",
  );
}

// (A1h) the shipped defaults, and the knobs.
{
  assert(DEFAULT_REPEAT_TURNS === 60, "(A1h) both windows default to 60 turns");
  await withWindows(undefined, undefined, () => {
    assert(
      repeatSteerTurns() === 60 && repeatKillTurns() === 60,
      "(A1h) unset knobs read 60 and 60",
    );
  });
  await withWindows("5", "7", () => {
    assert(
      repeatSteerTurns() === 5 && repeatKillTurns() === 7,
      "(A1h) both windows are the operator's own",
    );
  });
  await withWindows("0", "0", () => {
    // A window below 1 is traced and reads as the default rather than ending every reviewer on
    // its first repeated turn — `Number("")` is 0 and 0 >= 0 would fire immediately.
    assert(
      repeatSteerTurns() === 60 && repeatKillTurns() === 60,
      "(A1h) a zero window falls back to the default, never an immediate end",
    );
  });
}

// (A1i) reviewer roles only: a developer child legitimately repeats a status line. The bound
// answers through the repo's ONE reviewer role list (`review-bounds.ts`), so this row reads that
// predicate directly — the repeat module has no role list of its own to keep in step.
{
  assert(
    isReviewerRole("code-review-specialist") && isReviewerRole("adversarial-developer"),
    "(A1i) both reviewer roles carry the bound",
  );
  assert(
    !isReviewerRole("developer") && !isReviewerRole("explore") && !isReviewerRole("ops"),
    "(A1i) no other role is bounded",
  );
}

// (A1j) PI_ENSEMBLE_DISPATCH_CAPS=0: the bound is inert, like every other reviewer bound.
{
  const saved = process.env.PI_ENSEMBLE_DISPATCH_CAPS;
  process.env.PI_ENSEMBLE_DISPATCH_CAPS = "0";
  const d = createRepeatDetector({ steer: 1, kill: 1 });
  const seen: string[] = [];
  for (let i = 0; i < 8; i++) {
    const ev = d.observe(said(WANDER));
    if (ev !== null) seen.push(ev.kind);
  }
  if (saved === undefined) delete process.env.PI_ENSEMBLE_DISPATCH_CAPS;
  else process.env.PI_ENSEMBLE_DISPATCH_CAPS = saved;
  assert(seen.length === 0, `(A1j) caps off: nothing of ours ends the child (${seen.join(",")})`);
}

process.exit(exit);
