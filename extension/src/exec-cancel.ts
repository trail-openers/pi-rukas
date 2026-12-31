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
    if (signal.aborted) return Promise.reject(execAbortError());
    return new Promise((resolve, reject) => {
      let done = false;
      const cleanup = (): void => signal.removeEventListener("abort", onAbort);
      const onAbort = (): void => {
        if (done) return;
        done = true;
        cleanup();
        reject(execAbortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      const settle = (callback: () => void): void => {
        if (done) return;
        done = true;
        cleanup();
        callback();
      };
      try {
        Promise.resolve(exec(cmd, { ...opts, signal })).then(
          (result) =>
            settle(() => {
              if (signal.aborted) reject(execAbortError());
              else resolve(result);
            }),
          (err: unknown) =>
            settle(() => {
              if (signal.aborted) reject(execAbortError());
              else reject(err);
            }),
        );
      } catch (err) {
        settle(() => reject(err));
      }
      if (signal.aborted) onAbort();
    });
  };
}
