/**
 * rpc-eof-stub — a stand-in `pi` child that behaves the way the pinned pi's rpc
 * mode behaves about its stdin, which is the behaviour the one-shot re-ask
 * children have to survive.
 *
 * `@earendil-works/pi-coding-agent`'s rpc mode starts a `prompt` command with
 * `void session.prompt(...)` and returns at once, and its
 * `process.stdin.on("end", …)` handler runs the shutdown path — dispose, then
 * `process.exit` — without waiting for the in-flight prompt. So a parent that
 * closes stdin the moment it has written its one prompt kills the child before
 * its first model turn, and the parent records a no-answer.
 *
 * The stub reproduces exactly that: it reads one JSON line from stdin, waits
 * `replyMs` while the "prompt" is in flight, then prints its answer and an
 * `agent_end`, and it exits the instant stdin ends — at any time, including
 * mid-prompt. A parent that ends stdin at once therefore sees no answer; a parent
 * that keeps it open until the `agent_end` line arrives sees the reply.
 *
 * The parent side of the same contract lives in `src/rpc-oneshot-child.ts`.
 *
 * #2782 adds the two knobs the retried-request suite needs, both defaulting to
 * today's behaviour so the three re-ask suites are unaffected: the child may print
 * its whole stream the moment the prompt arrives instead of after the reply delay
 * (`printOnPrompt`), and it may stay up when stdin ends instead of exiting
 * (`exitOnEnd: false`) — the shape of a run whose last segment was a retrying
 * `agent_end`, where the real child is still mid-retry and the parent's backstop
 * ends it.
 */

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _resetPiBinaryCache } from "../../src/pi-binary-resolve.ts";
import {
  ONE_SHOT_MAX_STDOUT_BYTES,
  ONE_SHOT_STDOUT_TAIL_BYTES,
} from "../../src/rpc-oneshot-child.ts";

/** The `agent_end` carrying one assistant reply — the stream shape every re-ask
 *  reader takes its answer from. */
export function agentEndLine(text: string): string {
  return JSON.stringify({
    type: "agent_end",
    messages: [{ role: "assistant", content: [{ type: "text", text }] }],
  });
}

/** The child's own stdout volume, scripted: how many filler lines and how wide each one
 *  is. The stub builds every filler line itself (see {@link StubConfig.fillerLines});
 *  these are the one place the recipe is sized, so no caller suite carries a copy of it
 *  and no caller has to know the line's JSON overhead. `width` is the shortest line the
 *  stub emits for a one-digit seq; a wider seq makes its own line a few bytes longer,
 *  which is why the plans below overshoot the volume they name rather than land on it. */
function fillerPlan(count: number, width: number): { lines: number; width: number } {
  // The shortest line this stub can emit for one seq number, so a caller naming a
  // width below it gets a refusal rather than a filler that emits nothing.
  const floor = JSON.stringify({ type: "message_update", seq: 0, pad: "" }).length;
  if (width <= floor) {
    throw new Error(
      `filler width ${String(width)} cannot hold a JSON event (needs > ${String(floor)})`,
    );
  }
  return { lines: count, width };
}

/** The width every volume plan below uses: a realistic rpc event line, and the number
 *  the caller suites pass straight to `fillerWidth`. */
export const FILLER_LINE_WIDTH = 2048;

/** How many bytes of filler each of the plans below hands the parent — derived from
 *  the same numbers the caller passes, so a row can say what volume its child really
 *  wrote instead of asserting against a literal. */
export function fillerBytes(plan: { lines: number; width: number }): number {
  return plan.lines * plan.width;
}

/** A filler volume that passes {@link ONE_SHOT_MAX_STDOUT_BYTES} with room to spare —
 *  the shape a resumed session's replay arrives in, where each tool result is replayed
 *  in several rpc events. Past the cap is where the pump stops keeping the whole stream,
 *  so this is the arm that pins the retained tail reaching the caller's reader. */
export function pastCapFiller(): { lines: number; width: number } {
  return fillerPlan(
    Math.ceil((ONE_SHOT_MAX_STDOUT_BYTES * 1.1) / FILLER_LINE_WIDTH),
    FILLER_LINE_WIDTH,
  );
}

/** A filler volume between {@link ONE_SHOT_STDOUT_TAIL_BYTES} and
 *  {@link ONE_SHOT_MAX_STDOUT_BYTES}: the pump still keeps such a stream whole, so what
 *  its reader gets must be the child's own bytes line for line — the arm a ring that
 *  evicted at its own bound rather than at the cap would fail. */
export function subBoundFiller(): { lines: number; width: number } {
  const between =
    ONE_SHOT_STDOUT_TAIL_BYTES + (ONE_SHOT_MAX_STDOUT_BYTES - ONE_SHOT_STDOUT_TAIL_BYTES) / 2;
  return fillerPlan(Math.ceil(between / FILLER_LINE_WIDTH), FILLER_LINE_WIDTH);
}

/** How the installed stub is told which script to run: the first argv entry the
 *  caller did not name, which is the config file this module writes. The
 *  three one-shot children all reach the child through `getPiInvocation`, whose
 *  `PI_ENSEMBLE_PI_BIN` branch passes the caller's argv through untouched, so a
 *  value only this file sets has to travel out of band. */
export const RPC_STUB_CONFIG_ENV = "PI_ENSEMBLE_RPC_STUB_CONFIG";

const STUB_SOURCE = `#!/usr/bin/env node
const fs = require("node:fs");
const cfg = JSON.parse(fs.readFileSync(process.env.${RPC_STUB_CONFIG_ENV}, "utf8"));
const write = (s) => { process.stdout.write(s); };
let ended = false;
let answered = false;
// A filler line is the stub's own shape, not the caller's string: a caller names the
// volume, and the line stays well-formed JSON because this file builds it. A prefix a
// caller closed with its own brace was a line nothing could parse, which is the shape
// a parent must never be handed by its own test fixture.
function fillerLine(i) {
  // -42: the length of the same event with an empty pad, so the line this returns is
  // exactly cfg.fillerWidth bytes for a one-digit seq (see the volume plans above).
  return JSON.stringify({ type: "message_update", seq: i, pad: "x".repeat(cfg.fillerWidth - 42) });
}
// Backpressure, not a fire-and-forget loop: a real pi's stdout is a pipe the parent
// drains, and a child that ignored a false write() would sit in an unbounded userland
// queue and reach its parent in an order the parent never sees from pi. One line per
// turn until the pipe accepts it again, and the answer goes out AFTER the filler has
// been handed over — an answer that overtook a queued filler would pin nothing.
function printAnswer() {
  if (answered) return;
  answered = true;
  let i = 0;
  const step = (done) => {
    while (i < (cfg.fillerLines || 0)) {
      const line = fillerLine(i) + "\\n";
      i += 1;
      if (process.stdout.write(line) === false) {
        process.stdout.once("drain", () => step(done));
        return;
      }
    }
    if (done) done();
  };
  step(() => {
    for (const line of cfg.stdoutLines || []) write(line + "\\n");
  });
}
if (cfg.recordPrompt) fs.writeFileSync(cfg.recordPrompt, "");
if (cfg.stderrLines) {
  for (const line of cfg.stderrLines) process.stderr.write(line + "\\n");
}
if (cfg.raiseSignal) {
  process.kill(process.pid, cfg.raiseSignal);
  return;
}
if (cfg.exitBeforeAnswer) process.exit(cfg.exitCode);
process.stdin.on("data", (chunk) => {
  if (cfg.recordPrompt) fs.appendFileSync(cfg.recordPrompt, String(chunk));
  if (cfg.hang) return;
  // A multi-segment stream is printed as soon as the prompt lands, not after a
  // reply delay: the segments are the child's history, not a reply in flight, and
  // the parent has to see every one of them before it decides anything.
  if (cfg.printOnPrompt) printAnswer();
  else setTimeout(() => {
    // The shutdown already won: pi had exited, so the answer never reaches the
    // parent. Printing it anyway keeps the arm honest about what was written.
    printAnswer();
  }, cfg.replyMs);
});
process.stdin.on("end", () => {
  ended = true;
  // pi's rpc mode runs shutdown() here — dispose, then exit — and does not wait
  // for the in-flight prompt. A stream that ended on a retrying agent_end has no
  // shutdown to run: the real child is still working, so this one stays up and
  // lets the parent's own bound end it.
  if (cfg.exitOnEnd === false) {
    process.stdin.resume();
    return;
  }
  if (!cfg.hang && !answered) process.exit(cfg.exitCode);
});
`;

export type StubConfig = {
  /** Lines the child prints on stdout once its prompt answers. */
  stdoutLines?: string[];
  /** How many well-formed rpc event LINES to print BEFORE the final answer, each built
   *  by the stub itself as `{type:"message_update",seq,pad}`. So a caller can hand the
   *  parent a stream past `ONE_SHOT_MAX_STDOUT_BYTES` — the shape a resumed session's
   *  replay arrives in, where every tool result appears in several events. Lines rather
   *  than a byte blob, because an rpc stream is newline-delimited JSON and a line the
   *  pump cannot terminate is a line it can never read. Size it with
   *  {@link pastCapFiller} / {@link subBoundFiller} rather than by hand. */
  fillerLines?: number;
  /** The width of each filler LINE (its trailing newline not counted), as the stub
   *  builds it. Required when `fillerLines` is — name it from {@link pastCapFiller} or
   *  {@link subBoundFiller} rather than by hand. */
  fillerWidth?: number;
  /** Lines the child writes to stderr, before anything else happens. */
  stderrLines?: string[];
  /** Milliseconds the in-flight "prompt" takes before its answer exists. */
  replyMs?: number;
  /** Exit code the child exits with. */
  exitCode?: number;
  /** Signal the child raises on itself before reading any prompt. */
  raiseSignal?: string;
  /** Exit with `exitCode` immediately, before reading any prompt. */
  exitBeforeAnswer?: boolean;
  /** Never answer and never exit — the child a bound has to end. */
  hang?: boolean;
  /** Path the child truncates and then appends its stdin to — the parent's
   *  prompt, verbatim, read back by {@link RpcStubStage.readPrompt}. */
  recordPrompt?: string;
  /** Print the stream the moment the prompt arrives, rather than `replyMs` after
   *  it — for a child whose stdout is a whole segment history (#2782), where the
   *  delay would make the parent read some segments and not others. */
  printOnPrompt?: boolean;
  /** Stay up when stdin ends instead of running pi's shutdown. The child whose
   *  LAST line was a retrying `agent_end`: pi is mid-retry there, so the real child
   *  does not exit on EOF and the parent's own backstop is what ends it (#2782). */
  exitOnEnd?: boolean;
};

/** The whole stub configuration this module writes for one case. */
type StubScript = StubConfig & { recordPrompt?: string };

/** The stage one test file runs its stub children on: a temp root, the stub
 *  installed as `PI_ENSEMBLE_PI_BIN`, and a `dispose` that undoes both. */
export type RpcStubStage = {
  dir: string;
  /** Name the stub as the child pi, scripted for one case. */
  installStub: (cfg: StubConfig) => string;
  /** What the last child read from stdin, or "" when none did. */
  readPrompt: () => string;
  dispose: () => void;
};

export function createRpcStubStage(label: string): RpcStubStage {
  const dir = mkdtempSync(path.join(tmpdir(), `${label}-`));
  const stubScript = path.join(dir, "pi");
  writeFileSync(stubScript, STUB_SOURCE, { mode: 0o755 });
  chmodSync(stubScript, 0o755);
  const PROMPT_FILE = path.join(dir, "prompt.txt");
  const CONFIG_FILE = path.join(dir, "cfg.json");
  let seq = 0;
  return {
    dir,
    installStub: (cfg: StubConfig) => {
      const script: StubScript = { replyMs: 0, exitCode: 0, ...cfg };
      if (script.recordPrompt === undefined) script.recordPrompt = PROMPT_FILE;
      // Refused here rather than in the child: a filler the stub cannot build a line for
      // is a mis-sized case, and a child that printed nothing would read as the arm the
      // row is not.
      if (script.fillerLines !== undefined && script.fillerLines > 0) {
        fillerPlan(script.fillerLines, script.fillerWidth ?? 0);
      }
      // A fresh file per install, so a case that asserts a child wrote nothing
      // cannot read the previous case's prompt back.
      const file = `${CONFIG_FILE}.${String(++seq)}`;
      writeFileSync(file, JSON.stringify(script));
      // Named in the same env scope as the ask that must use it (see
      // `lib/env-scope.ts`): a bare write here would outlive the block and leave
      // a later case talking to a stub scripted for someone else.
      process.env.PI_ENSEMBLE_PI_BIN = stubScript;
      process.env[RPC_STUB_CONFIG_ENV] = file;
      _resetPiBinaryCache();
      return stubScript;
    },
    readPrompt: (): string => {
      try {
        return readFileSync(PROMPT_FILE, "utf8");
      } catch {
        return "";
      }
    },
    dispose: () => {
      Reflect.deleteProperty(process.env, "PI_ENSEMBLE_PI_BIN");
      Reflect.deleteProperty(process.env, RPC_STUB_CONFIG_ENV);
      _resetPiBinaryCache();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
