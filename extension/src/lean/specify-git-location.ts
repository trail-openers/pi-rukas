/**
 * lean/specify-git-location — prove the git location before a keep write touches anything.
 *
 * `lean/specify-preserv.ts` commits a killed visit's uncommitted work and puts its bytes back on a
 * reset worktree. Both write into the tree they are handed, so both must first prove the repository
 * git answers for is THAT tree — an inherited `GIT_DIR` (+ `GIT_WORK_TREE`) outranks `cwd` and would
 * put the keep's objects, refs and the write-back's deletions in another checkout, exiting 0 the
 * whole way. The two facts that make that retargeting impossible are the scrubbed env git's children
 * run under, and the assertion that git's own toplevel and git dir match the tree's own `.git` record.
 *
 * The scrub is applied to a copy of `process.env`, never to `process.env` itself: production keeps
 * reading the operator's configuration; only this module's git children get the scrubbed view. The
 * temp index's own file is named there too, so the one place that sets `GIT_INDEX_FILE` is the same
 * place that removed the location variables — a caller cannot stage into a temp index it did not
 * scrub for.
 *
 * A linked worktree's git dir sits under the MAIN checkout, not under `wt`, so the containment is
 * against the tree's own `.git` record (a pointer file for a worktree, a directory for a normal repo)
 * rather than a `wt/.git` prefix, which a worktree never satisfies.
 */
import { readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import { scrubGitLocation } from "../git-env.ts";
import { SpecifyResetError } from "../lean-tree-inputs.ts";
import type { ExecFn } from "../worktree.ts";
import { gitQuiet } from "./specify-reset.ts";

/** The env one preserve call's git children run under: the process env with every repository-location
 *  variable removed, then the temp index named when the call stages into one (`undefined` — the
 *  scrub already removed `GIT_INDEX_FILE` — for a call that needs no index). The scrub is not
 *  decoration — `GIT_DIR` outranks `cwd`, and an inherited one would put the keep's objects in
 *  another repository. ONE git-env policy covers the whole keep protocol: every git call of
 *  `lean/specify-preserv.ts` and its reader in `lean/specify-tree.ts` runs under this env. */
export function preserveEnv(index: string | undefined): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = { ...process.env };
  scrubGitLocation(env);
  if (index !== undefined) env.GIT_INDEX_FILE = index;
  return Object.fromEntries(
    Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined),
  );
}

/** The realpath of the git directory the tree itself records: a normal repo's `.git` directory,
 *  or a LINKED WORKTREE's `.git` pointer file resolved to the directory its `gitdir:` line names.
 *  Throws on an unreadable tree (the caller's catch turns that into the refusal). */
function ownGitDirRealpath(wtReal: string): string {
  const dotGit = join(wtReal, ".git");
  if (statSync(dotGit).isDirectory()) return realpathSync(dotGit);
  // A pointer file: `gitdir: <path>`, absolute or tree-relative, per the git worktree layout.
  const text = readFileSync(dotGit, "utf8").trim();
  const match = /^gitdir:\s*(.+)$/.exec(text);
  const pointed = match?.[1]?.trim();
  if (pointed === undefined || pointed === "") return realpathSync(dotGit);
  return realpathSync(pointed.startsWith("/") ? pointed : join(wtReal, pointed));
}

/**
 * Prove the git location BEFORE a mutation: under the scrubbed env, `rev-parse --show-toplevel`
 * must name `wt` (realpath equality), AND `rev-parse --absolute-git-dir` must resolve to the git
 * directory the tree itself names. A location variable inherited from the environment outranks
 * `cwd`; the pair that exits 0 while writing elsewhere is `GIT_DIR` + `GIT_WORK_TREE` aimed at
 * another checkout, whose toplevel can read as `wt` while every object and ref lands in the other's
 * object database — which is why the toplevel equality alone is not enough. The tree's own `.git`
 * is the anchor: for a normal repo it is the directory git answers for; for a LINKED WORKTREE it is
 * a file whose `gitdir:` line names the real one, and a linked worktree's git dir sits under the
 * MAIN checkout, not under `wt`, so the containment is against that record rather than `wt/.git`.
 * A function that writes commits into the tree it was handed first proves the repository git answers
 * for is that tree's own.
 */
export async function assertToplevel(
  exec: ExecFn,
  wt: string,
  env: NodeJS.ProcessEnv,
  what: string,
): Promise<void> {
  const top = (
    await gitQuiet(exec, wt, ["rev-parse", "--show-toplevel"], { env, timeout: 30_000 })
  )?.stdout?.trim();
  const gitDir = (
    await gitQuiet(exec, wt, ["rev-parse", "--absolute-git-dir"], { env, timeout: 30_000 })
  )?.stdout?.trim();
  let topReal: string | undefined;
  let wtReal: string | undefined;
  let gitDirReal: string | undefined;
  let ownGitReal: string | undefined;
  try {
    topReal = top === undefined || top === "" ? undefined : realpathSync(top);
    wtReal = realpathSync(wt);
    gitDirReal = gitDir === undefined || gitDir === "" ? undefined : realpathSync(gitDir);
    ownGitReal = ownGitDirRealpath(wtReal);
  } catch {
    // An unreadable path on any side is not a match; the refusal below is the answer.
  }
  const sameRepo =
    gitDirReal !== undefined && ownGitReal !== undefined && gitDirReal === ownGitReal;
  if (topReal === undefined || wtReal === undefined || topReal !== wtReal || !sameRepo)
    throw new SpecifyResetError(
      `could not ${what} ${wt}: the repository git answers for is not the tree it was handed (toplevel ${topReal ?? "unreadable"}, git dir ${gitDirReal ?? "unreadable"})`,
    );
}
