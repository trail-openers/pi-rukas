/**
 * lean-direct-attempts-cross — bounded execution and scratch reuse for the attempts cross-check.
 *
 * A cell is a disposable copy of ONE provisioned scratch tree. Copying the tree keeps its git
 * metadata and provisioned files, but gives every cell its own working files; no cell overlays
 * another cell's snapshot. The copy is deliberately a filesystem copy, not another `git clone` or
 * setup-hook run.
 */
import type { Cell } from "./lean-direct-attempts.ts";
import { directGateReserveMs } from "./lean-direct-gate-wall.ts";
import { handoffAllowanceMs } from "./lean/deadline.ts";
import type { Proof } from "./lean/specify-proof.ts";
import { traceWarn } from "./trace.ts";

/** Maximum cells that may be provisioned and running at once. */
export const CROSS_CHECK_CELL_WIDTH = 4;
/** Maximum test-file processes across all cells, independently of the cell width. */
export const CROSS_CHECK_FILE_WIDTH = 4;
/** Default whole-cross-check wall when the host run has no deadline. */
export const CROSS_CHECK_WALL_MS = 10 * 60_000;

const WALL_ENV = "PI_ENSEMBLE_LEAN_ATTEMPTS_CROSS_CHECK_WALL_MS";

/** The operator wall, or the default bound. A non-positive or invalid value cannot remove the bound. */
export function crossCheckWallMs(): number {
  const raw = process.env[WALL_ENV]?.trim();
  if (raw === undefined || raw === "" || raw === "0") return CROSS_CHECK_WALL_MS;
  const n = /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
  if (Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647) return n;
  traceWarn(
    `${WALL_ENV}="${raw}" is not a whole number of ms — using the default cross-check wall`,
  );
  return CROSS_CHECK_WALL_MS;
}

/** A FIFO limiter for asynchronous tasks. */
export interface TaskLimiter {
  run<T>(fn: () => Promise<T>): Promise<T>;
}

/** Make a limiter; invalid widths fail safe to one rather than becoming unbounded. */
export function taskLimiter(width: number): TaskLimiter {
  const cap = Number.isFinite(width) && width >= 1 ? Math.floor(width) : 1;
  let active = 0;
  const waiting: Array<() => void> = [];
  return {
    async run<T>(fn: () => Promise<T>): Promise<T> {
      // A released slot is reserved for the oldest waiter before it resumes. New arrivals therefore
      // cannot slip ahead of the FIFO queue and exceed the cap.
      if (active >= cap || waiting.length > 0)
        await new Promise<void>((resolve) => waiting.push(resolve));
      else active++;
      try {
        return await fn();
      } finally {
        active--;
        const next = waiting.shift();
        if (next !== undefined) {
          active++;
          next();
        }
      }
    },
  };
}

/** Run every item through one shared limiter, retaining input order in the result. */
export async function mapBounded<T, R>(
  items: readonly T[],
  fn: (item: T) => Promise<R>,
  limiter: TaskLimiter,
): Promise<R[]> {
  // Only two items per caller may be outstanding. With the four-slot file limiter, one cell with a
  // large test set therefore cannot enqueue the whole set ahead of every other cell; each cell can
  // still run two of its own files concurrently. A rejection is held until all sibling tasks settle.
  const settled: Array<PromiseSettledResult<R> | undefined> = new Array(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      const item = items[i] as T;
      try {
        settled[i] = { status: "fulfilled", value: await limiter.run(() => fn(item)) };
      } catch (reason) {
        settled[i] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, items.length) }, async () => await worker()));
  const values: R[] = [];
  for (const result of settled) {
    if (result === undefined) throw new Error("a bounded map task did not settle");
    if (result.status === "rejected") throw result.reason;
    values.push(result.value);
  }
  return values;
}

/** Run a cell's files through the shared file limiter and classify them in input order. */
export async function runAttemptFilesBounded(
  files: readonly string[],
  run: (file: string) => Promise<Proof>,
  onError: (file: string, proof: Proof) => void,
  limiter: TaskLimiter,
): Promise<Cell> {
  const proofs = await mapBounded(files, run, limiter);
  let result: Cell = "pass";
  for (const [i, proof] of proofs.entries()) {
    if (proof.kind === "green") continue;
    if (proof.kind === "red") {
      if (result !== "error") result = "fail";
      continue;
    }
    result = "error";
    onError(files[i] ?? "", proof);
  }
  return result;
}

export { copyScratchCell, removeScratchCell } from "./lean-direct-attempts-copy.ts";

/** The clock shared by every cell, including cells still queued behind the width limit. */
export interface CrossCheckClock {
  signal: AbortSignal;
  remainingMs: () => number;
  expired: () => boolean;
  dispose: () => void;
}

/** A wall for the whole cross-check, also clamped by the host deadline when one exists. */
export function crossCheckClock(
  ctx: { run: { deadlineMs: number | undefined }; now: () => number },
  wallMs: number = crossCheckWallMs(),
  onExpire?: () => void,
): CrossCheckClock {
  const controller = new AbortController();
  const started = ctx.now();
  const deadlineLeft = (): number => {
    const deadline = ctx.run.deadlineMs;
    if (deadline === undefined) return Number.POSITIVE_INFINITY;
    return deadline - ctx.now() - handoffAllowanceMs() - directGateReserveMs(deadline, ctx.now());
  };
  const remainingMs = (): number => Math.min(wallMs - (ctx.now() - started), deadlineLeft());
  const initial = remainingMs();
  const expire = (): void => {
    if (controller.signal.aborted) return;
    controller.abort();
    onExpire?.();
  };
  const timer = Number.isNaN(initial)
    ? setTimeout(expire, 0)
    : Number.isFinite(initial)
      ? setTimeout(expire, Math.max(0, initial))
      : undefined;
  return {
    signal: controller.signal,
    remainingMs,
    expired: () => controller.signal.aborted || Number.isNaN(remainingMs()) || remainingMs() <= 0,
    dispose: () => {
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}
