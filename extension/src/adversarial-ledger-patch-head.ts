/**
 * adversarial-ledger-patch-head — content equivalence for a detached review
 * head and the branch tip named by the caller.
 *
 * A handoff can consolidate a detached workstream onto a new commit without
 * changing its tree. Git OIDs then differ although the reviewed content does
 * not. The ledger binding compares content, rather than requiring those OIDs
 * to match, only for a caller that named the branch itself. Explicit older
 * heads keep the ordinary head-not-current refusal.
 */

import { execp } from "./exec.ts";
import type { IdentityBase } from "./review-ledger-path.ts";
import { committedPatchIdentity } from "./review-patch-identity.ts";
import type { VerifyExecFn } from "./work-driver-git.ts";

/** `git rev-parse --verify --quiet <ref>^{commit}`, argv form (no shell
 * interpolation) and bounded like every other review git read. A leading dash
 * is refused up front — git would read it as an option. THROWS on a git
 * failure; callers turn a throw into `range-unverifiable`. */
export async function revParse(cwd: string, ref: string, execFn: VerifyExecFn): Promise<string> {
  if (ref.startsWith("-")) throw new Error(`ref "${ref}" is rejected: leading '-'`);
  const { stdout } = await execFn("git", {
    cwd,
    argv: ["-C", cwd, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
    maxBuffer: 8 * 1024,
    timeout: 30_000,
  });
  return stdout.trim();
}

/** `git merge-base <a> <b>` (argv form). THROWS on a git failure; an empty
 * answer means the two histories share no ancestor. */
export async function mergeBaseOf(
  cwd: string,
  a: string,
  b: string,
  execFn: VerifyExecFn,
): Promise<string> {
  const { stdout } = await execFn("git", {
    cwd,
    argv: ["-C", cwd, "merge-base", a, b],
    maxBuffer: 8 * 1024,
    timeout: 30_000,
  });
  return stdout.trim();
}

/** The content-equivalence lever is on unless the operator explicitly sets 0. */
export function adversarialPatchHeadEnabled(): boolean {
  return process.env.PI_ENSEMBLE_ADVERSARIAL_PATCH_HEAD !== "0";
}

export type PatchHeadComparison =
  | { kind: "equivalent" }
  | { kind: "patch-changed" }
  | { kind: "different" };

/** Compare the worktree with a commit, including tracked uncommitted edits.
 * Exit 1 is a difference; other failures are unreadable evidence. */
async function sameWorktreeTree(
  cwd: string,
  head: string,
  execFn: VerifyExecFn,
): Promise<boolean | undefined> {
  try {
    await execFn("git", {
      cwd,
      argv: ["-C", cwd, "diff", "--quiet", head, "--"],
      maxBuffer: 8 * 1024,
      timeout: 30_000,
    });
    return true;
  } catch (err) {
    // git diff --quiet uses 1 for a difference; every other failure is
    // unreadable evidence and must not authorize a patch-changed row.
    const code = (err as { code?: unknown }).code;
    return code === 1 ? false : undefined;
  }
}

async function committedPatchId(
  cwd: string,
  head: string,
  mainline: IdentityBase,
  execFn: VerifyExecFn,
): Promise<string | undefined> {
  const result = await committedPatchIdentity(
    execFn,
    cwd,
    head,
    `${mainline.remote}/${mainline.mainline}`,
  );
  return result.ok ? result.patchId : undefined;
}

/**
 * Classify a named branch head against the head captured in the detached
 * worktree. Equal patch ids alone are insufficient: tree equality is required
 * before the review can be rebound to the branch tip. Different patch ids are
 * returned separately so the merge guard can report its stale/patch-changed
 * refusal instead of mislabelling the content difference as a head mismatch.
 */
export async function comparePatchHead(opts: {
  cwd: string;
  reviewedTreePatchId?: string;
  namedHead: string;
  mainline: IdentityBase;
  execFn?: VerifyExecFn;
}): Promise<PatchHeadComparison> {
  if (!opts.reviewedTreePatchId) return { kind: "different" };
  const execFn = opts.execFn ?? execp;
  const [sameTree, namedPatchId] = await Promise.all([
    sameWorktreeTree(opts.cwd, opts.namedHead, execFn),
    committedPatchId(opts.cwd, opts.namedHead, opts.mainline, execFn),
  ]);
  if (sameTree === undefined || !namedPatchId) return { kind: "different" };
  if (opts.reviewedTreePatchId !== namedPatchId) return { kind: "patch-changed" };
  return sameTree ? { kind: "equivalent" } : { kind: "different" };
}
