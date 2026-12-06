/**
 * The two mid-gate writer cases of `test-verify-heartbeat-repeat.ts`, moved here for
 * the AGENTS.md §12 size cap; the file that owns the wiring drives them.
 *
 * The pair is deliberately one safety row and one contract row, because they judge
 * different things and only one of them can be exact:
 *
 *   - {@link assertSameTickSafety} queues a beat and a driver persist in the SAME
 *     tick and asserts the one property that ordering cannot undo: neither writer
 *     may erase BOTH entries. It is not the append contract — on this shape every
 *     conjunct can still hold while the beat clobbered the driver's entry — and the
 *     row says so in its own label, because a race row read as a contract row is
 *     how the beat's `appendBeat` rewrite survived a green suite.
 *   - {@link assertSettledBeat} removes the race: the driver's persist (which adds a
 *     `step-started`) LANDS, and only then does exactly one beat fire. With the
 *     beat as the last writer, the log the file must end on is an exact list — the
 *     bracket, the driver's event, one beat — so a beat that rewrote the log rather
 *     than appending to it fails here, at the writer that produced it.
 */

import type { CycleContext } from "../../src/work-driver-context.ts";
import type { WorkEvent } from "../../src/workflow-state-events.ts";
import type { WorkState } from "../../src/workflow-state-schema.ts";
import { appendEvent, persistCycle, readState } from "../../src/workflow-state.ts";
import type { DrivenArm } from "./verify-heartbeat-scheduler.ts";
import { beatsOfState } from "./verify-heartbeat-scheduler.ts";

/** What the case asserts, in the caller's own tally rather than a second exit code. */
type Assert = (cond: boolean, msg: string) => void;

/** The one scenario shape both cases need: a bracket already on disk, and an armed pump. */
type MidGateCase = {
  repo: string;
  issue: number;
  ctx: CycleContext;
  snapshot: WorkState;
  started: WorkEvent;
  arm: DrivenArm;
};

/**
 * Same-tick writers: the honest safety property, and nothing more.
 *
 * Which of the two queued writes landed first is NOT pinned here and cannot be:
 * `appendBeat` reads the on-disk log inside the file's own slot while
 * `persistCycle` writes the snapshot the driver handed it, so the loser of that
 * race legitimately has its entry superseded — the driver's persist is the state
 * of record. What must never happen, whichever way they land, is a file that lost
 * BOTH: a beat that rewrote the whole log would drop the driver's event, and a
 * driver write that rewrote it would drop the beat, so every outcome has to keep at
 * least one of the two. The append contract itself is {@link assertSettledBeat}.
 */
export async function assertSameTickSafety(c: MidGateCase, assert: Assert): Promise<void> {
  // A beat fires; while its write is still queued the driver persists a later
  // status, and `stop()` runs at that moment. Nothing here waits: the beat is
  // started, the driver's write is queued behind it, and the gate closes — the
  // window in which a beat that outlived `stop()` could write the gate-start
  // snapshot back over a state it had already moved on from.
  const queued = c.arm.fireOnly(1);
  const driver = persistCycle(
    c.ctx,
    appendEvent(c.snapshot, c.started, { kind: "step-started", step: "develop", at: 5_000_001 }),
  );
  c.arm.stop();
  await Promise.all([queued, driver]);
  const onDisk = await c.arm.log();
  const final = await readState(c.repo, c.issue);
  assert(
    onDisk.length >= 2 &&
      (onDisk.some((e) => e.kind === "step-started") ||
        beatsOfState({ eventLog: onDisk } as WorkState).length >= 1) &&
      onDisk[0]?.kind === "verify-started",
    `in-flight safety: neither of two same-tick writers may erase both entries (${JSON.stringify(onDisk.map((e) => e.kind))})`,
  );
  assert(
    final?.pipelineState.status === "running",
    `in-flight: a beat that outlived stop() cannot roll the file back to an older snapshot (status ${JSON.stringify(final?.pipelineState.status)})`,
  );
}

/** The kinds of one log, with the driver's step event told apart by its step. */
function kindsOf(log: readonly WorkEvent[]): string[] {
  return log.map((e) => (e.kind === "step-started" ? `step-started:${e.step}` : e.kind));
}

/** A beat the pump would have written: its own fields, so it cannot be a driver event. */
function isBeatLike(e: WorkEvent): boolean {
  const b = e as { kind: string; step?: unknown; command?: unknown; elapsedSeconds?: unknown };
  return (
    b.kind === "verify-heartbeat" &&
    b.step !== undefined &&
    b.command !== undefined &&
    b.elapsedSeconds !== undefined
  );
}

/**
 * The driver's persist lands, THEN exactly one beat fires, and the log is exact.
 *
 * `appendBeat`'s contract is to append to what is on disk inside the file's write
 * slot. With the driver's write settled first, the beat's read-modify-write is the
 * last writer, so the only log that satisfies it is the bracket, the driver's
 * mid-gate event, and the one beat — in that order, three entries, nothing else.
 */
export async function assertSettledBeat(c: MidGateCase, assert: Assert): Promise<void> {
  const driver = await persistCycle(
    c.ctx,
    appendEvent(c.snapshot, c.started, { kind: "step-started", step: "develop", at: 5_000_002 }),
  );
  await c.arm.fire();
  // ONE read of the file, so every row below judges the same bytes.
  const onDisk = await c.arm.log();
  const kinds = kindsOf(onDisk);
  const kindsJson = JSON.stringify(kinds);
  const beats = onDisk.filter(isBeatLike);
  assert(
    kindsOf(driver.eventLog).join() === "verify-started,step-started:develop",
    `settled: the driver's persist landed on its own before the beat (${JSON.stringify(kindsOf(driver.eventLog))})`,
  );
  assert(
    kinds.join() === "verify-started,step-started:develop,verify-heartbeat",
    `settled beat: the file holds verify-started, step-started and exactly one beat, in that order (${kindsJson})`,
  );
  assert(
    onDisk.length === 3,
    `settled beat: and nothing else — no clobbered entry, no duplicate (${onDisk.length} entries)`,
  );
  assert(
    kinds.slice(0, 2).join() === "verify-started,step-started:develop",
    `settled beat: what the driver persisted before the beat is still there — the beat appended, it did not rewrite (${kindsJson})`,
  );
  assert(
    onDisk.filter((e) => e.kind === "verify-started").length === 1 && beats.length === 1,
    `settled beat: one bracket and one beat, so the beat cannot stand in for a lost driver entry (${kindsJson})`,
  );
}
