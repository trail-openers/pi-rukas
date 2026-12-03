/**
 * lean-direct-proof-fix-round — what one proof-fix round does after its fixer answered, and the rules
 * that judge it (`lean-direct-proof-fix.ts`, #2751): the source-only fold, the re-run of every tracked
 * check, and the push and origin read through the network-git wrapper. The direct gate's part is
 * `lean-direct-proof-fix-gate.ts`.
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
import type { WorkConfig } from "./lean/config.ts";
import { protectedPathsOf } from "./lean/config.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { gitQuiet } from "./lean/specify-reset.ts";
import { netRefProblem, runNetGit } from "./work-driver-net-git.ts";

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

/** What a reading is kept by: a check file run with another command is another check. */
export const keyOf = (f: Pick<ProofFinding, "check" | "command">): string =>
  `${f.check}\0${f.command}`;

/**
 * Each finding's check state at `head`, run in the scratch tree with only the checks laid; one entry
 * per {@link keyOf}. A string is why the runs could not finish. Each reading is recorded as `round`'s.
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
    if (states.has(keyOf(f))) continue;
    const runs: ProofRunRecord[] = [];
    const s = await checkState(r.scratch, f, { env: r.env, clock, runs });
    r.evidence?.round(f, { round, head, state: s.state, why: s.why, runs });
    if (s.stopped !== undefined) return `stopped: ${s.stopped}`;
    states.set(keyOf(f), s);
  }
  return states;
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
