#!/usr/bin/env bun
/**
 * `rpc-oneshot-child` — the line rule and the run: write the ONE prompt, hold stdin
 * open, end it on the first `agent_end`, and hand back what a failure is made of.
 *
 * The defect is that pi's rpc mode exits on stdin's end (`onInputEnd` -> shutdown)
 * without waiting for the prompt it started with `void`, so a parent that ends stdin
 * right after writing its one command kills its child before the first model turn and
 * records a no-answer. `spawn.ts` never had this bug because it closes stdin on
 * `agent_end`; these three one-shot children had it, and all three now go through this
 * module.
 *
 * Rows:
 *   (1) the pump ends stdin on the FIRST final `agent_end`, and on nothing else
 *   (2) a stdout that ends without any `agent_end` still gets its stdin closed, so the
 *       child's own EOF shutdown ends it rather than the bound
 *   (3) the run keeps stdout, the redacted bounded stderr tail and the exit status, and
 *       writes the prompt BEFORE it awaits the settle
 *   (4) the bound is the backstop: a child that never answers is still ended, and the
 *       run reports the timeout without claiming an exit the child never gave
 *   (5) a child that never started carries its spawn error and no status
 *   (6) a long turn: an `agent_end` of 8 MB, which carries every message, still ends its child
 *
 * The pump is driven with `PassThrough` streams, so these rows are about the line rule
 * and the run, not about a process. The bytes the pump RETAINS past the stdout cap —
 * the ring's bound, its chunk granularity, the line buffer's bound, and the two
 * unreadable cases — are `test-rpc-oneshot-child-stdout-bounds.ts`, which drives the
 * same pump with the volume fixtures in `lib/rpc-oneshot-volume.ts`. The three callers'
 * own suites (`test-adversarial-verdict-reask-child-rpc.ts`,
 * `test-work-driver-explore-reask-child-rpc.ts`,
 * `test-developer-session-continuation-rpc.ts`) drive the real caller function against
 * a stub child that exits on stdin's EOF the way pi 1.4.0 does.
 */

import {
  type OneShotChildRun,
  attachAgentEndStdinClose,
  isFinalAgentEndLine,
  runOneShotChild,
} from "../src/rpc-oneshot-child.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { agentEnd, drain, fakeChild } from "./lib/rpc-oneshot-child-fixture.ts";

const { assert, failures } = makeAssert();

// ── (1) THE LINE RULE ────────────────────────────────────────────────────────
{
  assert(isFinalAgentEndLine(agentEnd("done")) === true, "(1) an agent_end is an answer");
  assert(
    isFinalAgentEndLine(`${JSON.stringify({ type: "agent_end", willRetry: true })}`) === false,
    "(1) an agent_end stamped willRetry is NOT: pi is about to continue the turn itself, and closing stdin there kills the retry",
  );
  assert(
    isFinalAgentEndLine(JSON.stringify({ type: "message_end" })) === false,
    "(1) a message_end is not an answer",
  );
  assert(isFinalAgentEndLine("not json") === false, "(1) a non-JSON line is not an answer");
  assert(isFinalAgentEndLine("") === false, "(1) an empty line is not an answer");

  const c = fakeChild();
  const pump = attachAgentEndStdinClose(c.child);
  c.out.write(`${JSON.stringify({ type: "message_end" })}\n`);
  assert(pump.answered() === false, "(1) nothing closed stdin on a message_end");
  c.out.write(`${agentEnd("first")}\n`);
  assert(pump.answered() === true, "(1) the first agent_end closed stdin");
  const first = pump.rawStdout();
  c.out.write(`${agentEnd("second")}\n`);
  assert(
    pump.rawStdout() !== first && pump.rawStdout().includes("second"),
    "(1) and the stream keeps flowing after the close — the LAST agent_end is the reader's answer, not the first",
  );
  assert(c.stdinWrites.length === 0, "(1) the pump writes nothing to stdin itself");
}

// ── (2) A CHILD THAT CLOSES ITS STDOUT WITHOUT ANSWERING ────────────────────
{
  // A child whose stdout ends without a final `agent_end` has said all it is going
  // to say. The pump does NOT pretend it answered (that flag is the caller's "the
  // reply arrived" fact), but the child's write end is closed so its own stdin-EOF
  // shutdown ends it rather than the caller's bound.
  const c = fakeChild();
  const pump = attachAgentEndStdinClose(c.child);
  c.out.write("some prose with no newline at all");
  assert(pump.answered() === false, "(2) prose that is not an agent_end does not close stdin");
  c.out.end();
  await drain();
  assert(
    pump.answered() === false && c.stdinEnded() === false,
    "(2) stdout's end alone is not an answer and does not close stdin — a silent child stays the bound's job",
  );
  const c4 = fakeChild();
  const run4 = runOneShotChild(c4.child, "p", async () => ({ timedOut: false }));
  c4.out.write("prose with no agent_end");
  c4.out.end();
  const silent4 = await run4;
  // The bytes are kept for the caller's own reader to judge; what the close must
  // not do is make a silent stream look like a reply. `continuationReplyText` /
  // `reaskReplyText` answer "" for these bytes, which is the arm each caller turns
  // into `no-answer`.
  assert(
    silent4.rawStdout === "prose with no agent_end",
    `(2) a stream with no agent_end is handed to the reader as-is and answered as no-answer there (${JSON.stringify(silent4.rawStdout)})`,
  );
  const c3 = fakeChild();
  const run3 = runOneShotChild(c3.child, "p", async () => ({ timedOut: false }));
  c3.out.write("prose only");
  c3.out.end();
  c3.emitExit({ exitCode: 1 });
  const silent = await run3;
  assert(
    c3.stdinEnded() === true && silent.rawStdout.includes("prose only"),
    "(2) the run closes a silent child's stdin on its exit, so its own EOF shutdown ends it instead of the caller's bound",
  );

  const c2 = fakeChild();
  const pump2 = attachAgentEndStdinClose(c2.child);
  // The unflushed-final-line case: an agent_end with no trailing newline.
  c2.out.write(agentEnd("tail without newline"));
  assert(pump2.answered() === false, "(2) precondition: no newline seen yet");
  c2.out.end();
  await drain();
  assert(
    pump2.answered() === true,
    "(2) a final agent_end with no trailing newline still counts — a child can write it and exit in one flush",
  );
}

// ── (3) WHAT THE RUN HANDS BACK ──────────────────────────────────────────────
{
  const c = fakeChild();
  let settle: () => void = () => undefined;
  const pending = new Promise<{ timedOut: boolean }>((resolve) => {
    settle = () => resolve({ timedOut: false });
  });
  const running = runOneShotChild(c.child, "the one prompt", () => pending);
  // The write is the first thing the run does, before it waits for anything.
  assert(
    c.stdinWrites.join("") === `${JSON.stringify({ type: "prompt", message: "the one prompt" })}\n`,
    `(3) the prompt was written before the settle resolved (${JSON.stringify(c.stdinWrites)})`,
  );
  assert(c.stdinEnded() === false, "(3) and stdin was NOT ended at the write");
  c.out.write(`${agentEnd("the answer")}\n`);
  assert(c.stdinEnded() === true, "(3) the agent_end is what closed stdin");
  c.err.write("provider returned 503\n");
  c.emitExit({ exitCode: 0 });
  settle();
  const run: OneShotChildRun = await running;
  assert(
    run.rawStdout.includes("the answer") && run.timedOut === false,
    `(3) the run carries the child's own stream (${JSON.stringify(run).slice(0, 120)})`,
  );
  assert(
    run.stderrTail === "provider returned 503",
    `(3) and the stderr the child printed (${JSON.stringify(run.stderrTail)})`,
  );
  assert(
    run.exit?.exitCode === 0 && run.exit.signal === undefined,
    `(3) and the exit status the child reported (${JSON.stringify(run.exit)})`,
  );
}

// ── (4) THE BOUND IS THE BACKSTOP ───────────────────────────────────────────
{
  const c = fakeChild();
  let settle: () => void = () => undefined;
  const pending = new Promise<{ timedOut: boolean }>((resolve) => {
    settle = () => resolve({ timedOut: true });
  });
  const running = runOneShotChild(c.child, "prompt", () => pending);
  // The child never answers; the caller's bound fires and its kill lands, which
  // is what makes the settle resolve. A killed child's own status is not claimed.
  c.emitExit({ exitCode: null, signal: "SIGTERM" });
  settle();
  const run = await running;
  assert(run.timedOut === true, "(4) the run reports the bound, not a clean exit");
  assert(
    run.exit === undefined,
    `(4) and it names no exit status a killed child never reported (${JSON.stringify(run.exit)})`,
  );
  assert(run.spawnError === undefined, "(4) a killed child is not a spawn failure");
}

// ── (5) A SPAWN ERROR IS A REASON, AND AN EMPTY CHILD IS NOT AN ANSWER ─────
{
  const c = fakeChild();
  const runP = runOneShotChild(c.child, "prompt", async () => ({ timedOut: false }));
  // The `error` a never-started child emits, emitted AFTER the run attached its
  // listeners — which is the order Node gives it: the spawn happens, then the
  // error lands on a later tick.
  c.emitError("ENOENT");
  const run = await runP;
  assert(
    run.spawnError === "ENOENT" && run.rawStdout === "" && run.exit === undefined,
    `(5) a child that never started carries its reason, no reply and no status (${JSON.stringify(run)})`,
  );
  assert(
    run.stderrTail === undefined && run.exit === undefined,
    `(5) and a silent child's row carries no empty stderr and no status nobody reported (${JSON.stringify(run)})`,
  );
}

// ── (6) A LONG TURN'S ANSWER: ITS `agent_end` CARRIES EVERY MESSAGE ─────────
{
  const c = fakeChild();
  const pump = attachAgentEndStdinClose(c.child);
  const line = Buffer.from(`${agentEnd("read ".repeat(1_600_000))}\n`, "utf8");
  for (let at = 0; at < line.length; at += 65_536) c.out.write(line.subarray(at, at + 65_536));
  await drain();
  assert(
    pump.answered() && c.stdinEnded() && pump.rawStdout().length === line.length,
    `(6) an answer line of ${String(line.length)} bytes ends its child and is kept whole`,
  );
}

// ── (7) EXIT CAN ARRIVE BEFORE THE LAST STDOUT CHUNK ─────────────────────
{
  const c = fakeChild();
  // A real ChildProcess has its exit status on the handle when this event lands.
  Object.assign(c.child, { exitCode: 0 });
  const running = runOneShotChild(c.child, "prompt", async () => ({ timedOut: false }));
  c.emitExit({ exitCode: 0 });
  setImmediate(() => {
    c.out.write(`${agentEnd("late answer")}\n`);
    c.out.end();
  });
  const run = await running;
  assert(
    run.rawStdout.includes("late answer"),
    `(7) the run waits for stdout after exit instead of returning an empty reply (${JSON.stringify(run.rawStdout)})`,
  );
}

// ── (8) SILENCE SUPERVISION IS PRESENT EVEN WITHOUT A WALL CLOCK ───────────
{
  const realNow = Date.now;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  let now = 0;
  let tick: (() => void) | undefined;
  let resolveSettle: ((value: { timedOut: boolean }) => void) | undefined;
  try {
    Date.now = () => now;
    globalThis.setInterval = ((fn: () => void) => {
      tick = fn;
      return { unref: () => undefined } as unknown as NodeJS.Timeout;
    }) as typeof setInterval;
    globalThis.clearInterval = (() => undefined) as typeof clearInterval;
    const c = fakeChild();
    const pending = new Promise<{ timedOut: boolean }>((resolve) => {
      resolveSettle = resolve;
    });
    const running = runOneShotChild(c.child, "prompt", () => pending);
    assert(tick !== undefined, "(8) the one-shot run arms the silence poll without a wall bound");
    now = 31 * 60_000;
    tick?.();
    c.emitExit({ exitCode: null, signal: "SIGTERM" });
    resolveSettle?.({ timedOut: false });
    const run = await running;
    assert(
      run.timedOut === true && run.inactivityKilled === true,
      `(8) a silent child is ended by silence supervision, not left to its optional bound (${JSON.stringify(run)})`,
    );
  } finally {
    resolveSettle?.({ timedOut: false });
    Date.now = realNow;
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
  }
}

console.log(
  `\nrpc oneshot child ${failures() === 0 ? "green" : "RED"} (${String(failures())} failing)`,
);
process.exit(failures());
