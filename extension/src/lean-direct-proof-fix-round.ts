/**
 * lean-direct-proof-fix-round — what one proof-fix round does after its fixer answered, and the rules
 * that judge it (`lean-direct-proof-fix.ts`, #2751): the source-only fold, the re-run of every tracked
 * check, the revert rule, the direct gate's rule, and the push and origin read through the network-git
 * wrapper.
 */
import { normaliseDirectBuild } from "./lean-direct-fold.ts";
import type { ProofEvidence, ProofRunRecord } from "./lean-direct-proof-record.ts";
import {
  type CheckState,
  type ProofClock,
  type ProofFinding,
  checkState,
  proofClock,
} from "./lean-direct-proof-review-checks.ts";
import { layChecks } from "./lean-direct-proof-review-tree.ts";
import { type DirectVerify, directVerifyOutcome } from "./lean-direct-verify.ts";
import type { WorkConfig } from "./lean/config.ts";
import { protectedPathsOf } from "./lean/config.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { gitQuiet } from "./lean/specify-reset.ts";
import { netRefProblem, runNetGit } from "./work-driver-net-git.ts";

/** The gate as the loop compares it: the verdict and the legs' words. */
export type GateRead = Pick<DirectVerify, "verdict" | "reason" | "redAtHead">;

/** What a round reads from the loop. */
export interface RoundCtx {
  ctx: HandlerCtx;
  deps: ReviewDeps;
  config: WorkConfig;
  branch: string;
  scratch: string;
  checks: ReadonlyMap<string, Buffer>;
  env: NodeJS.ProcessEnv;
  stopped: () => string | undefined;
  /** Where each round's per-check reading is recorded (#2758); record-only. */
  evidence?: ProofEvidence;
}

/**
 * A check clock for one pass, under the step's own stop (no fixed total since #2759).
 */
export function passClock(r: Pick<RoundCtx, "stopped">): ProofClock {
  return proofClock(r.stopped);
}

/** Fold the round's tree, source only; the new head, or why there is none (`""`: no change). */
export async function foldRound(
  r: RoundCtx,
  wt: string,
  headBefore: string,
  round: number,
): Promise<string | { why: string }> {
  try {
    const report = await normaliseDirectBuild({
      exec: r.deps.exec,
      wt,
      repoRoot: r.ctx.repoRoot,
      branch: r.branch,
      headBefore,
      attempt: round,
      issue: r.ctx.issue,
      verify: r.config.verify,
      protected: [...(protectedPathsOf(r.config) ?? []), ...r.checks.keys()],
    });
    if (report.files.length === 0) return { why: "" };
  } catch (err) {
    return { why: `the fold refused the fixer's tree: ${(err as Error).message}` };
  }
  const head = (await gitQuiet(r.deps.exec, wt, ["rev-parse", "HEAD"]))?.stdout.trim() ?? "";
  return /^[0-9a-f]{40}$/.test(head) && head !== headBefore
    ? head
    : { why: "the fold left no new commit" };
}

/** The paths `head` changes against the run's base, or `undefined` when git cannot say. */
async function deltaPaths(r: RoundCtx, wt: string, head: string): Promise<string[] | undefined> {
  const out = await gitQuiet(r.deps.exec, wt, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    r.ctx.run.baseSha,
    head,
  ]);
  return out?.stdout.split("\0").filter((p) => p !== "");
}

/**
 * Why the round reads as a revert, or `undefined`. A blocking check is green at the base, so putting
 * the change back turns it green: a round after which a file `delivered` changed has its base content
 * again (or is absent again) is no fix. It reads whole files: undoing some hunks of a file, or
 * rewriting the old behaviour in other words, passes here and is left to the guards and the gate.
 */
export async function revertProblem(
  r: RoundCtx,
  wt: string,
  delivered: string,
  newHead: string,
): Promise<string | undefined> {
  const was = await deltaPaths(r, wt, delivered);
  const now = await deltaPaths(r, wt, newHead);
  if (was === undefined || now === undefined)
    return "the change against the base could not be read";
  const kept = new Set(now);
  const back = was.filter((p) => !kept.has(p));
  return back.length === 0
    ? undefined
    : `files the delivered head changed are back to their base content: ${back.join(", ")}`;
}

/**
 * Each finding's check state at `head`, run in the scratch tree with only the checks laid; one entry
 * per check path. A string is why the runs could not finish. Each reading is recorded as `round`'s.
 */
export async function statesAt(
  r: RoundCtx,
  head: string,
  findings: readonly ProofFinding[],
  round: number,
): Promise<Map<string, CheckState> | string> {
  if (!(await layChecks(r.deps, r.ctx.repoRoot, r.scratch, head, r.checks))) {
    const why = `the scratch tree could not be put at ${head.slice(0, 12)}`;
    for (const f of findings)
      r.evidence?.round(f, { round, head, state: "lay-failed", why, runs: [] });
    return why;
  }
  const clock = passClock(r);
  const states = new Map<string, CheckState>();
  for (const f of findings) {
    if (states.has(f.check)) continue;
    const runs: ProofRunRecord[] = [];
    const s = await checkState(r.scratch, f, { env: r.env, clock, runs });
    r.evidence?.round(f, { round, head, state: s.state, why: s.why, runs });
    if (s.stopped !== undefined) return `stopped: ${s.stopped}`;
    states.set(f.check, s);
  }
  return states;
}

/**
 * Why the gate's reading of the new head rejects the round, or `undefined`. Red rejects unless the
 * head was already red for the very same reason; a green head must stay green; an `unknown` that saw
 * the suite red at the head (`redAtHead`, its base probe cut or unusable) rejects unless the head was
 * already red; any other `unknown` (or no reading before) is accepted, and the caller records it.
 */
export function gateProblem(before: GateRead | undefined, after: GateRead): string | undefined {
  const was = before?.verdict ?? "absent";
  if (after.verdict === "red" && !(before?.verdict === "red" && before.reason === after.reason))
    return `the direct gate went ${was} → red`;
  if (before?.verdict === "green" && after.verdict !== "green")
    return `the direct gate went green → ${after.verdict}`;
  if (after.verdict === "unknown" && after.redAtHead === true && before?.verdict !== "red")
    return `the direct gate went ${was} → unknown with the suite red at the head`;
  return undefined;
}

/** The direct gate at the run worktree's head, never a throw. */
export async function gateAt(r: RoundCtx): Promise<DirectVerify> {
  const run = {
    branch: r.ctx.run.branch,
    baseSha: r.ctx.run.baseSha,
    deadlineMs: r.ctx.run.deadlineMs,
  };
  const derived = r.ctx.run.derivedSpec;
  return directVerifyOutcome(
    {
      repoRoot: r.ctx.repoRoot,
      issue: r.ctx.issue,
      run: derived === undefined ? run : { ...run, derivedSpec: derived },
      now: r.ctx.now,
      // Already inside review, whose own stop keeps publish's room: the allowance alone.
      reserveMs: 0,
    },
    { exec: r.deps.exec, loadConfig: r.deps.loadConfig, fetchIssueBody: r.deps.fetchIssueBody },
  ).catch((err: unknown): DirectVerify => ({ verdict: "unknown", reason: (err as Error).message }));
}

/** Push the run's branch, unforced, through the network-git wrapper; why not, or `undefined`. */
export async function pushBranch(r: RoundCtx, wt: string): Promise<string | undefined> {
  const ref = `refs/heads/${r.branch}`;
  const unsafe = netRefProblem(ref);
  if (unsafe !== undefined) return `the branch is not pushable: ${unsafe}`;
  return runNetGit(r.deps.exec, "git", { cwd: wt, argv: ["push", "origin", `${ref}:${ref}`] }).then(
    () => undefined,
    (err: unknown) => `the push failed: ${String((err as Error)?.message ?? err).slice(0, 200)}`,
  );
}

/** Origin's head of the run's branch, read through the network-git wrapper, or `"unread"`. */
export async function originHead(r: RoundCtx, wt: string): Promise<string> {
  const out = await runNetGit(r.deps.exec, "git", {
    cwd: wt,
    argv: ["ls-remote", "origin", `refs/heads/${r.branch}`],
  }).catch(() => undefined);
  const sha = out?.stdout.split(/\s/)[0] ?? "";
  return /^[0-9a-f]{40}$/.test(sha) ? sha : "unread";
}
