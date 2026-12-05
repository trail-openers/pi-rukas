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
 * The separators deliberately reach the pipe RAW, which is the whole subject: bun's `readline` also
 * splits a line on U+2028 (and on U+2029, U+0085), so bytes a JSON string is allowed to contain
 * unescaped tear the child's `agent_end` in two, and a torn line is never an `agent_end`. They
 * travel to the child as a file the case writes rather than as an argument, because argv carries an
 * `E2BIG` ceiling and the padding row needs a megabyte of them.
 */

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChildProgress } from "../../src/child-progress.ts";
import type { PiJsonEvent } from "../../src/pi-event-shapes.ts";
import { emptyRunningState } from "../../src/progress.ts";
import { createPromptCompletion } from "../../src/spawn-segments.ts";
import {
  InFlightTools,
  attachStdoutLinePump,
  createStdoutLineHandler,
} from "../../src/spawn-inflight.ts";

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
  /** The `agent_end`s whose non-retry stamp completed the prompt. */
  agentEnds: PiJsonEvent[];
  /** The raw-event stream the deck would have seen: every parsed line. */
  rawEvents: PiJsonEvent[];
  /** Assistant `message_end`s the pump handed to the caller's observer (`onLine`). */
  assistantMessageEnds: PiJsonEvent[];
  /** What the pump's stderr sink accumulated — the unparsed lines land here. */
  stderr: () => string;
  /** `createPromptCompletion`'s own fact: an un-retried `agent_end` completed the prompt once. */
  reported: () => boolean;
  /** Has the child exited on its own? True only if stdin closed, which only the completion does. */
  childExited: () => boolean;
  /** The child's spawn `error` — a child that never started is a fixture fault, not a hang. */
  spawnError: () => string | undefined;
  /** The child's exit code once it is gone, `null` while it runs. */
  childExitCode: () => number | null;
  /** Kill the child and close every listener this drive owns. */
  stop: () => void;
}

/**
 * Spawn the stub child with the given stdout lines and drive the real pump over its real stdout.
 *
 * The child is spawned with `stdio: ["pipe", "pipe", "pipe"]` because the completion's contract is
 * `endStdin` — a case whose child had no stdin could not observe the close that ends a dispatch.
 * The lines go to the child in a file in a temp dir this drive owns and removes.
 */
export function driveRealChildPump(lines: string[]): PumpDrive {
  const dir = mkdtempSync(join(tmpdir(), "pi-2783-lines-"));
  const payloadFile = join(dir, "lines.json");
  writeFileSync(payloadFile, JSON.stringify(lines), "utf8");
  const child = spawn(process.execPath, [stubChildPath(), payloadFile], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  // A child that could not start (a bad path, an EACCES) would otherwise sit un-exited until the
  // case's backstop and be reported as the #2783 hang. `error` is the only thing such a child ever
  // emits, so it settles the row as the fixture fault it is.
  child.on("error", (err) => {
    spawnError = String(err);
    exited = true;
  });

  const seenLines: string[] = [];
  const agentEnds: PiJsonEvent[] = [];
  const rawEvents: PiJsonEvent[] = [];
  const assistantMessageEnds: PiJsonEvent[] = [];
  const stderrChunks: string[] = [];

  const inFlightTools = new InFlightTools();
  const childProgress = new ChildProgress();
  const prompt = createPromptCompletion({
    endStdin: () => child.stdin?.end(),
    onReported: () => undefined,
  });

  const handler = createStdoutLineHandler({
    start: Date.now(),
    inFlightTools,
    childProgress,
    appendStderr: (s: string) => {
      stderrChunks.push(s);
    },
    runningState: emptyRunningState("developer"),
    caps: {},
    budgetProgress: { onAssistantTurn: () => undefined },
    onRawEvent: (event) => {
      rawEvents.push(event);
    },
    onAgentEnd: (parsed) => {
      agentEnds.push(parsed);
    },
  });

  const pump = attachStdoutLinePump({
    child,
    handler,
    onLine: (res) => {
      if (res.assistantMessageEnd) assistantMessageEnds.push(res.assistantMessageEnd);
    },
  });

  let exited = false;
  let spawnError: string | undefined;
  let exitCode: number | null = null;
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
    reported: () => prompt.reported(),
    childExited: () => exited,
    childExitCode: () => exitCode,
    spawnError: () => spawnError,
    stop: () => {
      pump.close();
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    },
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
