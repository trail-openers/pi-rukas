#!/usr/bin/env bun
/**
 * lib/rpc-oneshot-child-fixture — the fake child the `rpc-oneshot-child` pump suite
 * drives the real `runOneShotChild` with.
 *
 * Three `PassThrough`s plus the two events Node emits exactly once. The status a run
 * reports has to come from an event the way a real child gives it — not from a field on
 * the handle — because that is the only reading a killed or never-started child can
 * produce, and it is what the rows are about. Lives in `lib/` and never runs on its own:
 * the CI glob only runs `test-*.ts`.
 */

import { PassThrough } from "node:stream";

/** The `agent_end` line the pump's rows hand it — the one event that means the child
 *  has answered. */
export function agentEnd(text: string): string {
  return JSON.stringify({
    type: "agent_end",
    messages: [{ role: "assistant", content: [{ type: "text", text }] }],
  });
}

/** Let every `write` reach a pump as a `data` event. A `PassThrough` with no reader
 *  queues what is written and emits it on a later tick, so a row that asserted straight
 *  after its writes would be reading a pump that had not seen them — with a past-cap
 *  volume that gap is most of the row. One macrotask boundary per drain is enough
 *  because the writes are already queued. */
export const drain = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

export function fakeChild(): {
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
  // `writableEnded` is what `end()` sets synchronously; the `finish` event only fires
  // once the stream has flushed, which a PassThrough with no reader does on a later
  // tick. A row that asked for the event would be timing-dependent.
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
