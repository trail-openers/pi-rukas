import { directAborted } from "./lean-direct-abort.ts";
import type { DirectCtx, DirectStepDeps } from "./lean-direct-step.ts";
import { saveWork } from "./lean/keep-work.ts";
import { NO_HOOKS } from "./lean/submodule-reads.ts";
import { trace, traceWarn } from "./trace.ts";

/** The commit the branch holds, or `""` when git would not say. */
export async function readDirectHead(
  deps: Pick<DirectStepDeps, "exec">,
  wt: string,
): Promise<string> {
  return deps
    .exec("git", {
      argv: [...NO_HOOKS, "rev-parse", "HEAD"],
      cwd: wt,
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    })
    .then((r) => (r?.stdout ?? "").trim())
    .catch(() => "");
}

/**
 * The finisher reads the first child's work as uncommitted: a first child that committed its own work
 * has its branch put back at the base, and every change — new files too — is staged, so `git diff HEAD`
 * and `git status` show all of it. The same bytes are saved on a private ref; false when they were not.
 * Every await is followed by a kill check: a restarted visit may own the worktree by then.
 */
export async function handOverDirectWork(
  ctx: Pick<DirectCtx, "signal" | "issue">,
  deps: Pick<DirectStepDeps, "exec">,
  wt: string,
  headBefore: string,
): Promise<boolean> {
  if (directAborted(ctx.signal)) return false;
  const git = (argv: string[]) =>
    deps.exec("git", {
      argv: [...NO_HOOKS, ...argv],
      cwd: wt,
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    });
  const head = await readDirectHead(deps, wt);
  if (directAborted(ctx.signal)) return false;
  // Only a commit ON TOP of the base is undone. A history the child rewrote is left as it is: the fold
  // refuses it and falls through, as it does for any rewritten branch.
  const onBase = await git(["merge-base", "--is-ancestor", headBefore, "HEAD"]).then(
    () => true,
    () => false,
  );
  if (directAborted(ctx.signal) || !onBase) return false;
  if (head !== "" && head !== headBefore)
    await git(["reset", "-q", "--soft", headBefore]).catch((err: unknown) =>
      trace(
        `lean/direct: the first child's commit could not be undone (${(err as Error).message})`,
      ),
    );
  if (directAborted(ctx.signal)) return false;
  try {
    await saveWork(deps.exec, wt, ctx.issue, headBefore, () => directAborted(ctx.signal));
    return !directAborted(ctx.signal);
  } catch (err) {
    traceWarn(`lean/direct: ${(err as Error).message}`);
    return false;
  }
}
