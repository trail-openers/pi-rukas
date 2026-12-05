/**
 * lib/stdout-line-pump-2783 — the child, the pump and the observations one #2783 case drives.
 *
 * `test-spawn-inflight-line-separators-2783.ts` pins that a dispatch's stdout is split on `\n`
 * and on nothing else, and the only honest way to pin that is the real one: a REAL child process
 * spawned on `process.execPath`, read by the real `attachStdoutLinePump` over the real
 * `createStdoutLineHandler`, with the real `InFlightTools` / `ChildProgress` trackers behind it and
 * the real `createPromptCompletion` in front of it. So this file builds exactly the four objects
 * `spawn.ts` builds over a child's stdout — and nothing above them: `spawnSpecialist` resolves the
 * real `pi` binary on PATH, and a case whose subject is the parent's line splitting has no business
 * depending on a model.
 *
 * What the child is: a stub (`fixtures/line-separator-child-2783.ts`) that prints its lines and
 * keeps stdin open until the pump's owner closes it, the way Pi's rpc mode does. So "the spawn did
 * not hang" is settled by the child's OWN exit — which only happens if the pump saw the closing
 * `agent_end` and the completion closed stdin — and a wall-clock timeout can never be read as a
 * pass. The case's timer is a backstop that makes the row report the hang, never a verdict.
 *
 * The lines deliberately reach the pipe RAW, which is the whole subject: bun's `readline` also
 * splits a line on U+2028 (and on U+2029, U+0085), so bytes a JSON string is allowed to contain
 * unescaped tear the child's `agent_end` in two, and a torn line is never an `agent_end`. They
 * travel to the child as a file the case writes rather than as an argument, because argv carries an
 * `E2BIG` ceiling and the padding row needs a megabyte of them.
 *
 * `driveChunkedChildPump` is the other half of the honesty: the rows about DECODING (a chunk that
 * cuts inside a multi-byte character) and about the FLUSH at end-of-stream need a child that writes
 * its bytes in pieces, and a real process is the only thing that can make a reader see a chunk
 * boundary at a byte offset it did not choose. `driveReaderOverPassThrough` is for the rows about
 * the reader's own lifecycle, where no child is the subject and a `PassThrough` is the stream.
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { BudgetProgressSteer } from "../../src/budget-progress.ts";
import { ChildProgress } from "../../src/child-progress.ts";
import type { PiJsonEvent } from "../../src/pi-event-shapes.ts";
import { emptyRunningState } from "../../src/progress.ts";
import type { CapSession } from "../../src/spawn-caps.ts";
import {
  InFlightTools,
  attachStdoutLinePump,
  createStdoutLineHandler,
} from "../../src/spawn-inflight.ts";
import { attachNewlineLineReader } from "../../src/stdout-line-split.ts";
import { willRetryAfter } from "../../src/spawn-support.ts";

/** The three separators the case drives, each named for the character it is. */
export const SEPARATORS = {
  /** LINE SEPARATOR — the one bun's `readline` splits on and node's does not. */
  LS: "\u2028",
  /** PARAGRAPH SEPARATOR. */
  PS: "\u2029",
  /** NEXT LINE. */
  NEL: "\u0085",
} as const;

/** A string that holds all three, so one row covers every separator JSON leaves raw. */
export function separatorText(): string {
  return `a${SEPARATORS.LS}b${SEPARATORS.PS}c${SEPARATORS.NEL}d`;
}

/** The two arms the stream's hot path consults but no row here consults: the #543 cap session and
 *  the #1991 budget steer. Stated inertly, exactly as `lib/lean-quiet-child-tick.ts` states them — a
 *  child whose caps did something no case asked for would be a second, unrelated cause of death. */
const INERT_CAPS: CapSession = {
  loopKilled: () => false,
  loopEvidence: () => undefined,
  loopArmedFingerprint: () => undefined,
  killCause: () => undefined,
  cleanup: () => undefined,
};
const INERT_BUDGET_PROGRESS: BudgetProgressSteer = {
  onAssistantTurn: () => undefined,
  stop: () => undefined,
};

/** The stub child: prints the lines in its payload file, then waits on stdin like rpc mode does. */
function stubChildPath(): string {
  return join(import.meta.dirname, "..", "fixtures", "line-separator-child-2783.ts");
}

/** The pump's per-line clock, the way the spawn's poll reads it. */
export interface PumpDrive {
  /** The lines the handler was handed, in order — the pump's own view, before any parser ran. */
  lines: string[];
  /** How many lines the pump counted. */
  linesSeen: () => number;
  /** The `agent_end`s the caller's done-detection seam accepted (non-retry, per `willRetryAfter`). */
  agentEnds: PiJsonEvent[];
  /** The raw-event stream the deck would have seen: every parsed line. */
  rawEvents: PiJsonEvent[];
  /** Assistant `message_end`s the pump handed to the caller's observer (`onLine`). */
  assistantMessageEnds: PiJsonEvent[];
  /** What the pump's stderr sink accumulated — the unparsed lines land here. */
  stderr: () => string;
  /** What the pump's own stderr stream said. A stub child that could not load prints here, and the
   *  rows say so rather than reporting a hang the fixture caused. */
  childStderr: () => string;
  /** Has the dispatch's `agent_end` been SEEN? The handler's done-detection seam fired for a
   *  non-retry `agent_end` — the fact that makes the completion close stdin. */
  seenAgentEnd: () => boolean;
  /** Has the child's stdin been closed? Only the completion below ever closes it, so this is the
   *  observable half of "the spawn was ended by the answer" rather than by a timer. */
  stdinEnded: () => boolean;
  /** Has the child exited on its own? True only if stdin closed, which only the completion does. */
  childExited: () => boolean;
  /** The child's spawn `error` — a child that never started is a fixture fault, not a hang. */
  spawnError: () => string | undefined;
  /** The child's exit code once it is gone, `null` while it runs. */
  childExitCode: () => number | null;
  /** The bytes the stream handed the reader, one entry per line it was handed, as UTF-8 byte
   *  lengths. A row that drives a chunking shape reads this rather than trusting the offsets it
   *  asked the child for: the pipe may coalesce two writes into one read, and a row whose subject is
   *  a boundary must assert that the boundary it is about actually arrived — for a torn line that
   *  means the reader was handed a prefix and then the rest, not the whole line at once. */
  lineByteLengths: () => number[];
  /** Kill the child and close every listener this drive owns. */
  stop: () => void;
}

/**
 * Spawn the stub child with the given stdout lines and drive the real pump over its real stdout.
 *
 * The four objects are the ones `spawn.ts` builds over a child's stdout — `InFlightTools`,
 * `ChildProgress`, `createStdoutLineHandler`, `attachStdoutLinePump` — so a row judges the pump that
 * production runs. The one thing the case owns is the done-detection close (below), because the rows
 * must be able to read that close off the handle and off the child's exit rather than off a flag.
 *
 * The child is spawned with `stdio: ["pipe", "pipe", "pipe"]` because that close is `endStdin` — a
 * case whose child had no stdin could not observe the close that ends a dispatch. The lines go to
 * the child in a file in a temp dir this drive owns and removes.
 */
export function driveRealChildPump(
  lines: string[],
  opts: { pieces?: number[][]; unterminated?: boolean } = {},
): PumpDrive {
  const dir = mkdtempSync(join(tmpdir(), "pi-2783-lines-"));
  const payloadFile = join(dir, "lines.json");
  writeFileSync(payloadFile, JSON.stringify(lines), "utf8");
  const child = spawn(
    process.execPath,
    [
      stubChildPath(),
      payloadFile,
      ...(opts.pieces ? [`pieces=${JSON.stringify(opts.pieces)}`] : []),
      ...(opts.unterminated ? ["unterminated"] : []),
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  // A child that could not start (a bad path, an EACCES) would otherwise sit un-exited until the
  // case's backstop and be reported as the #2783 hang. `error` is the only thing such a child ever
  // emits, so it settles the row as the fixture fault it is.
  child.on("error", (err) => {
    spawnError = String(err);
    exited = true;
  });

  const seenLines: string[] = [];
  const seenBytes: number[] = [];
  const agentEnds: PiJsonEvent[] = [];
  const rawEvents: PiJsonEvent[] = [];
  const assistantMessageEnds: PiJsonEvent[] = [];
  const stderrChunks: string[] = [];
  const childStderrChunks: string[] = [];
  let seenAgentEnd = false;

  const inFlightTools = new InFlightTools();
  const childProgress = new ChildProgress();
  // The done-detection close `spawn.ts` owns (`createPromptCompletion`'s `endStdin`): once, and its
  // one action is to end the child's stdin. Written out here rather than wrapped in the production
  // helper so a row cannot pass on the completion's word for its own close — `stdinEnded()` reads
  // the handle, and the child's exit is the third independent witness.
  let completed = false;
  const endStdin = (): void => {
    try {
      child.stdin?.end();
    } catch {
      /* the child is already gone; the rows read the handle and the exit, not this call */
    }
  };
  const completePrompt = (): void => {
    if (completed) return;
    completed = true;
    endStdin();
  };
  const handler = createStdoutLineHandler({
    start: Date.now(),
    inFlightTools,
    childProgress,
    appendStderr: (s: string) => {
      stderrChunks.push(s);
    },
    runningState: emptyRunningState("developer"),
    caps: INERT_CAPS,
    budgetProgress: INERT_BUDGET_PROGRESS,
    onRawEvent: (event) => {
      rawEvents.push(event);
    },
    onAgentEnd: (parsed) => {
      // The handler has already applied `willRetryAfter` to reach this seam; the row re-applies the
      // project's own predicate rather than assuming it, because a retry boundary that closed stdin
      // would kill pi's in-process retry.
      if (willRetryAfter(parsed)) return;
      agentEnds.push(parsed);
      seenAgentEnd = true;
      completePrompt();
    },
  });

  const pump = attachStdoutLinePump({
    child,
    handler: (line) => {
      // The pump's own view, recorded before the handler parses anything: a row that wants to know
      // whether a line reached the pump whole asks THIS, not what survived `JSON.parse`.
      seenLines.push(line);
      // Where the pipe cut the child's bytes, taken from the reader's own `data` path rather than a
      // second listener hung beside it: bun's child stdout was observed to withhold the queued `end`
      // — the flush row (7) turns on that event — from a stream carrying a listener the reader did
      // not put there. `witness` is the reader's, so the set stays the one the reader expects.
      return handler(line);
    },
    onLine: (res) => {
      if (res.assistantMessageEnd) assistantMessageEnds.push(res.assistantMessageEnd);
    },
    witness: (bytes) => {
      seenBytes.push(bytes);
    },
    // Production's completion closes stdin on the `agent_end` LINE. Here that races the stream's last
    // read: the pipe can still be carrying bytes the reader has not seen, and closing the parent's
    // read side under it loses both the read and the queued `end` the flush row is about. So the close
    // waits for the reader's own word that no byte will follow — which is also what a child that ends
    // its answer with a newline reaches, one turn after its last line.
    onEnd: () => {
      completePrompt();
    },
  });

  let exited = false;
  let spawnError: string | undefined;
  let exitCode: number | null = null;
  child.stderr?.on("data", (d: Buffer) => {
    childStderrChunks.push(d.toString("utf8"));
  });
  child.on("exit", (code) => {
    exited = true;
    exitCode = code;
  });

  return {
    lines: seenLines,
    linesSeen: () => pump.lines(),
    agentEnds,
    rawEvents,
    assistantMessageEnds,
    stderr: () => stderrChunks.join(""),
    childStderr: () => childStderrChunks.join(""),
    seenAgentEnd: () => seenAgentEnd,
    stdinEnded: () => child.stdin?.writableEnded === true,
    childExited: () => exited,
    childExitCode: () => exitCode,
    spawnError: () => spawnError,
    lineByteLengths: () => seenBytes,
    stop: () => {
      pump.close();
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * The reader's own lifecycle over a stream this process owns — for the rows about `close()`, where
 * a child would be a witness to nothing.
 *
 * `driveRealChildPump` exists so a row cannot pass on a re-implemented splitter; a `close()` row is
 * about the two listeners the reader hangs on the stream and the remainder it drops, and a real
 * child adds a process to that question without adding an answer to it. The stream is a
 * `PassThrough`, which is what `child.stdout` is from the parent's side: a readable of `Buffer`
 * chunks. `listeners()` reads the live counts, so the row asserts the detachment rather than being
 * told it happened.
 */
export function driveReaderOverPassThrough(opts: { highWaterMark?: number } = {}): {
  lines: string[];
  stream: PassThrough;
  listeners: () => { data: number; end: number };
  close: () => void;
} {
  const stream = new PassThrough(
    // A reader over a child's stdout is a `data` consumer, and the water mark only governs how much
    // the stream buffers ahead of one — it must not decide whether a row can hand the reader a whole
    // chunk, which is what a row about a line bigger than the bound needs.
    opts.highWaterMark === undefined ? undefined : { highWaterMark: opts.highWaterMark },
  );
  const seenLines: string[] = [];
  const reader = attachNewlineLineReader(stream, (line) => {
    seenLines.push(line);
  });
  return {
    lines: seenLines,
    stream,
    listeners: () => ({
      data: stream.listenerCount("data"),
      end: stream.listenerCount("end"),
    }),
    close: () => reader.close(),
  };
}

/**
 * Wait for the stub child to exit on its own, up to `ms`.
 *
 * A real child is a real process: the pump's lines arrive on the event loop and the exit is an
 * event, so a case cannot poll them synchronously. What this waits for is the child's OWN exit,
 * and `false` therefore means "this child was still sitting on its open stdin when the backstop
 * fired", which is the hang the issue describes — not a slow machine.
 */
/**
 * The reader's FINAL line, once the stream has flushed it.
 *
 * A row that asks what the bounded reader was left holding cannot read `drive.lines` at the moment it
 * makes its assertion: a child whose line is never terminated only hands its remainder over on the
 * stream's `end`, and that follows the child's death. Polling for the line rather than sampling it is
 * the difference between asserting on the flushed window and asserting on a mid-stream snapshot of a
 * buffer still being clipped. `ms` bounds the wait; a row whose subject is the absence of a line
 * still gets `undefined` and says so.
 */
export function waitForFlushedLine(drive: PumpDrive, ms = 1500): Promise<string | undefined> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = setInterval(() => {
      if (drive.lines.length > 0 || Date.now() - started > ms) {
        clearInterval(tick);
        resolve(drive.lines.at(-1));
      }
    }, 10);
  });
}

/** One `agent_end` whose text carries `text`, in the shape Pi stamps it. Owned by the lib so both
 *  files of the case stamp events identically — a row that hand-built its own envelope would be
 *  testing a shape the pump never sees. */
/** The text the pump's handler read back out of a parsed `agent_end`, through the project's own
 *  event shape rather than a hand-made one — if `PiJsonEvent` moved, every row that reads a line back
 *  moves with it. */
export function textOf(event: PiJsonEvent | undefined): unknown {
  return event?.messages?.[0]?.content?.[0]?.text;
}

export function agentEndLine(text: string): string {
  return JSON.stringify({
    type: "agent_end",
    messages: [{ role: "assistant", stopReason: "endTurn", content: [{ type: "text", text }] }],
  });
}

/** One turn of the event loop, enough for a `data` listener to have been handed what was written to
 *  a stream this process owns. A row about the reader's own logic needs this and nothing longer; the
 *  rows about a real child wait on the child's exit instead, which is a fact rather than a timeout. */
export function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function waitForChildExit(drive: PumpDrive, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = setInterval(() => {
      if (drive.childExited()) {
        clearInterval(tick);
        clearTimeout(backstop);
        resolve(true);
      } else if (Date.now() - started > ms) {
        clearInterval(tick);
        resolve(false);
      }
    }, 10);
    const backstop = setTimeout(() => {
      clearInterval(tick);
      resolve(false);
    }, ms + 500);
    // Neither timer may hold the process open: the suite's verdict is `process.exit`, and an
    // un-cleared interval here would keep the runner alive past it.
    tick.unref();
    backstop.unref();
  });
}
