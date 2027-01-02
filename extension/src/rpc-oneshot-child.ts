/**
 * The ONE prompt a one-shot rpc child gets: write it, keep stdin open, and end it
 * on the first `agent_end` the child prints.
 *
 * Pi's rpc mode starts a `prompt` with `void session.prompt(...)` and returns at
 * once, and its `process.stdin.on("end", …)` runs its shutdown path — dispose,
 * then `process.exit` — without waiting for the in-flight prompt (see
 * `dist/modes/rpc/rpc-mode.js` of `@earendil-works/pi-coding-agent`). A parent
 * that ends stdin the moment it has written its one prompt therefore shuts the
 * child down before its first model turn, and is left recording a no-answer for a
 * child that never got to answer. The children that do this are the one-shot ones:
 * the verdict re-ask, the explore re-ask, and a developer session continuation.
 *
 * The dispatch path already gets this right (`spawn.ts`, the Done-detection
 * comment): it writes the kickoff, keeps stdin open, and ends it when the
 * prompt's `agent_end` arrives. This module is that contract extracted for the
 * children that have no caps, no steers and no watchdog.
 *
 * Three things it owns, so the three callers own none of them:
 *
 *   - **the write and the close.** It is the only writer of the handle and the
 *     only closer; each runs at most once, so a child never sees two prompts and
 *     never sees a close it did not earn;
 *   - **what a failure is made of.** A bounded tail of the child's stderr plus its
 *     exit code or signal, redacted where the stream is read, is what the caller
 *     puts on its failure row. Without it a `no-answer` is a row that says nothing
 *     about the child it names.
 *   - **the line rule.** `agent_end` means done; an `agent_end` stamped
 *     `willRetry: true` does not — the same reading `spawn.ts` applies through
 *     `willRetryAfter`, restated here because a one-shot child has no caps stack
 *     to apply it for. The one rule runs over the whole stream, whether or not the
 *     stream passed the retained bound: past the cap the bytes stop being kept and
 *     the line scan does not stop, because the close is what ends an answered child.
 *
 * What the run hands back for stdout is the whole stream up to {@link ONE_SHOT_MAX_STDOUT_BYTES}
 * — the 18 MiB cap, below which the ring evicts nothing — and past that cap a tail of the newest
 * bytes, bounded by {@link ONE_SHOT_STDOUT_TAIL_BYTES}. Eviction is whole-chunk, so the retained
 * bytes may exceed that bound by up to one chunk, and a single read larger than it is trimmed to
 * its newest bound-worth. The bound is sized so one realistic final `agent_end` line survives
 * whole; a stream whose final `agent_end` is longer than that is cut mid-object, which the
 * readers (which `JSON.parse` each line and skip what will not parse) answer as no
 * answer, not as a timeout.
 *
 * What it deliberately does NOT own: the spawn (each caller assembles its own
 * child, with its own argv, env, fence and process group), the caller's optional
 * wall-bound kill (each caller keeps its own bound and kill site), and the reader
 * (the re-ask readers take the LAST `agent_end`, because a resumed session replays
 * earlier turns — that rule stays with the reader that states why). The shared
 * silence poll is owned here so an absent wall bound cannot remove hang supervision.
 */

import type { ChildProcess } from "node:child_process";
import { ChildProgress } from "./child-progress.ts";
import type { PiJsonEvent } from "./pi-event-shapes.ts";
import { redactSecrets } from "./secret-patterns.ts";
import { createInactivityPoll } from "./spawn-inactivity-poll.ts";
import { InFlightTools, isStdinEcho } from "./spawn-inflight.ts";
import { createStderrAppend } from "./spawn-support.ts";
import { trace, traceWarn } from "./trace.ts";

/** The bound on the stderr tail ONE TRACE LINE may carry. The run keeps the ring's own bound
 *  (`spawn-support.ts`'s 64 KiB); a log line is a different surface, and a whole ring of it would
 *  bury the reason printed beside it — so every one-shot caller clips the tail to this and flattens
 *  its newlines here, once, rather than three callers inventing three clip lengths. */
const ONE_SHOT_TRACE_TAIL_CHARS = 200;

/** What a failure row may say about the child it names, and what a failure line may read:
 *  the two diagnosis fields every one-shot caller carries. */
export type OneShotFailureFields = { stderrTail?: string; exit?: OneShotChildExit };

/** The diagnosis of a failed one-shot child as it appears on a trace line: the exit the child
 *  reported and the last thing it printed, in that order — of a dying child the last thing it
 *  printed is what names why. A child that reported nothing contributes nothing, so a silent
 *  failure stays the bare reason rather than a row of empty fields. */
export function oneShotFailureDetail(run: OneShotFailureFields): string {
  const exit = run.exit;
  const status =
    exit === undefined || (exit.exitCode === undefined && exit.signal === undefined)
      ? ""
      : ` exit=${String(exit.exitCode ?? exit.signal)}`;
  if (run.stderrTail === undefined) return status;
  const flat = run.stderrTail.replace(/[\r\n]+/gu, " | ");
  const clipped =
    flat.length <= ONE_SHOT_TRACE_TAIL_CHARS
      ? flat
      : `${flat.slice(0, ONE_SHOT_TRACE_TAIL_CHARS)}…`;
  return `${status} stderr=${JSON.stringify(clipped)}`;
}

/** The child's stdout, held to this. A chatty resumed session is the
 *  parent's OOM if it is held without a cap — the reason `spawn.ts` bounds its own
 *  accumulators. Below it the whole stream is retained: the ring does not evict until
 *  the stream has passed this cap. Past it the stream is still drained and still
 *  scanned for the closing `agent_end`, and only a tail of the newest bytes — bounded by
 *  {@link ONE_SHOT_STDOUT_TAIL_BYTES} — stays retained: what a failure row keeps of a
 *  huge stream is a tail, not the reply. */
export const ONE_SHOT_MAX_STDOUT_BYTES = 18 * 1024 * 1024;

/** How much of a PAST-CAP stream the pump retains: the newest bytes, whole chunks
 *  evicted oldest-first, so the kept bytes may exceed the bound by up to one chunk, and
 *  a single read larger than the bound trimmed to the newest {@link ONE_SHOT_STDOUT_TAIL_BYTES}
 *  of itself rather than kept whole. Below {@link ONE_SHOT_MAX_STDOUT_BYTES} this bound
 *  evicts nothing — the whole stream is retained there. It is a separate
 *  bound from {@link ONE_SHOT_MAX_STDOUT_BYTES} because the two guard different things —
 *  that one is when the pump stops keeping the stream, this one is how much of it it
 *  keeps. It is sized so one realistic final `agent_end` line survives whole: that line
 *  carries every message of the turn, 1 to 6 MiB for a long review, and one longer than
 *  this bound is never seen, so its child sits to the caller's bound. */
export const ONE_SHOT_STDOUT_TAIL_BYTES = 16 * 1024 * 1024;

/** What the parent writes as its single rpc command. */
function promptLine(prompt: string): string {
  return `${JSON.stringify({ type: "prompt", message: prompt })}\n`;
}

/** Is this the event line that says the child has answered?
 *
 * Read defensively: a Pi version that stamps `willRetry` on an `agent_end` is
 * about to continue the turn in-process, and closing stdin there shuts the retry
 * down mid-flight. A line that is not JSON, or not an `agent_end`, is not an
 * answer; an `agent_end` with no `willRetry` bit is.
 */
export function isFinalAgentEndLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed === "" || trimmed.charAt(0) !== "{") return false;
  try {
    const event = JSON.parse(trimmed) as { type?: unknown; willRetry?: unknown };
    return event.type === "agent_end" && event.willRetry !== true;
  } catch {
    return false;
  }
}

/** A child's exit status as a failure row records it: whichever of the two the
 *  platform reported. A child the bound killed reported nothing itself, so its
 *  arm carries neither — see {@link runOneShotChild}. */
export type OneShotChildExit = { exitCode?: number; signal?: string };

/** Everything the caller needs once the child is gone. `rawStdout` is the stream the
 *  caller's own reader decides what an answer is from: the whole stream up to
 *  {@link ONE_SHOT_MAX_STDOUT_BYTES}, and past that a tail of the newest bytes bounded by
 *  {@link ONE_SHOT_STDOUT_TAIL_BYTES} (whole-chunk eviction, so it can run over by up to
 *  one chunk). */
export type OneShotChildRun = {
  rawStdout: string;
  /** The redacted stderr tail, present only when the child printed on stderr —
   *  a row that reports a silent child must not carry an empty string. */
  stderrTail?: string;
  exit?: OneShotChildExit;
  /** The child's spawn `error` (ENOENT and friends): a child that never started
   *  emits `error` and NEVER `exit`, so this is the only reason such a child gives
   *  the caller, and the only thing that keeps a caller from waiting on it. */
  spawnError?: string;
  /** The caller's own settle said the bound ended this child. */
  timedOut: boolean;
  /** The shared silence poll, rather than the optional wall bound, ended this child. */
  inactivityKilled?: boolean;
};

/** The settle a caller supplies: it arms the optional wall bound, kills the child,
 *  and resolves when the child is gone. It must listen for `exit` AND `error` — the
 *  shared silence poll does not replace that listener, so a caller that resolved
 *  only on `exit` would hang on a child that never started. */
export type OneShotSettle = () => Promise<{ timedOut: boolean }>;

/** The stream trio a pump needs, typed apart from `ChildProcess` so a case can
 *  drive the line rule with `PassThrough`s. The pump listens to stdout only. */
export type OneShotChildStreams = {
  stdout?: NodeJS.ReadableStream | null;
  stdin?: NodeJS.WritableStream | null;
  stderr?: NodeJS.ReadableStream | null;
};

/** What {@link runOneShotChild} reads off the child beyond its streams: Node's
 *  once-only events. A bundle without them answers with no status, which is the
 *  same reading a child that never started gives. */
export type OneShotChildEvents = {
  on?: (event: string, listener: (...args: never[]) => void) => unknown;
};

/** The pump: the only reader of the child's stdout and the only closer of its
 *  stdin, apart from the exit/error closes in {@link runOneShotChild}. */
export function attachAgentEndStdinClose(
  child: OneShotChildStreams,
  observeLine?: (line: string) => string,
): {
  /** The accumulated stdout: every byte the child wrote, counted past the retained
   *  tail, so it is the overflow signal and not a measure of what is kept. */
  stdoutSize: () => number;
  /** Has this parent seen the answer? The caller's "a reply arrived" fact, and the
   *  only thing that may close stdin as a matter of the protocol. */
  answered: () => boolean;
  /** The stdout kept so far: the whole stream below {@link ONE_SHOT_MAX_STDOUT_BYTES},
   *  and past that a tail of the newest bytes bounded by {@link ONE_SHOT_STDOUT_TAIL_BYTES}
   *  (whole-chunk eviction, so it can run over by up to one chunk). */
  rawStdout: () => string;
  /** The last non-echo stdout line, used by the shared silence poll. */
  lastActivityAt: () => number;
} {
  const chunks: Buffer[] = [];
  let stdoutSize = 0;
  let keptSize = 0;
  let overflowed = false;
  let tail = "";
  let answered = false;
  let lastActivityAt = Date.now();
  const observe = (line: string): void => {
    if (line.trim() === "") return;
    let kind = "unparsed stdout";
    if (observeLine !== undefined) {
      try {
        kind = observeLine(line);
      } catch (err) {
        traceWarn(`rpc oneshot: line observer failed: ${String(err)}`);
      }
    }
    if (!isStdinEcho(kind)) lastActivityAt = Date.now();
  };
  const closeStdin = (): void => {
    if (answered) return;
    answered = true;
    try {
      child.stdin?.end();
    } catch {
      /* the child is already gone; the caller's settle answers for it */
    }
  };
  child.stdout?.on("data", (d: Buffer) => {
    stdoutSize += d.length;
    // Past the cap the stream is still drained — a full pipe stalls the child — and
    // still scanned line by line: the close on the final `agent_end` is what ends an
    // answered child, and a pump that stopped scanning here would leave one that had
    // already answered sitting to the caller's bound. What stops being kept is the
    // stream's head. A single read bigger than the bound keeps only its newest bytes:
    // a whole chunk cannot be evicted without emptying the ring, and a ring that never
    // evicts its newest chunk retains unbounded bytes on a child that writes in blocks.
    const oversized = d.length > ONE_SHOT_STDOUT_TAIL_BYTES;
    const kept = oversized ? d.subarray(d.length - ONE_SHOT_STDOUT_TAIL_BYTES) : d;
    chunks.push(kept);
    keptSize += kept.length;
    if (stdoutSize > ONE_SHOT_MAX_STDOUT_BYTES && !overflowed) {
      overflowed = true;
      trace(
        "rpc-oneshot-child: the child's stdout passed its cap; a bounded tail of its newest bytes is retained",
      );
    }
    // The ring starts evicting only once the stream has passed the cap: below it
    // there is nothing to give up, and a stream the caller can read whole must reach
    // its reader byte for byte.
    while (overflowed && keptSize > ONE_SHOT_STDOUT_TAIL_BYTES && chunks.length > 1) {
      const evicted = chunks.shift();
      if (evicted !== undefined) keptSize -= evicted.length;
    }
    tail += d.toString("utf8");
    // The line buffer is bounded the same way the ring is, and for the same reason
    // beyond memory: a stream that never emits a newline is a stream whose unflushed
    // remainder would otherwise grow with the child. What the clip bounds is that
    // UNTERMINATED remainder — the text after the last newline — measured in UTF-16
    // code units, not bytes (the ring counts bytes, this buffer counts characters). A
    // completed line is scanned as soon as its newline arrives, so a long line that is
    // complete within one read is scanned whole. The clip changes only memory, never
    // control flow, in the cases this pump can close: it is the memory bound of the
    // scanner. Two shapes are the honest loss: a final `agent_end` line longer than the
    // bound, or one glued behind a newline-free run longer than the bound so its start
    // is clipped out. Either is unreadable, and stdin is then not closed by this pump,
    // so the child runs to the caller's bound — the answer may still be in the retained
    // tail for the caller's reader.
    if (tail.length > ONE_SHOT_STDOUT_TAIL_BYTES) tail = tail.slice(-ONE_SHOT_STDOUT_TAIL_BYTES);
    let nl = tail.indexOf("\n");
    while (nl >= 0) {
      const line = tail.slice(0, nl);
      tail = tail.slice(nl + 1);
      observe(line);
      if (isFinalAgentEndLine(line)) closeStdin();
      nl = tail.indexOf("\n");
    }
  });
  // A final line with no newline is still the answer: an unbuffered child can write
  // `agent_end` and exit in one flush.
  child.stdout?.on("end", () => {
    observe(tail);
    if (tail !== "" && isFinalAgentEndLine(tail)) closeStdin();
  });
  return {
    stdoutSize: () => stdoutSize,
    answered: () => answered,
    rawStdout: () => Buffer.concat(chunks).toString("utf8"),
    lastActivityAt: () => lastActivityAt,
  };
}

/**
 * The ONE prompt a one-shot child gets: write it, keep stdin open, and end it on
 * the first `agent_end` the child prints.
 *
 * `settle` owns the caller's optional wall bound and kill. The shared silence poll
 * below owns model/tool inactivity supervision, so removing that wall never leaves
 * a silent one-shot child without a hang detector.
 */
export async function runOneShotChild(
  child: ChildProcess,
  prompt: string,
  settle: OneShotSettle,
): Promise<OneShotChildRun> {
  const inFlightTools = new InFlightTools();
  const childProgress = new ChildProgress();
  const pump = attachAgentEndStdinClose(child, (line) => {
    let parsed: PiJsonEvent | undefined;
    try {
      parsed = JSON.parse(line) as PiJsonEvent;
    } catch {
      // The pump's activity clock still counts unparseable output.
    }
    if (parsed !== undefined) {
      inFlightTools.observe(parsed);
      childProgress.observe(parsed);
    }
    return parsed?.type ?? "unparsed stdout";
  });
  const appendStderr = createStderrAppend();
  child.stderr?.on("data", (d: Buffer | string) => appendStderr(d));
  const closeUnansweredStdin = (): void => {
    if (pump.answered() || child.stdin?.writableEnded === true) return;
    try {
      child.stdin?.end();
    } catch {
      /* the child is already gone */
    }
  };
  // The child's own status, captured from its events rather than read off the
  // handle after the caller's kill: a `child.kill()` does not rewrite `exitCode` to
  // the signal the parent sent, and a status the parent invented is a fact about
  // its own kill, not about the child.
  let status: { exitCode?: number; signal?: string } | undefined;
  let spawnError: string | undefined;
  let childEnded = false;
  let inactivityKilled = false;
  const events = child as OneShotChildEvents;
  if (typeof events.on === "function") {
    const on = events.on.bind(child) as (
      event: string,
      listener: (...args: never[]) => void,
    ) => void;
    on("exit", (code: unknown, signal: unknown) => {
      childEnded = true;
      if (spawnError !== undefined) return;
      status = {
        ...(code === null || code === undefined ? {} : { exitCode: code as number }),
        ...(signal === null || signal === undefined ? {} : { signal: signal as string }),
      };
      // The child is gone, so its write end has no purpose left. This is the close
      // for the child that answered without flushing a newline, and for the silent
      // one: both are ended by their own stdin-EOF shutdown instead of sitting
      // until the caller's bound. It is never a risk once the process is gone.
      closeUnansweredStdin();
    });
    // A child that never started emits `error` and NEVER `exit`; it also has no
    // status to report, so an error seen here outvotes any status event.
    on("error", (err: unknown) => {
      childEnded = true;
      spawnError =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: unknown }).code ?? err)
          : String(err);
      closeUnansweredStdin();
    });
  }
  const inactivityPoll = createInactivityPoll({
    child,
    inFlightTools,
    lastActivityAt: pump.lastActivityAt,
    childProgress,
    onKill: () => {
      if (!childEnded) inactivityKilled = true;
    },
  });
  try {
    child.stdin?.write(promptLine(prompt));
  } catch {
    /* EPIPE fires asynchronously as `error`, which `attachStdinErrorGuard` at each
       caller already listens for; a write that threw synchronously only means the
       child is gone, and the settle below answers for it. */
  }
  // Deliberately NOT here: `child.stdin?.end()`. Pi's rpc mode shuts down on
  // stdin's end without waiting for the prompt it started, so closing it now is the
  // defect this module exists to close.
  let settled: Awaited<ReturnType<OneShotSettle>>;
  try {
    settled = await settle();
  } finally {
    inactivityPoll.stop();
  }
  closeUnansweredStdin();
  // Node can emit `exit` before the final stdout data and `end` events. Yield
  // once so those already-queued callbacks run before the retained stream is
  // read, without waiting forever on a descendant that inherited the pipe.
  const killed = settled.timedOut || inactivityKilled;
  const exited = typeof child.exitCode === "number" || typeof child.signalCode === "string";
  if (!killed && exited) await new Promise<void>((resolve) => setImmediate(resolve));
  const stderrTail = redactSecrets(appendStderr.toString()).text.trim();
  // A bound kill is the one arm that claims no status: the child was still running
  // when the caller's timer fired, so whatever the handle reports afterwards is the
  // caller's own SIGTERM/SIGKILL landing, not something the child said.
  const exit = killed || spawnError !== undefined ? undefined : status;
  return {
    rawStdout: pump.rawStdout(),
    ...(stderrTail === "" ? {} : { stderrTail }),
    ...(exit === undefined || (exit.exitCode === undefined && exit.signal === undefined)
      ? {}
      : { exit }),
    ...(spawnError === undefined ? {} : { spawnError }),
    timedOut: killed,
    ...(inactivityKilled ? { inactivityKilled: true } : {}),
  };
}
