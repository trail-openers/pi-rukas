import type { ExecFn } from "./worktree.ts";

/** The rejection used when a command is cancelled before it can finish. */
export function execAbortError(): Error {
  return Object.assign(new Error("command aborted"), { name: "AbortError" });
}

/**
 * Bind a command executor to a run's kill signal and, optionally, a separate
 * cooperative signal. The executor receives each through its own channel; the
 * race also stops callers whose injected executor does not implement them.
 */
export function execWithSignal(
  exec: ExecFn,
  signal: AbortSignal | undefined,
  cooperativeSignal?: AbortSignal,
): ExecFn {
  if (signal === undefined && cooperativeSignal === undefined) return exec;
  const runSignal =
    signal === undefined
      ? cooperativeSignal
      : cooperativeSignal === undefined
        ? signal
        : AbortSignal.any([signal, cooperativeSignal]);
  return (cmd, opts) => {
    if (runSignal?.aborted) return Promise.reject(execAbortError());
    return new Promise((resolve, reject) => {
      let done = false;
      const cleanup = (): void => runSignal?.removeEventListener("abort", onAbort);
      const onAbort = (): void => {
        if (done) return;
        done = true;
        cleanup();
        reject(execAbortError());
      };
      runSignal?.addEventListener("abort", onAbort, { once: true });
      const settle = (callback: () => void): void => {
        if (done) return;
        done = true;
        cleanup();
        callback();
      };
      try {
        Promise.resolve(
          exec(cmd, {
            ...opts,
            ...(signal === undefined ? {} : { signal }),
            ...(cooperativeSignal === undefined ? {} : { cooperativeSignal }),
          }),
        ).then(
          (result) =>
            settle(() => {
              if (runSignal?.aborted) reject(execAbortError());
              else resolve(result);
            }),
          (err: unknown) =>
            settle(() => {
              if (runSignal?.aborted) reject(execAbortError());
              else reject(err);
            }),
        );
      } catch (err) {
        settle(() => reject(err));
      }
      if (runSignal?.aborted) onAbort();
    });
  };
}
