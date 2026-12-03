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
 * Bound: one early reviewer per run, and only on a host with at least {@link EARLY_REVIEW_MIN_CPUS} cores
 * (`hostBudget().cpus`, cgroup-aware); there is no clock of its own.
 *
 * The review step ({@link claimEarlyReview}) claims the reply only when head, base, issue body and config
 * are the ones it was bought for; otherwise it aborts the child, deletes its scratch tree, bills its row
 * and reviews serially, with `earlyDiscarded=<why>` on the reason. A claimed review's ref guard starts
 * from the refs as the early start saw them, with publish's own change accepted (the branch and its
 * tracking ref at the head, a forge's new PR refs); any other change is the review's usual `review
 * incomplete`. The driver's checks, the base runs and the fix loop all stay in the review step, after
 * the gate. The reason carries `earlyStartedAt=<ms> earlyEndedAt=<ms>` (the run clock) on a claim, and
 * `earlyReview=none` when nothing was bought; the engine's `finally` ({@link endEarlyReview}) aborts an
 * unclaimed one, whose cost then reaches no record.
 */
import { hostBudget } from "./host-resources.ts";
import { directProofClock } from "./lean-direct-proof-clock.ts";
import { closeScratch, openScratch, refsSnapshot } from "./lean-direct-proof-review-tree.ts";
import { leanDirectProofReviewEnabled } from "./lean-direct-proof-review.ts";
import { buyProofReviewer, proofReviewerRow } from "./lean-direct-proof-reviewer.ts";
import { leanDirectReviewEnabled } from "./lean-direct-review-switch.ts";
import { runConfig } from "./lean-unprepared.ts";
import type { WorkConfig } from "./lean/config.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { type BudgetFired, type DispatchUsageRow, budgetFor } from "./lean/step-budget.ts";
import { trace } from "./trace.ts";
import type { DispatchResult } from "./types.ts";
import { worktreePath } from "./worktree.ts";

/** Whether the proof reviewer is bought beside the direct gate. Only `"1"` turns it on. */
export function leanDirectEarlyReviewEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_EARLY_REVIEW === "1";
}

/** The fewest cores a host must have for the reviewer to run beside the gate. */
export const EARLY_REVIEW_MIN_CPUS = 4;

export type EarlyStart = { started: true } | { started: false; why: string };

/** What the child came back with, or why there is no child to read. */
type Bought =
  | { result: DispatchResult; fired: BudgetFired | undefined; ended: string; endedAt: number }
  | { failed: string; result?: undefined };

interface Handle {
  head: string;
  base: string;
  issueBody: string;
  /** The config it was bought under, as JSON; `undefined` when it could not be read. */
  config: Promise<string | undefined>;
  /** The refs before the child ran. */
  before: Promise<Map<string, string> | undefined>;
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
  const no = (why: string): EarlyStart => {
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
  const before = refsSnapshot(deps, repoRoot, issue).catch(() => undefined);
  // Its own review clock entry: the `review` row's minutes run from this start.
  const entry = { key: `${String(issue)}:review:early`, state: "review" as const, startedAt };
  const clockCtx = { ...ctx, steps: [...ctx.steps, entry] };
  const bought = (async (): Promise<Bought> => {
    const c = await config;
    if (c === undefined) return { failed: "config-unread" };
    if ((await before) === undefined) return { failed: "refs-unread" };
    if (abort.signal.aborted) return { failed: "aborted" };
    if (!(await openScratch(deps, repoRoot, scratch, head))) return { failed: "no-scratch" };
    if (abort.signal.aborted) return { failed: "aborted" };
    const clock = directProofClock(clockCtx, budgetFor(c, "review"));
    if (clock.stopped() !== undefined) return { failed: "stopped" };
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
    return { result, fired, ended: clock.ended(), endedAt: ctx.now() };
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
  return { started: true };
}

/** What the review step reads off a claimed reviewer. */
export interface ClaimedReview {
  result: DispatchResult;
  fired: BudgetFired | undefined;
  /** The deadline's clause, when the deadline's bound ended the child. */
  ended: string;
  before: Map<string, string>;
  scratch: string;
  stamp: number;
}

/** Stop the child, wait for it, delete its tree; its row, when it ran, goes onto `rows`. A claimed
 *  child's row is the review step's to bill, as its own reviewer's is. */
async function discard(h: Handle, rows: DispatchUsageRow[] | undefined): Promise<void> {
  h.abort.abort();
  const b = await h.bought;
  if (b.result !== undefined) rows?.push(proofReviewerRow(b.result));
  closeScratch(h.scratch);
}

/**
 * The review step's claim, asked before it buys its own reviewer. `stop` is the review's own stop, which
 * discards too. `tag` rides the reason on every arm ("" with the switch off).
 */
export async function claimEarlyReview(
  ctx: HandlerCtx,
  id: { head: string; issueBody: string; config: WorkConfig },
  rows: DispatchUsageRow[],
  stop: string | undefined,
): Promise<{ tag: string; claimed?: ClaimedReview }> {
  const key = keyOf(ctx.repoRoot, ctx.issue);
  const h = handles.get(key);
  if (h === undefined) return { tag: leanDirectEarlyReviewEnabled() ? " earlyReview=none" : "" };
  handles.delete(key);
  const why =
    stop !== undefined
      ? "stopped"
      : h.head !== id.head
        ? "head"
        : h.base !== ctx.run.baseSha
          ? "base"
          : h.issueBody !== id.issueBody
            ? "issue-body"
            : (await h.config) !== JSON.stringify(id.config)
              ? "config"
              : undefined;
  const gone = async (w: string) => {
    await discard(h, rows);
    return { tag: ` earlyDiscarded=${w}` };
  };
  if (why !== undefined) return gone(why);
  const b = await h.bought;
  const before = await h.before;
  if (b.result === undefined || before === undefined)
    return gone(b.result === undefined ? b.failed : "refs-unread");
  return {
    tag: ` earlyStartedAt=${String(h.startedAt)} earlyEndedAt=${String(b.endedAt)}`,
    claimed: { ...b, before, scratch: h.scratch, stamp: h.startedAt },
  };
}

/**
 * The refs a claimed review's guard starts from: the early start's, with publish's own change taken in
 * — the run's branch on origin and its tracking ref at `head`, and a PR ref the forge added. Anything
 * else that differs from `now` is a move the review reports.
 */
export function acceptPublish(
  early: ReadonlyMap<string, string>,
  now: ReadonlyMap<string, string>,
  branch: string,
  head: string,
): Map<string, string> {
  const out = new Map(early);
  for (const k of [`origin refs/heads/${branch}`, `local refs/remotes/origin/${branch}`])
    if (now.get(k) === head) out.set(k, head);
  for (const [k, v] of now)
    if (!early.has(k) && /^origin refs\/(pull|merge-requests)\/\d+\/(head|merge)$/.test(k))
      out.set(k, v);
  return out;
}

/** The run's end: an unclaimed reviewer is aborted and its tree deleted; the run's one is released. */
export async function endEarlyReview(repoRoot: string, issue: number): Promise<void> {
  const key = keyOf(repoRoot, issue);
  spent.delete(key);
  const h = handles.get(key);
  if (h === undefined) return;
  handles.delete(key);
  await discard(h, undefined).catch(() => {});
}
