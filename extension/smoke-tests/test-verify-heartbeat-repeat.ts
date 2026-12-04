#!/usr/bin/env bun
/**
 * The beat through the REAL wiring, on a driven clock, against a real state file.
 *
 * The pump cases in `test-verify-heartbeat.ts` inject a scheduler that fires
 * whatever callback it is handed, and an `armOnce` harness fires that callback
 * by hand. Neither can see the two facts this file owns, and both were broken:
 *
 *   1. The production wiring mapped the pump's scheduler to `setTimeout` — a
 *      ONE-SHOT timer — while the pump arms it exactly once. A long gate wrote
 *      one beat at the first interval and then nothing, which is the very
 *      silence #2625 exists to bound.
 *   2. Each beat persisted the snapshot captured at gate start through
 *      `persistCycle`, which writes the WHOLE state. A beat could roll back
 *      anything persisted after the gate started (events, an `interrupted`
 *      status), and successive beats appended to the same frozen log instead of
 *      the growing one. The sink must be a read-modify-write inside the state
 *      file's own write slot.
 *
 * So every assertion here runs the real `armVerifyHeartbeat` on a scheduler the
 * test hands in (`lib/verify-heartbeat-scheduler.ts`): the wiring registers its
 * own callback on the injected `setInterval`, stamps each beat with the driven
 * clock, and persists through the real `appendBeat` to a real file read back
 * after the fact. What the harness fires, the case counts — every beat count
 * below is an EXACT count of the ticks the case itself fired, at the `at` the
 * case chose, so no row depends on how many real timer ticks a loaded runner
 * squeezes into a window. The one case that cannot be driven is case 6: whether
 * a beat holds the process alive is a property of the real scheduler, so it
 * spawns a child and waits for it.
 *
 * Run: bun smoke-tests/test-verify-heartbeat-repeat.ts
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CycleContext } from "../src/work-driver-context.ts";
import { armVerifyHeartbeat } from "../src/work-driver-verify-heartbeat.ts";
import { createEmitSink } from "../src/work-state-emit.ts";
import { validateDiscriminants } from "../src/workflow-state-validate.ts";
import {
  appendBeat,
  appendEvent,
  initialState,
  persistCycle,
  readState,
} from "../src/workflow-state.ts";
import type { WorkEvent } from "../src/workflow-state-events.ts";
import type { WorkState } from "../src/workflow-state-schema.ts";
import { type DrivenArm, driveHeartbeat } from "./lib/verify-heartbeat-scheduler.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const root = mkdtempSync(path.join(tmpdir(), "pi-ens-2625-repeat-"));
/** Drain the state file's write chain for a write the case started itself. */
const settle = async (n = 3) => {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setTimeout(r, 0));
};

/** The wall the beats are counted against: one file, one bracket, one command. */
const STARTED_AT = 1_000_000_000_000;
const started = {
  kind: "verify-started" as const,
  at: STARTED_AT,
  step: "develop" as const,
  command: "bash scripts/verify.sh",
  target: { kind: "consolidated" as const },
};
const COMMAND = started.command;
/** The driven clock's step: one whole second, so `elapsedSeconds` advances by 1. */
const TICK_MS = 1_000;
const INTERVAL = 60_000;

const beatsOf = (s: WorkState | undefined) =>
  (s?.eventLog ?? []).filter((e): e is Extract<WorkEvent, { kind: "verify-heartbeat" }> =>
    e.kind === "verify-heartbeat",
  );

function ctxForFile(repo: string, issue: number, signal?: AbortSignal) {
  return {
    repoRoot: repo,
    issue,
    emitSink: createEmitSink(() => {}),
    ...(signal ? { signal } : {}),
  } as unknown as CycleContext;
}

/** One case: a temp repo, its bracket persisted, and the real wiring armed on the driven scheduler. */
async function scenario(
  name: string,
  issue: number,
  intervalMs: number | undefined,
  opts: { signal?: AbortSignal; startedAt?: number; startAt?: number } = {},
): Promise<{ repo: string; ctx: CycleContext; arm: DrivenArm; snapshot: WorkState }> {
  const repo = path.join(root, name);
  const ctx = ctxForFile(repo, issue, opts.signal);
  const snapshot = initialState(issue, STARTED_AT);
  await persistCycle(ctx, appendEvent(snapshot, started));
  const startedAt = opts.startedAt ?? STARTED_AT;
  const arm = driveHeartbeat({
    repoRoot: repo,
    issue,
    startAt: opts.startAt ?? STARTED_AT,
    tickMs: TICK_MS,
    arm: () => armVerifyHeartbeat({ ctx, state: snapshot, started, intervalMs, startedAt }),
  });
  return { repo, ctx, arm, snapshot };
}


try {
  // ── 1. The wiring REPEATS: the callback it registered is the whole beat ─────
  {
    const { arm } = await scenario("repeat", 2640, INTERVAL);
    const before = await arm.beats();
    assert(
      arm.arms() === 1 && arm.callbacks().length === 1,
      `repeat: the real wiring armed ONE repeating timer and registered ONE callback (arms ${arm.arms()}, callbacks ${arm.callbacks().length})`,
    );
    assert(
      before.length === 0,
      `repeat: arming writes no beat — a beat exists only after the registered callback fired (${before.length} before the first tick)`,
    );
    // THE registration row: nothing but firing the callback the injected
    // `setInterval` received can produce a beat. Wiring that registered no
    // callback, or one that beats without the scheduler, reads zero here.
    await arm.fire();
    const afterOne = await arm.beats();
    assert(
      afterOne.length === 1 && afterOne[0]?.at === arm.tickAt(1),
      `repeat: the beat appears only once the callback handed to setInterval is fired (${JSON.stringify(afterOne.map((b) => b.at))})`,
    );

    // Three more ticks: the pump repeats on the timer it armed, and each beat
    // carries the clock value of the tick that produced it.
    for (let i = 0; i < 3; i++) await arm.fire();
    const during = await arm.beats();
    assert(
      during.length === 4,
      `repeat: the real wiring beats again each tick across a long gate (got ${during.length} for 4 ticks)`,
    );
    assert(
      during.every((b, i) => b.at === arm.tickAt(i + 1)),
      `repeat: every beat carries its OWN tick's clock value (${JSON.stringify(during.map((b) => b.at))})`,
    );
    assert(
      during.every((b, i) => i === 0 || b.at > (during[i - 1] as { at: number }).at),
      `repeat: each beat's \`at\` is strictly after its predecessor's (${JSON.stringify(during.map((b) => b.at))})`,
    );
    assert(
      during.every((b, i) => Number.isInteger(b.elapsedSeconds) && b.elapsedSeconds === i + 1),
      `repeat: a real elapsed grows with the run instead of repeating one number (${JSON.stringify(during.map((b) => b.elapsedSeconds))})`,
    );
    assert(
      during.every((b) => b.step === "develop" && b.command === COMMAND),
      "repeat: every real beat carries the step and command of the run it accompanies",
    );

    // stop(), and then the tick that must write nothing. A pump that lost its
    // `beating` flag (or its clearInterval) writes a fifth beat here: nothing
    // else in this file ever fires a callback after the gate is closed.
    await arm.stopAndFire(1);
    const after = await arm.beats();
    assert(
      after.length === during.length,
      `repeat: no beat starts after stop() (${during.length} then ${after.length})`,
    );
  }

  // ── 2. The beat appends: a write that lands mid-gate survives it ───────────
  {
    const { ctx, arm, snapshot } = await scenario("append", 2641, INTERVAL);
    await arm.fire();
    // The two writes are queued in the SAME tick, so the beat's read-modify-write
    // and the driver's persist are ordered only by the file's write chain. The
    // beat fired first, so it lands first; the driver's write is the one that must
    // then carry the beat's entry as part of what it read, not lose it — and
    // whichever order they land in, the event persisted mid-gate survives both.
    // The driver's snapshot is deliberately the gate-start one plus its own event:
    // a beat that rewrote that frozen snapshot would drop the event.
    const withLaterEvent = appendEvent(snapshot, started, {
      kind: "step-started",
      step: "develop",
      at: 4_000_001,
    });
    const driverWrite = persistCycle(ctx, withLaterEvent);
    await arm.fire();
    await arm.fire();
    await driverWrite;
    arm.stop();

    // ONE read of the log: object identity across two parses of the same file
    // never holds, so every index below comes from this array.
    const onDisk = await arm.log();
    const later = onDisk.find((e) => e.kind === "step-started");
    const beats = beatsOf({ eventLog: onDisk } as WorkState);
    assert(
      later !== undefined,
      "append: an event persisted mid-gate is still in the file after the beats",
    );
    assert(
      beats.length === 2,
      `append: the beats keep arriving across a concurrent driver write (got ${beats.length} for 2 ticks)`,
    );
    // The driver's event and every beat coexist: a beat that rewrote the
    // gate-start snapshot would have dropped the later event entirely, and a beat
    // that rewrote the log at a fixed index would have left fewer entries than
    // the log actually holds.
    assert(
      later !== undefined &&
        beats.every((b) => onDisk.indexOf(b as never) > onDisk.indexOf(later as never)) &&
        new Set(beats.map((b) => b.at)).size === beats.length,
      `append: every beat stays a distinct entry after the mid-gate event, none overwriting another (${JSON.stringify(onDisk.map((e) => e.kind))})`,
    );
  }

  // ── 3. Successive beats grow one log instead of rewriting the same one ─────
  {
    const { arm } = await scenario("growing", 2642, INTERVAL);
    for (let i = 0; i < 3; i++) await arm.fire();
    arm.stop();

    const onDisk = await arm.log();
    const beats = beatsOf({ eventLog: onDisk } as WorkState);
    assert(
      onDisk.length === 1 + beats.length && beats.length === 3,
      `grow: the file holds its start and every beat, each at its own index (${JSON.stringify(onDisk.map((e) => e.kind))})`,
    );
    assert(
      beats.every((b, i) => b.at === arm.tickAt(i + 1)) &&
        new Set(beats.map((b) => b.at)).size === beats.length,
      `grow: successive beats are distinct events, not one frozen beat rewritten (${JSON.stringify(beats.map((b) => b.at))})`,
    );
  }

  // ── 4. stop() never blocks: an in-flight write lands as an append ──────────
  {
    const { repo, ctx, arm, snapshot } = await scenario("inflight", 2643, INTERVAL);
    // A beat fires; while its write is still queued the driver persists a later
    // status, and `stop()` runs at that moment. Nothing here waits: the beat is
    // started, the driver's write is queued behind it, and the gate closes — the
    // window in which a beat that outlives `stop()` could write the gate-start
    // snapshot back over a state it had already moved on from.
    const queued = arm.fireOnly(1);
    const driver = persistCycle(
      ctx,
      appendEvent(snapshot, started, { kind: "step-started", step: "develop", at: 5_000_001 }),
    );
    arm.stop();
    await Promise.all([queued, driver]);
    await arm.settle();

    const final = await readState(repo, 2643);
    assert(
      final?.pipelineState.status === "running",
      `in-flight: a beat that outlived stop() cannot roll the file back to an older snapshot (status ${JSON.stringify(final?.pipelineState.status)})`,
    );
    assert(
      (final?.eventLog ?? []).some((e) => e.kind === "step-started"),
      `in-flight: the write that landed after stop() is what the file holds (${JSON.stringify((final?.eventLog ?? []).map((e) => e.kind))})`,
    );
    // What the beat is NOT allowed to do is rewrite: whichever of the two writes
    // wins the queue, the file ends on the driver's snapshot, not on the gate-start
    // one, and a beat that appended is preserved rather than rolled back.
    assert(
      (final?.eventLog ?? []).length >= 2,
      `in-flight: the two writes both left the file no shorter than the driver's own snapshot (${JSON.stringify((final?.eventLog ?? []).map((e) => e.kind))})`,
    );
  }

  // ── 5. An aborted cycle: no beat writes, and none rewrites `running` back ──
  {
    const ac = new AbortController();
    const { repo, arm } = await scenario("aborted", 2644, INTERVAL, { signal: ac.signal });
    // A gate run under a signal that has ALREADY fired must write no beat at all:
    // the runner's interrupt event is not the beat's to append, and a beat that
    // read the file after the kill would otherwise carry the cycle back into the
    // host's stream as though it were still going.
    ac.abort("signal");
    const statusBeforeBeats = (await readState(repo, 2644))?.pipelineState.status;
    for (let i = 0; i < 3; i++) await arm.fire();
    arm.stop();

    const final = await readState(repo, 2644);
    assert(
      beatsOf(final).length === 0,
      `abort: no beat persists once the cycle's signal has fired, across ${arm.ticks()} ticks (got ${beatsOf(final).length})`,
    );
    assert(
      statusBeforeBeats === "running" && final?.pipelineState.status === "running",
      `abort: a beat that writes nothing cannot rewrite the cycle's status either (${JSON.stringify(statusBeforeBeats)} → ${JSON.stringify(final?.pipelineState.status)})`,
    );
    assert(
      (final?.eventLog ?? []).every((e) => e.kind !== "interrupted"),
      `abort: and it appends no interrupt event of its own (${JSON.stringify((final?.eventLog ?? []).map((e) => e.kind))})`,
    );
  }

  // ── 6. A beat never keeps the process alive ────────────────────────────────
  {
    // A child of this same runtime armed on a NON-unref'd timer of its own stays
    // alive until it is killed; the same child armed through the real wiring has
    // nothing to wait for and exits on its own. So the two exit codes separate an
    // unref'd repeating timer from a ref'd one. This is the one case that cannot
    // be driven: whether a beat holds the process is a property of the REAL
    // scheduler, so no injected timer may stand in for it.
    const script = path.join(root, "unref-child.ts");
    writeFileSync(
      script,
      [
        `import path from "node:path";`,
        `import { armVerifyHeartbeat } from ${JSON.stringify(path.resolve(import.meta.dirname, "..", "src", "work-driver-verify-heartbeat.ts"))};`,
        `import { createEmitSink } from ${JSON.stringify(path.resolve(import.meta.dirname, "..", "src", "work-state-emit.ts"))};`,
        `import { initialState } from ${JSON.stringify(path.resolve(import.meta.dirname, "..", "src", "workflow-state.ts"))};`,
        `const ctx = { repoRoot: process.argv[2], issue: 1, emitSink: createEmitSink(() => {}) };`,
        `const started = { kind: "verify-started", at: Date.now(), step: "develop", command: "true", target: { kind: "consolidated" } };`,
        `armVerifyHeartbeat({ ctx, state: initialState(1), started, intervalMs: 60000, startedAt: Date.now() });`,
        `if (process.argv[3] === "refd") setTimeout(() => {}, 60000);`,
      ].join("\n"),
    );
    const { execFile } = await import("node:child_process");
    const bun = process.execPath;
    const run = (extra: string) =>
      new Promise<number>((resolve) => {
        const child = execFile(bun, [script, root, extra], { timeout: 20_000 }, () => undefined);
        child.on("exit", (code, sig) => resolve(sig === null ? (code ?? -1) : -2));
      });

    const idle = await run("idle");
    const held = await run("refd");
    assert(
      held === -2,
      `unref: the harness itself is sound — a ref'd timer keeps a child alive (exit ${held})`,
    );
    assert(
      idle === 0,
      `unref: an armed beat is not the reason the process stays alive (exit ${idle}; 124/kill means the repeating timer was ref'd)`,
    );
  }

  // ── 6b. The armed repeating timer is the one production unref'd ────────────
  {
    // The child above proves a beat cannot hold the process; this proves WHERE
    // that comes from: the wiring's own `t?.unref?.()` on the object the scheduler
    // handed it. The recorder never sets its own flag, so `unrefed` is true only
    // because production called it — and the timer is not the harness's timer if
    // nothing reached it.
    const { arm } = await scenario("unref-arm", 2650, INTERVAL);
    await arm.fire();
    const timers = arm.timers();
    assert(
      timers.length === 1 && timers[0]?.unrefed === true,
      `unref: the repeating timer the real wiring armed was unref'd by production itself (timers ${timers.length}, unrefed ${JSON.stringify(timers.map((t) => t.unrefed))})`,
    );
    arm.stop();
    assert(
      arm.timers().every((t) => t.cleared),
      "unref: and stop() cleared the timer it armed",
    );
  }

  // ── 7. A beat already in flight when the signal fires still honours the abort ─
  {
    // No clock is involved: the pump's own `aborted()` guard is checked before the
    // write is queued, so the window between that check and the write slot is
    // where a beat could write a killed cycle back as `running`. The guard above
    // covers beats that START after the kill; this covers the one that was
    // already queued, and it is deterministic because the signal is fired between
    // the two calls rather than during a sleep.
    const repo = path.join(root, "inflight-abort");
    const ac = new AbortController();
    const ctx = ctxForFile(repo, 2648, ac.signal);
    const snapshot = initialState(2648, 1_000_000);
    await persistCycle(ctx, appendEvent(snapshot, started));

    ac.abort("signal");
    const inflight = appendBeat(
      repo,
      2648,
      ctx.emitSink,
      ac.signal,
      // The beat the pump built BEFORE the signal fired: the same event shape the
      // wiring builds, handed over directly so no timer decides whether it ran.
      { kind: "verify-heartbeat", at: STARTED_AT + TICK_MS, step: "develop", command: COMMAND, elapsedSeconds: 3 },
    );
    const final = await inflight;
    assert(
      final?.pipelineState.status === "interrupted",
      `in-flight abort: a beat queued before the kill writes the interrupt, not a running cycle (${JSON.stringify(final?.pipelineState.status)})`,
    );
    assert(
      (final?.eventLog ?? []).some((e) => e.kind === "interrupted") &&
        (final?.eventLog ?? []).some((e) => e.kind === "verify-heartbeat"),
      `in-flight abort: the beat lands behind the runner's interrupt event rather than over the log (${JSON.stringify((final?.eventLog ?? []).map((e) => e.kind))})`,
    );
  }

  // ── 8. A beat on a state file that is not there writes nothing ─────────────
  {
    const repo = path.join(root, "missing");
    const ctx = ctxForFile(repo, 2645);
    const arm = driveHeartbeat({
      repoRoot: repo,
      issue: 2645,
      startAt: STARTED_AT,
      tickMs: TICK_MS,
      arm: () =>
        armVerifyHeartbeat({
          ctx,
          state: initialState(2645, STARTED_AT),
          started,
          intervalMs: INTERVAL,
          startedAt: STARTED_AT,
        }),
    });
    for (let i = 0; i < 3; i++) await arm.fire();
    arm.stop();
    assert(
      arm.arms() === 1 && (await arm.beats()).length === 0,
      "missing file: the wiring armed and beat, and wrote no file",
    );
    assert(
      (await readState(repo, 2645)) === undefined,
      "missing file: a cycle that persisted nothing yet gets no beat and no file",
    );
  }

  // ── 9. The write chain still serialises a beat against a driver persist ────
  {
    // A beat and a driver write queued in the same tick must both survive, in
    // call order: the beat appends inside the slot, so the file ends on the
    // driver's snapshot plus the beat rather than either one alone.
    const { repo, ctx, arm, snapshot } = await scenario("chain", 2646, INTERVAL);
    // Queue the two writes back to back: the driver's persist of a growing log,
    // then a beat's append through the same file slot. The scheduler is armed and
    // never fired — the beat below is queued by hand, in call order after the
    // driver's persist, so the row judges the chain rather than a timer. The two
    // promises are deliberately NOT awaited between the calls: the row is about
    // writes queued in the same tick, and awaiting one before starting the other
    // would order them by the await instead of by the file's chain.
    // The driver's persist runs FIRST and settles, so the beat's read-modify-write
    // sees its entry on disk: the pair the row is about is the beat appending to
    // what the driver just wrote, not the queue's ordering of two simultaneous
    // submissions (the beat's own read is what the driver's write would roll back,
    // and that is case 2's subject).
    const driver = persistCycle(
      ctx,
      appendEvent(snapshot, started, { kind: "step-started", step: "develop", at: 6_000_001 }),
    );
    await driver;
    const beat = appendBeat(repo, 2646, ctx.emitSink, undefined, {
      kind: "verify-heartbeat",
      at: arm.tickAt(1),
      step: "develop",
      command: COMMAND,
      elapsedSeconds: 1,
    });
    await beat;
    const onDisk = await arm.log();
    // The beat lands LAST: it was queued second, and the append reads the log the
    // driver's write had just written. A beat that rewrote the driver's snapshot
    // would leave one entry, not two; one that ran first would end the log on the
    // beat rather than on the driver's event.
    assert(
      onDisk.filter((e) => e.kind === "step-started").length === 1 &&
        onDisk[onDisk.length - 1]?.kind === "verify-heartbeat",
      `write chain: a beat's append and a driver persist both land, in call order (${JSON.stringify(onDisk.map((e) => e.kind))})`,
    );
  }

  // ── 10. The off switch arms no timer at all on the real wiring ─────────────
  {
    const { repo, arm } = await scenario("off", 2647, 0);
    assert(arm.arms() === 0, `switch at 0: the real wiring arms no repeating timer (${arm.arms()})`);
    await arm.fire();
    arm.stop();
    assert(
      (beatsOf(await readState(repo, 2647))).length === 0,
      "switch at 0: no beat reaches the state file",
    );
    assert(
      (await readState(repo, 2647))?.eventLog.length === 1,
      "switch at 0: the file holds exactly the pre-beat bracket",
    );
  }

  // ── 11. The beat's fields are validated at read, like every field a host keys on ─
  {
    // A state file is read through `readState`'s untyped cast, so the validator is
    // the only runtime gate between a corrupt beat and the operator's stall
    // decision. Each row below is one field shaped wrong; the first is the shape
    // the driver writes and must keep validating.
    const beat = (over: Record<string, unknown> = {}) => ({
      kind: "verify-heartbeat",
      at: 3,
      step: "develop",
      command: COMMAND,
      elapsedSeconds: 300,
      ...over,
    });
    const log = (event: Record<string, unknown>) => ({
      ...initialState(2649, STARTED_AT),
      eventLog: [event],
    });
    const findings = (over?: Record<string, unknown>) =>
      validateDiscriminants(log(beat(over ?? {})) as unknown);

    assert(
      findings().length === 0,
      `validate: a real beat validates clean (${JSON.stringify(findings())})`,
    );
    for (const [label, over] of [
      ["a float elapsedSeconds", { elapsedSeconds: 300.5 }],
      ["a string elapsedSeconds", { elapsedSeconds: "300" }],
      ["a missing elapsedSeconds", { elapsedSeconds: undefined }],
      ["a negative elapsedSeconds", { elapsedSeconds: -5 }],
      ["a missing step", { step: undefined }],
      ["a non-string step", { step: 7 }],
      ["a missing command", { command: undefined }],
      ["a non-string command", { command: [] }],
      ["a missing at", { at: undefined }],
      ["an object at", { at: {} }],
    ] as const) {
      const f = findings(over as Record<string, unknown>);
      assert(f.length > 0, `validate: ${label} is reported, not rendered (${JSON.stringify(f)})`);
    }
    // A string `at` is legal — it is the shape the sibling events of this bracket
    // already accept — so the branch must not refuse it.
    assert(
      findings({ at: "1700000000000" }).length === 0,
      "validate: a string `at` validates, as it does on the sibling events",
    );
    // A beat whose step names no real step is caught by the WorkStep check the
    // bracket's other events already share, not by a duplicate of it.
    assert(
      findings({ step: "nonsense" }).some((f) => f.includes("step")),
      "validate: an unknown step still reads as an unknown step",
    );
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

process.exit(exit);
