/**
 * lean/review-deps — the production wiring of the `review` step, and the write fence its children
 * are dispatched with.
 *
 * The `review` step is the direct proof review (`lean-direct-proof-review.ts`); this file is what the
 * command hands it. Every outside world the step touches comes through `ReviewDeps`, and the glue that
 * spawns children lives here, not in the judgement.
 */
import path from "node:path";
import { spawnDeveloperContinuationChild } from "../developer-session-continuation.ts";
import { execp } from "../exec.ts";
import { wiredJudge } from "../lean-direct-parts-judge.ts";
import { prReadBackField } from "../lean-pr-read-back.ts";
import { spawnSpecialist } from "../spawn.ts";
import { trace } from "../trace.ts";
import { netGitEnv } from "../work-driver-net-git.ts";
import { leanChildOpts } from "./child-opts.ts";
import { loadWorkConfig } from "./config.ts";
import { fetchIssueBody, forgeFor } from "./io.ts";
import { mustBeFromHere } from "./own-pr.ts";
import type { ReviewDeps } from "./review-args.ts";

/** Production dependencies: the real executor, the spawner, the issue and the config reads. */
export function reviewDeps(headless: boolean): ReviewDeps {
  const deps: ReviewDeps = {
    headless,
    readyPr: async (repoRoot, number, listed) => {
      const f = await forgeFor(repoRoot);
      if (f === undefined) throw new Error("no forge adapter for this clone");
      // Asked before the first write, as `land` asks it before the merge.
      mustBeFromHere(await f.prView(number));
      if (listed !== "")
        await f
          .prComment(number, listed)
          .catch((err: unknown) => trace(`lean/review: findings not posted (${String(err)})`));
      await f.prReady(number);
      // One reply carries both halves, so the draft state cannot be about another head than the one named.
      const pr = await f.prView(number).catch(() => undefined);
      return prReadBackField({ head: pr?.headRefOid, draft: pr?.isDraft }).prReadBack;
    },
    commentPr: async (repoRoot, number, body) => {
      const f = await forgeFor(repoRoot);
      if (f === undefined) throw new Error("no forge adapter for this clone");
      mustBeFromHere(await f.prView(number));
      await f.prComment(number, body);
    },
    readComments: async (repoRoot, number) => {
      const f = await forgeFor(repoRoot);
      if (f === undefined) throw new Error("no forge adapter for this clone");
      return (await f.prComments(number)).map((c) => c.body);
    },
    exec: (cmd, o) =>
      execp(cmd, {
        ...(o ?? {}),
        ...(cmd === "git" && o?.env === undefined ? { env: netGitEnv(process.env, o?.cwd) } : {}),
      }),
    dispatch: (spec, o) =>
      spawnSpecialist(spec, {
        processGroup: true,
        writeFence: o.writeFence,
        extraArgs: o.extraArgs,
        ...(o.childBoundMs === undefined ? {} : { childBoundMs: o.childBoundMs }),
        ...(o.childBoundGraceMs === undefined ? {} : { childBoundGraceMs: o.childBoundGraceMs }),
        budgetTurns: o.budgetTurns,
        // #3043 — the tokens denominator, so the progress steer paces on the lever
        // `armBudget` actually aborts on (a seat whose turns sit idle while tokens
        // burn gets told to conclude, instead of silently crossing the ceiling).
        ...(o.budgetTokens === undefined ? {} : { budgetTokens: o.budgetTokens }),
        ...(o.stall === undefined ? {} : { stall: o.stall }),
        // #2969 — the named reviewer seat, so the proof reviewer (a `developer` child by
        // necessity) falls under the repeated-message bound. A worker child of the same step
        // never carries it.
        ...(o.reviewerSeat === undefined ? {} : { reviewerSeat: o.reviewerSeat }),
        ...(o.signal === undefined ? {} : { signal: o.signal }),
        ...(o.onProgress === undefined ? {} : { onProgress: o.onProgress }),
        ...leanChildOpts(headless),
      }),
    fetchIssueBody,
    continueSession: spawnDeveloperContinuationChild,
    loadConfig: (repoRoot, baseSha) => loadWorkConfig(execp, repoRoot, baseSha),
  };
  // The breaks of the issue's parts are judged by the package's own tests, in a plant tree of their
  // own, with the land switch on only: a shadow run builds nothing for them.
  return { ...deps, judgeParts: wiredJudge(deps.exec) };
}

/**
 * The write fence of a lean child that writes in its own tree: the tree it was dispatched to, the
 * repo that owns it, and the run's scratch dir. ONE expression rather than a literal at each call
 * site, so a child and its truncated continuation are fenced to the same three paths.
 */
export function fixWriteFence(
  worktree: string,
  repoRoot: string,
  issue: number,
): { root: string; repo: string; scratch: string } {
  return {
    root: worktree,
    repo: repoRoot,
    scratch: path.join(path.dirname(worktree), "..", "tmp", `lean-${String(issue)}`),
  };
}
