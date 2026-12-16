/**
 * lean/specify-preserv — keeping a KILLED visit's uncommitted work across a re-entry reset.
 *
 * The engine's kill path persists the log with no outcome (`lean/engine.ts`), so a direct step cut
 * mid-visit leaves its developer's bytes on the tree unfolded. The next visit re-enters the step,
 * whose provisioning puts the worktree back at the run's base — `checkout -f -B` + `reset --hard`
 * + `clean -fdx` — and those bytes die there. This is the one moment between the kill and the reset
 * that can keep them.
 *
 * The keep is one commit: every path git reports as changed (`status --porcelain=v1 -z`, staged or
 * not, tracked or untracked) is staged into a TEMP index, written to objects, and committed with
 * the HEAD the tree sits on as its parent — the commit the re-entered visit reads as its fold base.
 * The commit is parked on a ref no reset and no branch move reaches: moving the RUN's branch instead
 * would be undone by the very `checkout -f -B <base>` the re-entry runs next, and the ownership
 * probe would read an ahead-of-base branch as a head to adopt and then discard. The working tree is
 * touched by nothing here: the caller resets it, and the tree's bytes are already the keep's bytes.
 *
 * The temp index's `core.excludesFile=/dev/null` is what makes `-A` mean "everything git tracks"
 * rather than "every ignored file in the tree": provisioning's dependency links and a child's build
 * output are ignored paths, and a keep commit that baked them in would not be reproducible anywhere.
 *
 * It throws when it could not prove it kept anything, because its caller's only alternative is the
 * reset that discards everything: a re-entry must die rather than walk through over bytes it just
 * destroyed. A clean tree is nothing to keep — the empty porcelain read is the only quiet return.
 */
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { SpecifyResetError } from "../lean-tree-inputs.ts";
import type { ExecFn } from "../worktree.ts";
import { gitQuiet } from "./specify-reset.ts";
import { changedPaths } from "./specify-tree.ts";

/** The ref a keep lives on: a name no reset, no `checkout -B` and no branch prune reaches. The
 *  name carries the tree it keeps, so two trees never share one. */
export function preserveRefFor(wt: string): string {
  return `refs/pi-rukas/lean-keep/${wt.replace(/\/+$/g, "").replace(/.*\//, "")}`;
}

/**
 * Commit every uncommitted path of `wt` to a keep ref parented at the tree's own HEAD, before the
 * tree is reset away from it. Quiet when the tree holds nothing; throws when the keep could not be
 * proven.
 */
export async function preserveUncommitted(exec: ExecFn, wt: string): Promise<void> {
  const changed = await changedPaths(exec, wt);
  if (changed.length === 0) return;
  const head = (
    (await gitQuiet(exec, wt, ["rev-parse", "HEAD"], { timeout: 30_000 }))?.stdout ?? ""
  ).trim();
  // The keep is parented on the commit the fold diffs against; a tree not sitting at a named commit
  // has no history to join, and is refused rather than guessed at.
  if (!/^[0-9a-f]{40}$/.test(head))
    throw new SpecifyResetError(
      `could not preserve the uncommitted work of ${wt}: git would not name the commit the tree sits on`,
    );
  // A temp index OUTSIDE the tree, so staging never touches the one the caller's git reads and the
  // reset's `clean -fdx` has nothing of ours to take. The common dir is asked of git and proven
  // before a path is built from its words: a read that named somewhere else would put the index
  // (and the objects `git add` writes through it) outside the repository, where the keep survives
  // nowhere the re-entry can read.
  const common = (
    (
      await gitQuiet(exec, wt, ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
        timeout: 30_000,
      })
    )?.stdout ?? ""
  ).trim();
  let commonReal: string;
  try {
    commonReal = realpathSync(common);
  } catch {
    throw new SpecifyResetError(
      `could not preserve the uncommitted work of ${wt}: the common directory git named (${common === "" ? "nothing" : common}) is not there`,
    );
  }
  const index = join(commonReal, `lean-preserve-${String(process.pid)}.index`);
  const env = { ...process.env, GIT_INDEX_FILE: index };
  const staged =
    (await gitQuiet(exec, wt, ["-c", "core.excludesFile=/dev/null", "add", "-A", "--"], {
      env,
    })) !== undefined;
  const tree = (
    (await gitQuiet(exec, wt, ["-c", "core.excludesFile=/dev/null", "write-tree"], { env }))
      ?.stdout ?? ""
  ).trim();
  await exec("rm", { argv: ["-f", index], cwd: wt, timeout: 30_000 }).catch(() => undefined);
  if (!staged || !/^[0-9a-f]{40}$/.test(tree))
    throw new SpecifyResetError(
      `could not preserve the uncommitted work of ${wt}: no tree could be written from it`,
    );
  const sha = (
    (
      await gitQuiet(exec, wt, [
        "commit-tree",
        tree,
        "-p",
        head,
        "-m",
        "lean: uncommitted work of a visit that never folded",
      ])
    )?.stdout ?? ""
  ).trim();
  if (!/^[0-9a-f]{40}$/.test(sha))
    throw new SpecifyResetError(
      `could not preserve the uncommitted work of ${wt}: no commit could be made from its tree`,
    );
  const ref = preserveRefFor(wt);
  // Written by DELETE then CREATE. `update-ref` answers success for a move whose expected value
  // equals what the ref already holds, so one call cannot tell "the ref now names the keep" from
  // "the ref already named something and the move was a no-op I agreed to" — an earlier keep that
  // survived, or a stale ref of the same name, would read as this visit's proof. Deleting first and
  // creating from nothing makes every claim below a git action that had to happen. The deleted keep
  // is unreachable afterwards and prunes with the merged cycle's refs — the fold's own commit is
  // what makes the bytes permanent, and the ref is proof until then.
  await gitQuiet(exec, wt, ["update-ref", "-d", ref]);
  const written = await gitQuiet(exec, wt, ["update-ref", ref, sha, "0".repeat(40)]);
  const held = ((await gitQuiet(exec, wt, ["rev-parse", ref]))?.stdout ?? "").trim();
  if (written === undefined || held !== sha)
    throw new SpecifyResetError(
      `could not preserve the uncommitted work of ${wt}: the keep ref ${ref} does not name ${sha}`,
    );
  for (const entry of changed) {
    const at = await gitQuiet(exec, wt, ["cat-file", "-e", `${tree}:${entry.path}`], {
      timeout: 30_000,
    });
    if (at === undefined)
      throw new SpecifyResetError(
        `could not preserve the uncommitted work of ${wt}: the keep commit ${sha} does not hold ${entry.path}`,
      );
  }
}

/** The keep this tree's previous visit left, or `undefined` when nothing waits. A keep whose commit
 *  no longer names a tree is no keep at all: the ref is dropped and the re-entry proceeds at base. */
export async function readPreservedKeep(exec: ExecFn, wt: string): Promise<string | undefined> {
  const ref = preserveRefFor(wt);
  const sha = (
    (await gitQuiet(exec, wt, ["rev-parse", ref], { timeout: 30_000 }))?.stdout ?? ""
  ).trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) return undefined;
  const tree = (
    (await gitQuiet(exec, wt, ["cat-file", "-p", `${sha}^{tree}`], { timeout: 30_000 }))?.stdout ??
    ""
  ).trim();
  if (tree === "") {
    await gitQuiet(exec, wt, ["update-ref", "-d", ref]);
    return undefined;
  }
  return sha;
}

/**
 * Put the kept tree's bytes back on the worktree as its OWN uncommitted work: the tree is reset to
 * `baseSha` first — the state provisioning just made — and then the keep's paths are checked out of
 * the keep commit. The keep commit itself is left in place: it is the evidence the bytes survived,
 * and the visit's own fold commits the same paths next. Deleting the ref here would destroy the
 * proof before the fold could be seen keeping the bytes.
 *
 * Throws when the tree would not take the bytes: a re-entry that cannot put the work back is not a
 * re-entry that may proceed over an empty tree.
 */
export async function writeBackKeepTree(exec: ExecFn, wt: string, sha: string): Promise<void> {
  const paths = (
    (await gitQuiet(exec, wt, ["diff", "--name-only", "HEAD", sha], { timeout: 60_000 }))?.stdout ??
    ""
  )
    .split("\n")
    .filter((l) => l !== "");
  if (paths.length === 0) return;
  const done = await gitQuiet(exec, wt, ["checkout", sha, "--", ...paths]);
  if (done === undefined)
    throw new SpecifyResetError(`could not put the kept work of ${wt} back on the tree`);
  const staged = (
    (await gitQuiet(exec, wt, ["diff", "--cached", "--name-only"], { timeout: 60_000 }))?.stdout ??
    ""
  )
    .split("\n")
    .filter((l) => l !== "");
  // A keep that came back as nothing but staged bytes is the same shape as one that came back as
  // nothing at all to the fold's read of the WORKING tree; unstage so the fold sees a plain dirty
  // tree exactly as a live child leaves one.
  if (staged.length > 0) await gitQuiet(exec, wt, ["reset", "-q", "HEAD", "--", ...staged]);
}
