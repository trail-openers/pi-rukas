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
 * mid-prompt. A parent that ends stdin at once therefore sees no answer; a
 * parent that keeps it open until the `agent_end` line arrives sees the reply.
 *
 * The parent side of the same contract lives in `src/rpc-oneshot-child.ts`.
 */

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { _resetPiBinaryCache } from "../../src/pi-binary-resolve.ts";

/** The `agent_end` carrying one assistant reply — the stream shape every re-ask
 *  reader takes its answer from. */
export function agentEndLine(text: string): string {
  return JSON.stringify({
    type: "agent_end",
    messages: [{ role: "assistant", content: [{ type: "text", text }] }],
  });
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
function printAnswer() {
  if (answered) return;
  answered = true;
  // The filler first: a chatty resumed session passes the parent's cap long before
  // its final agent_end, and these lines are what put a stub child past it.
  for (let i = 0; i < (cfg.fillerLines || 0); i++) write(cfg.fillerLine + i + "}\\n");
  for (const line of cfg.stdoutLines || []) write(line + "\\n");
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
  setTimeout(() => {
    // The shutdown already won: pi had exited, so the answer never reaches the
    // parent. Printing it anyway keeps the arm honest about what was written.
    printAnswer();
  }, cfg.replyMs);
});
process.stdin.on("end", () => {
  ended = true;
  // pi's rpc mode runs shutdown() here — dispose, then exit — and does not wait
  // for the in-flight prompt.
  if (!cfg.hang && !answered) process.exit(cfg.exitCode);
});
`;

export type StubConfig = {
  /** Lines the child prints on stdout once its prompt answers. */
  stdoutLines?: string[];
  /** How many well-formed rpc event LINES to print BEFORE the final answer. Each is
   *  `fillerLine` with its sequence number and the closing brace appended, so a caller
   *  can hand the parent a stream past `ONE_SHOT_MAX_STDOUT_BYTES` — the shape a
   *  resumed session's replay arrives in, where every tool result appears in several
   *  events. Lines rather than a byte blob, because an rpc stream is newline-delimited
   *  JSON and a line the pump cannot terminate is a line it can never read. */
  fillerLines?: number;
  /** The JSON prefix of each filler line, closed by the stub's sequence number and
   *  brace. Sized by the caller so the filler reaches the volume it needs. */
  fillerLine?: string;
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
