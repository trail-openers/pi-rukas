/**
 * lens-model-slots — the bounds on concurrent lens children: one host-wide
 * (#1591), and an opt-in one per model (#1348).
 *
 * The code review starts every lens at once. Two things run out:
 *
 *   - The host. A lens can run the product's gate, so six lenses side by side
 *     can be six parallel test suites; in a container that exhausted
 *     `pids.max` and the runner's Bun aborted (#1591). The same host pool also
 *     admits the adversarial reviewer. Its bound comes from the host budget
 *     (`reviewerConcurrency`: CPUs, memory, temp space and the pid limit), or
 *     `PI_ENSEMBLE_LENS_CONCURRENCY` (`0` = unbounded). A large host's budget
 *     is above the roster size, so its fan-out is unchanged.
 *   - The provider. One that limits concurrent requests per model answers the
 *     surplus with a 429 or "no free slot", and the lens retries burn on it.
 *     `PI_ENSEMBLE_LENS_MODEL_CONCURRENCY` caps lens children on one resolved
 *     model; lenses on different models (`PI_ENSEMBLE_MODEL_LENS_<LENS>`)
 *     never share a slot. Unset or 0 means no bound.
 *
 * Both queue FIFO and are process-wide, so two concurrent reviews share them.
 * A lens takes its host slot first, then its model slot, always in that order,
 * so a full pool cannot deadlock. Neither is the spawn semaphore
 * (spawn-semaphore.ts), which bounds local processes for every role and stays
 * in force underneath.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { reviewerConcurrency } from "./host-resources.ts";
import { resolveModel } from "./models.ts";
import { trace } from "./trace.ts";
import type { DispatchResult } from "./types.ts";

/** Concurrent lens children allowed per model; 0 = unbounded (the default). */
export function lensModelConcurrency(): number {
  const raw = process.env.PI_ENSEMBLE_LENS_MODEL_CONCURRENCY;
  const n = raw === undefined || raw.trim() === "" ? 0 : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** The slot key: the model a lens child of `lens` resolves to. */
export function lensModelKey(lens: string): string {
  const c = resolveModel("code-review-specialist", undefined, lens);
  return `${c.provider ?? ""}/${c.model ?? "(Pi default)"}`;
}

/** The host-wide pool's key; no model key starts with a space. */
const HOST_KEY = " host";

/** Why a reviewer was not admitted: cancellation or no build capacity. */
export class ReviewerSlotError extends Error {
  constructor(
    readonly reason: "aborted" | "capacity",
    message: string,
  ) {
    super(message);
    this.name = "ReviewerSlotError";
  }
}

/** A failed dispatch for a reviewer that never reached its tree or process. */
export function reviewerSlotResult(role: string, error: ReviewerSlotError): DispatchResult {
  const aborted = error.reason === "aborted";
  return {
    role,
    ok: false,
    text: error.message,
    toolUses: [],
    ms: 0,
    exitCode: null,
    ...(aborted ? { killCause: "abort" as const } : {}),
  };
}

interface SlotWaiter {
  take: () => void;
  capacity: () => void;
}

interface Slots {
  active: number;
  waiting: SlotWaiter[];
  /** Live capacity for the host pool; model pools keep a fixed bound. */
  cap?: () => number;
}
const slots = new Map<string, Slots>();
// An outer lens/adversarial wrapper may already hold the host slot. The spawn
// choke point then reuses that hold instead of acquiring it a second time.
const hostSlotContext = new AsyncLocalStorage<true>();

/**
 * Take one slot of `key` (bound `cap`, 0 = unbounded for model pools), queueing FIFO when full.
 * Resolves to a release function, or undefined for an unbounded pool. Direct
 * reviewer dispatches reject an abort; lens-model admission continues
 * to its child so the existing aborted-result shaping still runs.
 */
type SlotRelease = () => void;

function capacityError(what: string): ReviewerSlotError {
  return new ReviewerSlotError(
    "capacity",
    `${what}: no temp-directory space or memory for a reviewer build`,
  );
}

/** Admit queued host reviewers against the latest budget, never a stale cap. */
function admitWaiting(key: string, s: Slots): void {
  if (s.cap === undefined) return;
  const cap = s.cap();
  if (cap === 0) {
    for (const waiter of s.waiting.splice(0)) waiter.capacity();
  } else {
    while (s.waiting.length > 0 && s.active < cap) {
      const next = s.waiting.shift();
      if (next === undefined) break;
      s.active += 1;
      next.take();
    }
  }
  if (s.active === 0 && s.waiting.length === 0) slots.delete(key);
}

function handoffSlot(key: string, s: Slots): void {
  if (s.cap !== undefined) {
    // Release first, then admit only while the current capacity allows it.
    s.active -= 1;
    admitWaiting(key, s);
    return;
  }
  const next = s.waiting.shift();
  if (next) next.take();
  else {
    s.active -= 1;
    if (s.active === 0) slots.delete(key);
  }
}

function releaseSlot(key: string, s: Slots): SlotRelease {
  return () => handoffSlot(key, s);
}

/** Take immediately when possible; only a full pool returns a promise. */
function takeSlot(
  key: string,
  cap: number,
  what: string,
  signal?: AbortSignal,
  dynamicCap?: () => number,
  continueOnAbort = false,
): SlotRelease | undefined | Promise<SlotRelease | undefined> {
  if (signal?.aborted) {
    if (continueOnAbort) return undefined;
    throw new ReviewerSlotError("aborted", `${what} aborted before admission`);
  }
  if (cap === 0) return undefined;
  const s = slots.get(key) ?? { active: 0, waiting: [] };
  if (dynamicCap !== undefined) s.cap = dynamicCap;
  slots.set(key, s);
  if (s.active >= cap) {
    trace(`lens-model-slots: ${what} (${s.active}/${cap} running)`);
    return new Promise<boolean>((resolve, reject) => {
      const take = () => {
        signal?.removeEventListener("abort", leave);
        if (signal?.aborted) {
          if (!continueOnAbort)
            reject(new ReviewerSlotError("aborted", `${what} aborted while queued`));
          // The previous holder already handed this waiter its slot. Pass that
          // slot on rather than leaving the pool counted as occupied.
          handoffSlot(key, s);
          if (continueOnAbort) resolve(false);
          return;
        }
        resolve(true);
      };
      const capacity = () => {
        signal?.removeEventListener("abort", leave);
        if (continueOnAbort && signal?.aborted) resolve(false);
        else reject(capacityError(what));
      };
      const leave = () => {
        const i = s.waiting.findIndex((waiter) => waiter.take === take);
        if (i >= 0) s.waiting.splice(i, 1);
        if (continueOnAbort) resolve(false);
        else reject(new ReviewerSlotError("aborted", `${what} aborted while queued`));
        admitWaiting(key, s);
      };
      s.waiting.push({ take, capacity });
      signal?.addEventListener("abort", leave, { once: true });
    }).then((took) => (took ? releaseSlot(key, s) : undefined));
  }
  s.active += 1;
  return releaseSlot(key, s);
}

function withHostSlot<T>(
  fn: () => Promise<T>,
  signal: AbortSignal | undefined,
  what: string,
  continueOnAbort = false,
): Promise<T> {
  if (signal?.aborted) {
    if (continueOnAbort) return fn();
    return Promise.reject(new ReviewerSlotError("aborted", `${what} aborted before admission`));
  }
  if (hostSlotContext.getStore()) return fn();
  const cap = reviewerConcurrency();
  if (cap === 0) return Promise.reject(capacityError(what));
  let taken: SlotRelease | undefined | Promise<SlotRelease | undefined>;
  try {
    taken = takeSlot(HOST_KEY, cap, what, signal, reviewerConcurrency, continueOnAbort);
  } catch (err) {
    return Promise.reject(err);
  }
  const run = (): Promise<T> => hostSlotContext.run(true, fn);
  if (typeof taken === "function" || taken === undefined) {
    if (continueOnAbort && signal?.aborted) return fn();
    // Do not yield before starting an immediately admitted child: its progress
    // observer must be attached before a budget can abort the parent signal.
    try {
      return run().finally(() => taken?.());
    } catch (err) {
      taken?.();
      return Promise.reject(err);
    }
  }
  return (async () => {
    const release = await taken;
    if (signal?.aborted) {
      release?.();
      if (continueOnAbort) return fn();
      throw new ReviewerSlotError("aborted", `${what} aborted while queued`);
    }
    if (release === undefined) return run();
    try {
      return await run();
    } finally {
      release();
    }
  })();
}

/** Run one reviewer in the host-wide pool shared by lens and adversarial reviews. */
export async function withHostReviewerSlot<T>(
  fn: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return withHostSlot(fn, signal, "reviewer waits for a host reviewer slot");
}

/** Run `fn` holding a host lens slot and one of the lens's model slots. */
export async function withLensModelSlot<T>(
  lens: string,
  fn: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  return withHostSlot(
    async () => {
      const cap = lensModelConcurrency();
      const key = cap === 0 ? "" : lensModelKey(lens);
      const releaseModel = await takeSlot(
        key,
        cap,
        `${lens} waits for ${key}`,
        signal,
        undefined,
        true,
      );
      try {
        return await fn();
      } finally {
        releaseModel?.();
      }
    },
    signal,
    `${lens} waits for a host lens slot`,
    true,
  );
}

/** Observability for tests: running and queued lens children on `lens`'s model. */
export function lensModelSlotStats(lens: string): { active: number; queued: number } {
  const s = slots.get(lensModelKey(lens));
  return { active: s?.active ?? 0, queued: s?.waiting.length ?? 0 };
}

/** Observability for tests: running and queued lens children host-wide. */
export function lensHostSlotStats(): { active: number; queued: number } {
  const s = slots.get(HOST_KEY);
  return { active: s?.active ?? 0, queued: s?.waiting.length ?? 0 };
}
