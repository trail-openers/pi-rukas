/**
 * lean-direct-early-review — `PI_ENSEMBLE_LEAN_DIRECT_EARLY_REVIEW`: the direct proof reviewer bought as
 * soon as the direct head exists, so it runs beside the direct gate instead of after it (#2676, #2800).
 *
 * Off by default; only the literal `"1"` turns it on, and off nothing here runs: the direct step buys
 * nothing early, and the review step's brief, record and reason are the serial ones byte for byte.
 *
 * On, the `direct` step calls {@link startEarlyReview} once its fold made the head and before its gate
 * starts, and never waits for the child: the step waits only for its gate. The child is the one the
 * review step would buy (`lean-direct-proof-reviewer.ts`), in its own scratch tree at the head, with its
 * own review clock entry (the `review` row's minutes run from the early start), briefed that the gate is
 * still running. The handle lives in this process only, so a crash or a resume buys a fresh reviewer.
 *
 * Bound: one early reviewer per run (a run is one `runLean`; its end releases the bound), and only
 * where `hostBudget().cpus` — the CORE COUNT this process may use, cgroup-aware — is at least
 * {@link EARLY_REVIEW_MIN_CPUS}. It is not a reading of load, and not shared between runs: two runs on
 * one host each buy one. There is no clock of its own.
 *
 * Shared dependencies: the scratch tree is provisioned like every proof scratch tree
 * (`provisionWorktree`): the project's dependency directories (`node_modules`, a virtualenv, …) are
 * SYMLINKS to the run repo's, the same ones the run's worktree — where the gate is running — links to.
 * A reviewer that installs into them writes into what the gate is using at that moment. The serial
 * reviewer shares them too, but never while the gate runs. They are not made read-only (that would
 * change the gate's own tree) nor copied (a copy of a virtualenv or `node_modules` per run is not small).
 *
 * The review step ({@link claimEarlyReview}) claims the reply only when head, base, issue body and config
 * are the ones it was bought for, when no ref moved but publish's own (`acceptPublish`), and when the
 * child answered within its bounds. Otherwise it aborts the child, deletes its scratch tree, bills its
 * row and reviews serially, once, with `earlyDiscarded=<why>` on the reason. The driver's checks, the base
 * runs and the fix loop stay in the review step, after the gate. The reason carries
 * `earlyStartedAt=<ms> earlyEndedAt=<ms>` (the run clock) on a claim, and `earlyReview=none` when
 * nothing was bought; the engine's `finally` ({@link endEarlyReview}) aborts an unclaimed one. Every end
 * is also recorded (`lean-direct-early-record.ts`).
 */
import { hostBudget } from "./host-resources.ts";
import {
  type EarlyRefusal,
  type EarlyReviewRecord,
  acceptPublish,
  lastDecided,
  noteEarlyEnd,
  ownPrNumber,
} from "./lean-direct-early-record.ts";
import { directProofClock } from "./lean-direct-proof-clock.ts";
import {
  closeScratch,
  openScratch,
  refsMoved,
  refsSnapshot,
} from "./lean-direct-proof-review-tree.ts";
import { leanDirectProofReviewEnabled } from "./lean-direct-proof-review.ts";
import { buyProofReviewer, proofReviewerRow } from "./lean-direct-proof-reviewer.ts";
import { leanDirectReviewEnabled } from "./lean-direct-review-switch.ts";
import { runConfig } from "./lean-unprepared.ts";
import type { WorkConfig } from "./lean/config.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { type DispatchUsageRow, budgetFor } from "./lean/step-budget.ts";
import { trace } from "./trace.ts";
import type { DispatchResult } from "./types.ts";
import { worktreePath } from "./worktree.ts";

/** Whether the proof reviewer is bought beside the direct gate. Only `"1"` turns it on. */
export function leanDirectEarlyReviewEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_EARLY_REVIEW === "1";
}

/** The fewest cores this process may use for the reviewer to run beside the gate. */
export const EARLY_REVIEW_MIN_CPUS = 4;

export type EarlyStart =
  | { started: true; startedAt: number }
  | { started: false; why: EarlyRefusal | "off" };

/** The direct record's field for a start; `undefined` with the switch off. */
export function earlyReviewRecord(s: EarlyStart): EarlyReviewRecord | undefined {
  if (s.started) return { bought: true, startedAt: s.startedAt };
  return s.why === "off" ? undefined : { bought: false, refused: s.why };
}

/** What the child came back with, or why there is no child to read. */
type Bought = { result: DispatchResult; bad: boolean; endedAt: number } | { failed: string };

interface Handle {
  head: string;
  base: string;
  issueBody: string;
  /** The config it was bought under, as JSON; `undefined` when it could not be read. */
  config: Promise<string | undefined>;
  /** The refs before the child ran. */
  before: Promise<Map<string, string>>;
  startedAt: number;
  scratch: string;
  abort: AbortController;
  bought: Promise<Bought>;
}

const handles = new Map<string, Handle>();
const spent = new Set<string>();
const keyOf = (repoRoot: string, issue: number): string => `${repoRoot}\0${String(issue)}`;

/** Buy the reviewer at `head` and return at once; the child's answer waits in this process. */
export function startEarlyReview(
  ctx: HandlerCtx,
  deps: ReviewDeps,
  head: string,
  issueBody: string,
  cpus: number = hostBudget().cpus,
): EarlyStart {
  const no = (why: EarlyRefusal): EarlyStart => {
    trace(`lean/direct: no early proof reviewer (${why})`);
    return { started: false, why };
  };
  if (!leanDirectEarlyReviewEnabled()) return { started: false, why: "off" };
  if (!leanDirectProofReviewEnabled() || !leanDirectReviewEnabled()) return no("no-proof-review");
  if (ctx.steps.some((s) => s.state === "verify" && s.outcome !== undefined)) return no("verified");
  const key = keyOf(ctx.repoRoot, ctx.issue);
  if (spent.has(key)) return no("one-per-run");
  if (cpus < EARLY_REVIEW_MIN_CPUS) return no("cores");
  spent.add(key);
  const { repoRoot, issue } = ctx;
  const base = ctx.run.baseSha;
  const startedAt = ctx.now();
  const scratch = worktreePath(repoRoot, `lean-${String(issue)}-proof-${String(startedAt)}`);
  const abort = new AbortController();
  const config = deps.loadConfig(repoRoot, base).then(
    (read) => runConfig(ctx.steps, read),
    () => undefined,
  );
  const before = refsSnapshot(deps, repoRoot, issue);
  // Its own review clock entry: the `review` row's minutes run from this start.
  const entry = { key: `${String(issue)}:review:early`, state: "review" as const, startedAt };
  const clockCtx = { ...ctx, steps: [...ctx.steps, entry] };
  const bought = (async (): Promise<Bought> => {
    const c = await config;
    if (c === undefined) return { failed: "config-unread" };
    await before;
    if (abort.signal.aborted) return { failed: "aborted" };
    if (!(await openScratch(deps, repoRoot, scratch, head))) return { failed: "no-scratch" };
    if (abort.signal.aborted) return { failed: "aborted" };
    const clock = directProofClock(clockCtx, budgetFor(c, "review"));
    if (clock.stopped() !== undefined) return { failed: "clock" };
    const { result, fired } = await buyProofReviewer({
      deps,
      repoRoot,
      issue,
      issueBody,
      run: ctx.run,
      base,
      head,
      directVerify: undefined,
      gateRunning: true,
      testRunner: c.verify.test,
      scratch,
      arm: clock.arm,
      rows: [],
      signal: abort.signal,
    });
    // A child its bound or an error ended is not a review: the review step reviews serially instead.
    const bad =
      fired !== undefined ||
      !result.ok ||
      result.killCause !== undefined ||
      result.errorStop !== undefined;
    return { result, bad, endedAt: ctx.now() };
  })().catch((err: unknown): Bought => {
    trace(
      `lean/direct: the early proof reviewer failed (${String((err as Error)?.message ?? err)})`,
    );
    return { failed: "failed" };
  });
  handles.set(key, {
    head,
    base,
    issueBody,
    config: config.then((c) => (c === undefined ? undefined : JSON.stringify(c))),
    before,
    startedAt,
    scratch,
    abort,
    bought,
  });
  trace(`lean/direct: early proof reviewer bought at ${head.slice(0, 12)}`);
  return { started: true, startedAt };
}

/** What the review step reads off a claimed reviewer. */
export interface ClaimedReview {
  result: DispatchResult;
  scratch: string;
  stamp: number;
}

/** Stop the child, wait for it, delete its tree, record its end; its row, if it ran, onto `rows`. */
async function discard(
  h: Handle,
  o: { repoRoot: string; issue: number; fate: "discarded" | "aborted"; why: string },
  rows: DispatchUsageRow[] | undefined,
): Promise<void> {
  h.abort.abort();
  const b = await h.bought;
  const row = "result" in b ? proofReviewerRow(b.result) : undefined;
  if (row !== undefined) rows?.push(row);
  closeScratch(h.scratch);
  noteEarlyEnd(o.repoRoot, o.issue, {
    fate: o.fate,
    why: o.why,
    head: h.head,
    startedAt: h.startedAt,
    ...("result" in b ? { endedAt: b.endedAt } : {}),
    ...(row === undefined ? {} : { row }),
  });
}

/**
 * The review step's claim, asked before it buys its own reviewer. `stop` is the review's own stop, and
 * `snap` its refs as it starts (read only when there is a reviewer to claim); `tag` rides the reason on every arm ("" with the switch off). A claimed
 * child's row is the review step's to bill, as its own reviewer's is.
 */
export async function claimEarlyReview(
  ctx: HandlerCtx,
  id: { head: string; issueBody: string; config: WorkConfig; branch: string },
  snap: () => Promise<ReadonlyMap<string, string>>,
  rows: DispatchUsageRow[],
  stop: string | undefined,
): Promise<{ tag: string; claimed?: ClaimedReview }> {
  const { repoRoot, issue } = ctx;
  const key = keyOf(repoRoot, issue);
  const h = handles.get(key);
  if (h === undefined) return { tag: leanDirectEarlyReviewEnabled() ? " earlyReview=none" : "" };
  handles.delete(key);
  const config = await h.config;
  const gone = async (why: string) => {
    await discard(h, { repoRoot, issue, fate: "discarded", why }, rows);
    return { tag: ` earlyDiscarded=${why}` };
  };
  if (stop !== undefined) return gone("stopped");
  if (h.head !== id.head) return gone("head");
  if (h.base !== ctx.run.baseSha) return gone("base");
  if (h.issueBody !== id.issueBody) return gone("issue-body");
  if (config === undefined) return gone("config-unread");
  if (config !== JSON.stringify(id.config)) return gone("config");
  // A ref that moved, other than by publish's own push, is not this review's to report: a reused PR,
  // a third party or a sibling run moved it, so the early reply is dropped and the review starts fresh.
  const pr = ownPrNumber(ctx.steps);
  const now = await snap();
  const seen = acceptPublish(await h.before, now, { branch: id.branch, head: id.head, pr });
  if (refsMoved(seen, now, id.branch) !== undefined) return gone("refs");
  const b = await h.bought;
  if (!("result" in b)) return gone(b.failed);
  if (b.bad) return gone("failed");
  noteEarlyEnd(repoRoot, issue, {
    fate: "claimed",
    head: h.head,
    startedAt: h.startedAt,
    endedAt: b.endedAt,
    row: proofReviewerRow(b.result),
  });
  return {
    tag: ` earlyStartedAt=${String(h.startedAt)} earlyEndedAt=${String(b.endedAt)}`,
    claimed: { result: b.result, scratch: h.scratch, stamp: h.startedAt },
  };
}

/** The run's end: an unclaimed reviewer is aborted, its tree deleted and its end recorded. */
export async function endEarlyReview(repoRoot: string, issue: number): Promise<void> {
  const key = keyOf(repoRoot, issue);
  spent.delete(key);
  const h = handles.get(key);
  if (h === undefined) return;
  handles.delete(key);
  const why = `unclaimed at ${lastDecided(repoRoot, issue)}`;
  await discard(h, { repoRoot, issue, fate: "aborted", why }, undefined).catch(() => {});
}
