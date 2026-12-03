/**
 * lean-direct-early-record — what the record says about the early proof reviewer
 * (`lean-direct-early-review.ts`), so a reader can measure its cost and its saving.
 *
 * Two structured places, both written only with the switch on:
 *
 *  - `directVerify.earlyReview` on the `direct` step: `{bought: true, startedAt}` (the run clock) or
 *    `{bought: false, refused}` with the refusal's cause. It rides the gate's record because the
 *    reviewer runs beside that gate, and its rules live here, outside the capped lean tree.
 *  - `.pi/lean-state/<issue>-early-review.jsonl` beside the run record: one line per reviewer that ended
 *    its life, on every path — `claimed`, `discarded` (with why) or `aborted` (the run ended before the
 *    review claimed it: a publish error, a review that threw before its claim, any other end; `why`
 *    names the newest decided `direct`, `publish` or `review` step, e.g. `unclaimed at review:error`)
 *    — with the child's cost row when one ran. A claimed or discarded child's row is also on the review step's `dispatches`; an aborted one's is only here.
 *    The write is best-effort: a run never fails over it.
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { leanStateDir, leanStateFile } from "./lean/state-store.ts";
import type { DispatchUsageRow } from "./lean/step-budget.ts";

/** Why no reviewer was bought early, as the direct record names it. */
export const EARLY_REFUSALS = ["cores", "one-per-run", "verified", "no-proof-review"] as const;
export type EarlyRefusal = (typeof EARLY_REFUSALS)[number];

export type EarlyReviewRecord =
  | { bought: true; startedAt: number }
  | { bought: false; refused: EarlyRefusal };

/** Why `directVerify.earlyReview` is not one this run may carry, or `undefined`. */
export function earlyReviewProblem(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const v = value as Record<string, unknown>;
  const ok =
    typeof value === "object" &&
    value !== null &&
    (v.bought === true
      ? Number.isSafeInteger(v.startedAt) && (v.startedAt as number) >= 0
      : v.bought === false && EARLY_REFUSALS.includes(v.refused as EarlyRefusal));
  return ok
    ? undefined
    : "outcome directVerify.earlyReview must be {bought: true, startedAt} or {bought: false, refused}";
}

/** The field as the loader keeps it: rebuilt from the keys its rule admitted. */
export function earlyReviewField(value: unknown): { earlyReview?: EarlyReviewRecord } {
  if (value === undefined || earlyReviewProblem(value) !== undefined) return {};
  const v = value as EarlyReviewRecord;
  return {
    earlyReview: v.bought
      ? { bought: true, startedAt: v.startedAt }
      : { bought: false, refused: v.refused },
  };
}

/** The sidecar's path. */
export function earlyRecordPath(repoRoot: string, issue: number): string {
  return path.join(leanStateDir(repoRoot), `${String(issue)}-early-review.jsonl`);
}

/** One reviewer's end, appended to the sidecar. */
export function noteEarlyEnd(
  repoRoot: string,
  issue: number,
  line: {
    fate: "claimed" | "discarded" | "aborted";
    why?: string;
    head: string;
    startedAt: number;
    endedAt?: number;
    row?: DispatchUsageRow;
  },
): void {
  try {
    mkdirSync(leanStateDir(repoRoot), { recursive: true });
    appendFileSync(earlyRecordPath(repoRoot, issue), `${JSON.stringify({ issue, ...line })}\n`);
  } catch {
    // Best-effort: the run's own record never depends on it.
  }
}

/**
 * `<state>:<kind>` of the run's newest decided step on the reviewer's own path (`direct`, `publish`,
 * `review`): where the run left that path. `run-ended` without one.
 */
export function lastDecided(repoRoot: string, issue: number): string {
  try {
    const run = JSON.parse(readFileSync(leanStateFile(repoRoot, issue), "utf8")) as {
      steps?: { state?: string; outcome?: { kind?: string } }[];
    };
    const last = [...(run.steps ?? [])]
      .reverse()
      .find((s) => s.outcome !== undefined && PATH.includes(String(s.state)));
    return last === undefined ? "run-ended" : `${String(last.state)}:${String(last.outcome?.kind)}`;
  } catch {
    return "run-ended";
  }
}

const PATH = ["direct", "publish", "review"];

/** The run's own PR number, off the newest publish's `prUrl`. */
export function ownPrNumber(
  steps: readonly { state: string; outcome?: { prUrl?: string } }[],
): number | undefined {
  const url = [...steps].reverse().find((s) => s.state === "publish" && s.outcome?.prUrl)
    ?.outcome?.prUrl;
  const m = /\/(?:pull|merge_requests)\/(\d+)(?:\/|$)/.exec(url ?? "");
  return m === null ? undefined : Number(m[1]);
}

/**
 * The refs as the early start saw them, with publish's own change taken in: the run's branch on origin
 * and its tracking ref at `head`, and this run's own PR refs (its head at `head`, its merge ref at any
 * value), new or moved. Every other difference from `now` stays a difference.
 */
export function acceptPublish(
  early: ReadonlyMap<string, string>,
  now: ReadonlyMap<string, string>,
  o: { branch: string; head: string; pr: number | undefined },
): Map<string, string> {
  const out = new Map(early);
  const own = [`origin refs/heads/${o.branch}`, `local refs/remotes/origin/${o.branch}`];
  if (o.pr !== undefined)
    for (const kind of ["pull", "merge-requests"]) {
      own.push(`origin refs/${kind}/${String(o.pr)}/head`);
      const merge = `origin refs/${kind}/${String(o.pr)}/merge`;
      if (now.has(merge)) out.set(merge, now.get(merge) as string);
    }
  for (const k of own) if (now.get(k) === o.head) out.set(k, o.head);
  return out;
}
