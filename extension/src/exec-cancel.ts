import type { ExecFn } from "./worktree.ts";

/** The rejection used when a command is cancelled before it can finish. */
export function execAbortError(): Error {
  return Object.assign(new Error("command aborted"), { name: "AbortError" });
}

/**
 * Bind a command executor to a run's kill signal. The executor receives the signal so it can kill
 * the process; the race also stops callers whose injected executor does not implement it.
 */
export function execWithSignal(exec: ExecFn, signal: AbortSignal | undefined): ExecFn {
  if (signal === undefined) return exec;
  return (cmd, opts) => {
    // A caller may already have bound its own cancellation signal. Compose it with this wrapper's
    // signal instead of replacing it, so nested wrappers cannot strand the underlying process.
    const commandSignal =
      opts?.signal === undefined ? signal : AbortSignal.any([signal, opts.signal]);
    if (commandSignal.aborted) return Promise.reject(execAbortError());
    return new Promise((resolve, reject) => {
      let done = false;
      const cleanup = (): void => commandSignal.removeEventListener("abort", onAbort);
      const onAbort = (): void => {
        if (done) return;
        done = true;
        cleanup();
        reject(execAbortError());
      };
      commandSignal.addEventListener("abort", onAbort, { once: true });
      const settle = (callback: () => void): void => {
        if (done) return;
        done = true;
        cleanup();
        callback();
      };
      try {
        Promise.resolve(exec(cmd, { ...opts, signal: commandSignal })).then(
          (result) =>
            settle(() => {
              if (commandSignal.aborted) reject(execAbortError());
              else resolve(result);
            }),
          (err: unknown) =>
            settle(() => {
              if (commandSignal.aborted) reject(execAbortError());
              else reject(err);
            }),
        );
      } catch (err) {
        settle(() => reject(err));
      }
      if (commandSignal.aborted) onAbort();
    });
  };
}
