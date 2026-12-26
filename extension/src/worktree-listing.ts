/**
 * worktree-listing — the read side of `git worktree list`, and the two
 * decisions that hinge on whether that read ANSWERED.
 *
 * Split from `worktree.ts` (AGENTS.md §12's 500-line gate; re-exported from
 * there so every caller keeps its existing import path). The seam is the
 * listing itself: everything here asks git "which worktrees exist" and then
 * decides what a non-answer MEANS, which is a different question from
 * creating, removing, or provisioning a tree.
 *
 * The timeout policy (#1396), stated once and enforced at every read in this
 * file:
 *
 *   Every `git worktree list` the harness runs carries `WORKTREE_LIST_TIMEOUT_MS`.
 *   `ExecFn`'s `timeout` is only honoured when the executor passes it to
 *   `execFile`, so an unbounded listing that hangs — a stale `worktree` lock,
 *   an uninterruptible I/O wait — never rejects, and the retry in
 *   `listWorktreeStrict` never gets a first attempt to fail. The call sits
 *   inside the integration lock, so a hang there holds the lock forever. A
 *   bound makes a hang a bounded rejection.
 *
 * And the rule that bound makes load-bearing (#1396 round 3): a rejection is
 * NOT an empty list. `isMissingGit` is the only rejection that means "there is
 * nothing here", and every caller that used to `catch → ""`/`catch → []` has to
 * decide with that distinction in hand — a hang that reads as "no holder" or
 * "no leftovers" is a fail-open wearing the clothes of a clean result.
 */

import path from "node:path";
import { trace } from "./trace.ts";
import {
  type DirtyWorktreeFinding,
  WorktreeScanError,
  inspectWorktreeForLoss,
} from "./worktree-loss.ts";
import { type ExecFn, gitErrorDetail, resolvePath } from "./worktree.ts";

/**
 * #1396 — the bound on every `git worktree list` the worktree helpers run.
 * `ExecFn`'s `timeout` is only honoured when the executor passes it to
 * `execFile`, so a listing that hangs — a stale `worktree` lock, an
 * uninterruptible I/O wait — never rejects, and the retry in
 * `listWorktreeStrict` never gets a first attempt to fail. The call sits
 * inside the integration lock, so a hang there holds the lock forever.
 * Passing the bound makes a hang a bounded rejection, which the strict
 * listing turns into a `WorktreeScanError` naming the attempts. Same 30s as
 * the other local git reads (`GIT_TIMEOUT_MS` in
 * `work-driver-lens-fix-reposition-queries.ts`).
 */
export const WORKTREE_LIST_TIMEOUT_MS = 30_000;

/**
 * The strict listing — an unreadable `git worktree list` throws.
 *
 * #1396 — `timeoutMs` is a seam for tests that inject a never-resolving
 * executor (a real 30s wait would not belong in the offline suite); every
 * production caller leaves it at `WORKTREE_LIST_TIMEOUT_MS`.
 */
async function listWorktreePorcelain(
  execFn: ExecFn,
  repoRoot: string,
  timeoutMs = WORKTREE_LIST_TIMEOUT_MS,
): Promise<string> {
  const { stdout } = await execFn("git worktree list --porcelain", {
    cwd: repoRoot,
    maxBuffer: 1024 * 1024,
    timeout: timeoutMs,
  });
  return stdout;
}

/**
 * #1170 — the strict listing for the branch step's sibling scan. A transient
 * `git worktree list` failure is retried once (250ms) before it refuses, so a
 * single flaky read does not park a clean cycle; the refusal names the attempts.
 *
 * #1396 — shared with the integrate step's stale-tree discriminator
 * (`isRegisteredWorktree`): every read whose failure would let a removal
 * through uses THIS helper, so "could not read the listing" is one
 * `WorktreeScanError` shape everywhere, not a per-caller invention.
 *
 * #1396 (six-lens round) — each attempt carries `WORKTREE_LIST_TIMEOUT_MS`, so
 * a HANG is a failure too. Without it the retry loop could only ever see a
 * command that *rejected*: a `git worktree list` that never answered held the
 * integration lock indefinitely and the 250ms retry never fired, which is the
 * same unbounded wait the rest of the git seams bound.
 */
export async function listWorktreeStrict(
  execFn: ExecFn,
  repoRoot: string,
  timeoutMs = WORKTREE_LIST_TIMEOUT_MS,
): Promise<string> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await listWorktreePorcelain(execFn, repoRoot, timeoutMs);
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new WorktreeScanError(`${gitErrorDetail(lastErr)} (after 2 attempts)`);
}

/** Inspect every listed worktree whose path matches a substring. */
async function inspectListedWorktrees(
  execFn: ExecFn,
  repoRoot: string,
  list: string,
  fromRef: string,
  pathSubstrings: string[],
  exclude?: string,
): Promise<{ path: string; name: string; finding?: DirtyWorktreeFinding }[]> {
  const out: { path: string; name: string; finding?: DirtyWorktreeFinding }[] = [];
  for (const line of list.split("\n")) {
    const l = line.trim();
    if (!l.startsWith("worktree ")) continue;
    const wtPath = l.slice("worktree ".length);
    if (!pathSubstrings.some((p) => wtPath.includes(p))) continue;
    const name = path.basename(wtPath);
    if (name === exclude) continue;
    const finding = await inspectWorktreeForLoss(execFn, repoRoot, wtPath, fromRef).catch(
      () => undefined,
    );
    out.push({ path: wtPath, name, finding });
  }
  return out;
}

/**
 * #545 — `git worktree add` refuses against any leftover worktree of the
 * same cycle (not just the one at the target path). Find attached
 * worktrees with the same issue prefix that hold work a force-remove would
 * destroy. `strict` (the branch step, #1170) makes an unreadable
 * `git worktree list` THROW `WorktreeScanError` after one retry: a listing that
 * cannot be read cannot prove the absence of a dirty sibling. Non-strict callers
 * read it as no siblings (the fail-open contract they always had).
 *
 * `excludePaths` — additional worktree paths to skip (in addition to
 * `selfName`). #753: this cycle's own worktrees (created by the branch step
 * or by an earlier dependent) are legitimate in-progress work, not
 * "leftover" — without this exclusion the scan would park the cycle on a
 * false positive.
 */
export async function findDirtySameIssueLeftover(
  execFn: ExecFn,
  repoRoot: string,
  fromRef: string,
  issuePrefix: string,
  selfName: string,
  excludePaths?: string[],
  strict = false,
): Promise<DirtyWorktreeFinding | undefined> {
  const wtMarker = `.worktrees${path.sep}${issuePrefix}`;
  // #1170 — strict: an unreadable listing refuses (WorktreeScanError) so the
  // branch step never reaches the LLM ops fallback unscanned.
  let list: string;
  if (strict) {
    list = await listWorktreeStrict(execFn, repoRoot);
  } else {
    try {
      list = await listWorktreePorcelain(execFn, repoRoot);
    } catch (e) {
      trace(
        `worktree: sibling scan unreadable for ${selfName} — proceeding without it (${gitErrorDetail(e)})`,
      );
      return undefined;
    }
  }
  const hits = await inspectListedWorktrees(execFn, repoRoot, list, fromRef, [wtMarker], selfName);
  // #753 — on macOS, `git worktree list --porcelain` returns symlink-resolved
  // paths (/private/var/...) while our paths are the logical form (/var/...).
  // Resolve both sides before comparing.
  const excludeSet = new Set((excludePaths ?? []).map((p) => resolvePath(p)));
  for (const hit of hits) {
    if (excludeSet.has(resolvePath(hit.path))) continue;
    if (hit.finding) return hit.finding;
  }
  return undefined;
}
