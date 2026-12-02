#!/usr/bin/env bun
/**
 * `rpc-oneshot-child` — the parent half of one rpc prompt: write it, hold stdin
 * open, end it on the first `agent_end`, and keep what a failure is made of.
 *
 * The defect is that pi's rpc mode exits on stdin's end (`onInputEnd` ->
 * shutdown) without waiting for the prompt it started with `void`, so a parent
 * that ends stdin right after writing its one command kills its child before the
 * first model turn and records a no-answer. `spawn.ts` never had this bug because
 * it closes stdin on `agent_end`; these three one-shot children had it, and all
 * three now go through this module.
 *
 * Rows:
 *   (1) the pump ends stdin on the FIRST final `agent_end`, and on nothing else
 *   (2) a stdout that ends without any `agent_end` still gets its stdin closed, so
 *       the child's own EOF shutdown ends it rather than the bound
 *   (3) the run keeps stdout, the redacted bounded stderr tail and the exit status
 *   (4) the bound is the backstop: a child that never answers is still ended, and
 *       the run reports the timeout without claiming an exit the child never gave
 *   (5) the write happens BEFORE the settle is awaited, so a caller that kills on
 *       the first tick still had its prompt delivered
 *
 * The pump is driven with `PassThrough` streams, so these rows are about the line
 * rule and the bytes, not about a process. The three callers' own suites
 * (`test-adversarial-verdict-reask-child-rpc.ts`,
 * `test-work-driver-explore-reask-child-rpc.ts`,
 * `test-developer-session-continuation-rpc.ts`) drive the real caller function
 * against a stub child that exits on stdin's EOF the way pi 1.4.0 does.
 */

import { PassThrough } from "node:stream";
import {
  ONE_SHOT_MAX_STDOUT_BYTES,
  ONE_SHOT_STDOUT_TAIL_BYTES,
  type OneShotChildRun,
  attachAgentEndStdinClose,
  isFinalAgentEndLine,
  runOneShotChild,
} from "../src/rpc-oneshot-child.ts";
import { STDERR_TAIL_BYTES, createStderrAppend } from "../src/spawn-support.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

const agentEnd = (text: string): string =>
  JSON.stringify({
    type: "agent_end",
    messages: [{ role: "assistant", content: [{ type: "text", text }] }],
  });

/** Let every `write` above reach the pump as a `data` event. A `PassThrough` with no
 *  reader queues what is written and emits it on a later tick, so a row that asserted
 *  straight after its writes would be reading a pump that had not seen them — with a
 *  past-cap volume that gap is most of the row. One macrotask boundary per drain is
 *  enough because the writes are already queued. */
const drain = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A fake child: three `PassThrough`s plus the two events Node emits exactly once.
 *  The rows drive the real `runOneShotChild`, so the status it reports has to come
 *  from an event the way a real child gives it — not from a field on the handle. */
function fakeChild(): {
  child: import("node:child_process").ChildProcess;
  out: PassThrough;
  err: PassThrough;
  stdinWrites: string[];
  stdinEnded: () => boolean;
  /** What a real child does when it is gone: emit `exit` with its status. */
  emitExit: (status: { exitCode?: number | null; signal?: string | null }) => void;
  /** What a child that never started does: emit `error`, and never `exit`. */
  emitError: (code: string) => void;
} {
  const out = new PassThrough();
  const err = new PassThrough();
  const stdin = new PassThrough();
  const stdinWrites: string[] = [];
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  stdin.on("data", (d: Buffer) => stdinWrites.push(d.toString("utf8")));
  // `writableEnded` is what `end()` sets synchronously; the `finish` event only
  // fires once the stream has flushed, which a PassThrough with no reader does on
  // a later tick. A row that asked for the event would be timing-dependent.
  const stdinEnded = (): boolean => stdin.writableEnded === true;
  const handle = {
    stdout: out,
    stderr: err,
    stdin,
    on: (event: string, listener: (...args: unknown[]) => void) => {
      const list = listeners.get(event) ?? [];
      list.push(listener);
      listeners.set(event, list);
      return handle;
    },
  };
  const emit = (event: string, ...args: unknown[]): void => {
    for (const listener of listeners.get(event) ?? []) listener(...args);
  };
  return {
    child: handle as unknown as import("node:child_process").ChildProcess,
    out,
    err,
    stdinWrites,
    stdinEnded,
    emitExit: (status) => emit("exit", status.exitCode ?? null, status.signal ?? null),
    emitError: (code) => emit("error", Object.assign(new Error(code), { code })),
  };
}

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
  // `stream.end()` queues its `end` event on the next tick, so the pump's
  // stdout-end rule is read after a tick rather than synchronously.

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
  // The pump does not treat a silent stream as an answer and does not close on it.
  // A child whose stdout ends while its process lives on (a wedged stdout write) is
  // ended by the CALLER's bound, which is the backstop this module must not replace.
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

// ── (6) THE STDOUT CAP DRAINS, AND KEEPS A BOUNDED TAIL ────────────────────
{
  // The volume a resumed session really arrives in: many reads, not one giant
  // write — a pipe hands the parent the child's stream in ~64 KiB reads, and the
  // eviction granularity this row pins is a granularity of CHUNKS.
  const CHUNK_BYTES = 64 * 1024;
  // rpc lines, not prose: an rpc stream is newline-delimited JSON, and a line the
  // pump cannot terminate is a line it can never read.
  const chunk = (i: number): Buffer =>
    Buffer.from(
      `${JSON.stringify({ type: "message_update", seq: i, text: "x".repeat(CHUNK_BYTES - 40) })}\n`,
      "utf8",
    );
  const c = fakeChild();
  const pump = attachAgentEndStdinClose(c.child);
  const total = ONE_SHOT_MAX_STDOUT_BYTES + CHUNK_BYTES * 4;
  for (let i = 0; i * CHUNK_BYTES < total; i += 1) c.out.write(chunk(i));
  await drain();
  assert(
    pump.stdoutSize() > ONE_SHOT_MAX_STDOUT_BYTES,
    `(6) the cap is measured on every byte the child wrote, past the retained bound (${String(pump.stdoutSize())} seen)`,
  );
  assert(
    pump.rawStdout().length > 0 && pump.rawStdout().length <= ONE_SHOT_STDOUT_TAIL_BYTES,
    `(6) a stream past its cap keeps a bounded tail of the newest bytes rather than nothing or the whole stream (${String(pump.rawStdout().length)} kept of ${String(pump.stdoutSize())} seen)`,
  );
  const lastChunk = chunk(Math.ceil(total / CHUNK_BYTES) - 1).toString("utf8");
  assert(
    pump.rawStdout().endsWith(lastChunk),
    `(6) and the tail runs to the newest byte the child wrote (${JSON.stringify(pump.rawStdout().slice(0, 8))})`,
  );
  assert(
    !pump.rawStdout().includes(chunk(0).toString("utf8")),
    `(6) and the oldest chunk is the one evicted (${JSON.stringify(pump.rawStdout().slice(0, 8))})`,
  );
}

// ── (8) AN ANSWER THAT ARRIVES PAST THE CAP STILL ENDS THE CHILD ───────────
{
  // The field shape this pump exists for: a resumed session replays its tool
  // results into several rpc events each, so its stream passes the cap long before
  // the final `agent_end`. Dropping the bytes there also stopped the line scan, so
  // stdin never closed and an ANSWERED child sat to the caller's bound and was
  // billed as a timeout with nothing kept.
  const CHUNK_BYTES = 64 * 1024;
  // A stream of well-formed rpc event lines, the shape a resumed session's replay
  // actually arrives in: each chunk is its own complete line, so the pump can read
  // every byte of it and the final `agent_end` is a line of its own.
  let fillerSeq = 0;
  const fillerLine = (i: number): string =>
    `${JSON.stringify({ type: "message_update", seq: i, text: "x".repeat(CHUNK_BYTES - 40) })}\n`;
  const fillerChunk = (): Buffer => Buffer.from(fillerLine(fillerSeq++), "utf8");
  const pastCap = (): number => ONE_SHOT_MAX_STDOUT_BYTES + CHUNK_BYTES * 4;

  const c = fakeChild();
  const pump = attachAgentEndStdinClose(c.child);
  for (let seen = 0; seen < pastCap(); ) {
    c.out.write(fillerChunk());
    seen += CHUNK_BYTES;
  }
  await drain();
  assert(
    pump.stdoutSize() > ONE_SHOT_MAX_STDOUT_BYTES && pump.answered() === false,
    `(8) precondition: the stream is past the cap and nothing has answered yet (${String(pump.stdoutSize())} seen)`,
  );
  const answer = `${agentEnd("the late answer")}\n`;
  c.out.write(answer);
  await drain();
  assert(
    pump.answered() === true && c.stdinEnded() === true,
    `(8) an agent_end past the cap closes stdin — the observable pair the caller's early end rests on (answered=${String(pump.answered())}, stdinEnded=${String(c.stdinEnded())})`,
  );
  const kept = pump.rawStdout();
  assert(
    kept.length <= ONE_SHOT_STDOUT_TAIL_BYTES,
    `(8) the kept bytes never pass the tail bound (${String(kept.length)} kept of ${String(pump.stdoutSize())} seen)`,
  );
  assert(
    kept.endsWith(answer),
    `(8) the newest bytes are the ones retained, so the reader still finds the last agent_end (${JSON.stringify(kept.slice(-24))})`,
  );
  assert(
    !kept.includes(fillerLine(0).slice(0, 512)),
    `(8) the oldest chunk is the one evicted, not the newest (${JSON.stringify(kept.slice(0, 16))})`,
  );

  // The same chunk that crosses the cap can carry the answer: the pump's own line
  // buffer must survive the eviction, or the answer lands in the chunk that clears
  // the retained bytes and stdin never closes.
  const straddling = Buffer.from(
    `${fillerChunk().toString("utf8")}${agentEnd("crossed the cap")}\n`,
    "utf8",
  );
  const s = fakeChild();
  const sump = attachAgentEndStdinClose(s.child);
  for (let seen = 0; seen < ONE_SHOT_MAX_STDOUT_BYTES - straddling.length; ) {
    s.out.write(fillerChunk());
    seen += CHUNK_BYTES;
  }
  await drain();
  s.out.write(straddling);
  await drain();
  assert(
    sump.stdoutSize() > ONE_SHOT_MAX_STDOUT_BYTES &&
      sump.answered() === true &&
      s.stdinEnded() === true,
    `(8) an agent_end in the SAME chunk that crosses the cap still closes stdin (${String(sump.stdoutSize())} seen, answered=${String(sump.answered())})`,
  );

  // And the answer can be SPLIT across the chunk that crosses the cap.
  const line = `${agentEnd("split across the cap")}\n`;
  const head = Buffer.from(line.slice(0, 40), "utf8");
  const p = fakeChild();
  const pump2 = attachAgentEndStdinClose(p.child);
  for (let seen = 0; seen < ONE_SHOT_MAX_STDOUT_BYTES - head.length; ) {
    p.out.write(fillerChunk());
    seen += CHUNK_BYTES;
  }
  await drain();
  p.out.write(head);
  await drain();
  assert(
    pump2.answered() === false,
    "(8) precondition: a partial agent_end line is not an answer",
  );
  p.out.write(Buffer.from(line.slice(40), "utf8"));
  await drain();
  assert(
    pump2.stdoutSize() > ONE_SHOT_MAX_STDOUT_BYTES &&
      pump2.answered() === true &&
      p.stdinEnded() === true,
    `(8) an agent_end SPLIT across two chunks whose second crosses the cap still closes stdin (${String(pump2.stdoutSize())} seen, answered=${String(pump2.answered())})`,
  );

  // A retry-stamped agent_end is not the answer past the cap either: the line rule
  // is the single shared one under the cap and over it.
  const r = fakeChild();
  const rump = attachAgentEndStdinClose(r.child);
  for (let seen = 0; seen < pastCap(); ) {
    r.out.write(fillerChunk());
    seen += CHUNK_BYTES;
  }
  await drain();
  r.out.write(`${JSON.stringify({ type: "agent_end", willRetry: true })}\n`);
  await drain();
  assert(
    rump.stdoutSize() > ONE_SHOT_MAX_STDOUT_BYTES &&
      rump.answered() === false &&
      r.stdinEnded() === false,
    `(8) an agent_end stamped willRetry past the cap is not final — closing there kills pi's own retry (${String(rump.stdoutSize())} seen, answered=${String(rump.answered())})`,
  );

  // Under the tail bound the stream is handed back byte for byte: the ring must not
  // touch a stream it has no reason to evict from.
  const n = fakeChild();
  const nump = attachAgentEndStdinClose(n.child);
  const whole = "prose with no agent_end at all";
  n.out.write(whole);
  await drain();
  assert(
    nump.rawStdout() === whole,
    `(8) a stream under the tail bound is byte-identical to what the child wrote (${JSON.stringify(nump.rawStdout())})`,
  );

  // The timeout arm the fix must not soften: past the cap, never answering, the
  // caller's bound is still what ends it, and the run still claims no status.
  const h = fakeChild();
  const hangRun = runOneShotChild(h.child, "prompt", async () => ({ timedOut: true }));
  for (let seen = 0; seen < pastCap(); ) {
    h.out.write(fillerChunk());
    seen += CHUNK_BYTES;
  }
  await drain();
  h.emitExit({ signal: "SIGTERM" });
  const over = await hangRun;
  assert(
    over.timedOut === true &&
      over.exit === undefined &&
      over.rawStdout !== "" &&
      over.rawStdout.length <= ONE_SHOT_STDOUT_TAIL_BYTES,
    `(8) an over-cap child that never answers is still the bound's, claims no exit, and keeps a bounded tail (${JSON.stringify({ timedOut: over.timedOut, exit: over.exit, kept: over.rawStdout.length })})`,
  );
}

console.log(
  `\nrpc oneshot child ${failures() === 0 ? "green" : "RED"} (${String(failures())} failing)`,
);
process.exit(failures());
