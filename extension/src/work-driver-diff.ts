/**
 * work-driver-diff — git-shell diff fetchers and reply-parsing leaves.
 *
 * Extracted from work-driver.ts (issue #171 file-size hygiene). Pure git-
 * shell + text-parsing helpers with no DriverContext dependency, used
 * throughout the step handlers (still in work-driver.ts, moving to their
 * own files in a later pass) to resolve worktree diffs and parse ops/
 * branch subagent replies.
 */

import { execp } from "./exec.ts";
import { aheadOfBase, execGit, prRange } from "./git-range.ts";
import { resolveMainline } from "./work-driver-git.ts";

/**
 * The markers the merged-diff producer below writes BETWEEN per-workstream
 * sections. Exported because `adversarial-diff-cap.ts` has to recognise exactly
 * these lines as belonging to no file: a generic `^(## |\[)` prefix there would
 * also swallow a real diff body line that happens to start with `##` or `[`
 * (common in markdown, TOML tables and log fixtures) and count it as unattributed
 * prose. One producer, one set of constants, so the reader cannot drift from the
 * writer.
 */
/** The three markers `fetchAllDiffs` writes between/after workstream sections. */
export const MERGED_DIFF_MARKERS = {
  /** Opens each workstream's section. */
  workstreamPrefix: "## workstream: ",
  /** Appended to a workstream body the 1 MiB budget cut mid-piece. */
  pieceTruncated: "[... truncated]",
  /** Appended when whole workstreams were dropped for size. */
  truncatedAtTotal: "[... merged diff truncated at 1 MiB total]",
} as const;

export const MERGED_DIFF_WORKSTREAM_PREFIX = MERGED_DIFF_MARKERS.workstreamPrefix;
export const MERGED_DIFF_PIECE_TRUNCATED = MERGED_DIFF_MARKERS.pieceTruncated;
export const MERGED_DIFF_TRUNCATED_AT_TOTAL = MERGED_DIFF_MARKERS.truncatedAtTotal;

/**
 * The same read, but able to say "I could not tell" — #384.
 *
 * `fetchIntegratedDiff` swallowed every error and returned `""`, and
 * `runLens` treats an empty diff as APPROVED. So a transient git failure, a
 * stale `origin/<branch>` ref, or a `maxBuffer` overrun on a large diff all
 * produced the same value as "there is genuinely nothing to review" — and
 * that value meant approve, then merge. A gate whose no-signal answer is
 * approval is a gate that cannot fail, the same defect #380 removed from the
 * merge step.
 *
 * `empty` is established POSITIVELY, by counting commits ahead of base,
 * rather than inferred from the absence of output. Proving the green is the
 * whole difference between a gate and a formality.
 */
export type IntegratedDiff =
  | { ok: true; diff: string; empty: boolean }
  | { ok: false; reason: string };

export async function readIntegratedDiff(
  repoRoot: string,
  branchName: string,
): Promise<IntegratedDiff> {
  // The mainline, resolved by resolveMainline (#1134) — the same call verify-pr17
  // makes, so both read one base. Unresolved means there is no base to diff
  // against: unreadable, not a guessed "main". A throw or unexpected shape is
  // the same unresolved outcome, never an escaping exception.
  const mainline = await resolveMainline(repoRoot, execp);
  // The mainline is unknowable, so the diff below would be meaningless.
  if (!mainline.ok) return { ok: false, reason: mainline.reason };
  const base = mainline.branch;
  let diffOut: string;
  try {
    // Three-dot: the diff is taken from the MERGE BASE, so a base that moved
    // after the branch was cut contributes nothing. Two-dot would diff the
    // branch tip against the base tip and report the base's new commits as
    // reversed (phantom CRITICAL findings, #1134).
    diffOut = await execGit(execp, repoRoot, [
      "diff",
      "--end-of-options",
      prRange(`origin/${base}`, `origin/${branchName}`),
    ]);
  } catch (err) {
    return {
      ok: false,
      reason: `git diff origin/${base}...origin/${branchName} failed: ${errText(err)}`,
    };
  }
  if (diffOut.trim()) return { ok: true, diff: diffOut, empty: false };
  // Empty output. Confirm it means "no commits ahead" rather than "the read
  // silently produced nothing" — those are the two cases this whole type
  // exists to separate.
  // The PR's own commits, whatever the base has done since (#1134).
  const ahead = await aheadOfBase(execp, repoRoot, `origin/${base}`, `origin/${branchName}`);
  switch (ahead.kind) {
    case "empty":
      return { ok: true, diff: "", empty: true };
    case "ahead":
      // Commits exist but the diff is empty. Possible legitimately (an empty
      // commit, or changes that cancel out), but it is not something to approve
      // on silently.
      return {
        ok: false,
        reason: `branch is ${ahead.n} commit(s) ahead of origin/${base} but the diff came back empty`,
      };
    case "unpushed":
      return {
        ok: false,
        reason: `origin/${branchName} not found in this clone — the branch was not pushed from here`,
      };
    case "unresolved":
      return { ok: false, reason: ahead.reason };
    case "unknown":
      return { ok: false, reason: ahead.error };
  }
}

function errText(err: unknown): string {
  return ((err as Error).message ?? String(err)).slice(0, 200);
}

/** A path that is safe to interpolate into a git command. */
const SAFE_PATH = /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/;

/**
 * Read a file as it stands ON THE BRANCH, not in the working tree.
 *
 * This distinction is the whole reason the function exists. The reviewed diff
 * is built from `origin/<base>..origin/<branch>` (see `readIntegratedDiff`),
 * but lens children run with `cwd` set to a worktree, and under always-worktree
 * those "stay DETACHED at baseSha" — the invariant recorded at the bottom of
 * `readAllMergedDiffs`. (#1134: that range is now three-dot, from the merge base.)
 * A reviewer that opens a changed file from its own cwd
 * therefore reads the version from BEFORE the change.
 *
 * That is not a hypothetical. A real cycle shipped a documentation paragraph
 * contradicting another paragraph 70 lines further down the same file, and no
 * lens reported it: the contradicting line was outside the diff, so it was
 * never in any reviewer's context, and opening the file would have shown the
 * pre-change text anyway.
 *
 * Returns undefined rather than throwing — an unreadable file means the
 * reviewer gets less evidence, never a fabricated finding.
 */
export async function readFileAtBranch(
  repoRoot: string,
  branchName: string,
  filePath: string,
): Promise<string | undefined> {
  if (!SAFE_PATH.test(filePath) || !SAFE_PATH.test(branchName)) return undefined;
  try {
    return await execGit(execp, repoRoot, ["show", `origin/${branchName}:${filePath}`], {
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch {
    return undefined;
  }
}

/** Paths a unified diff touches, in order, deduplicated. */
export function pathsInDiff(diff: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of diff.split("\n")) {
    if (!line.startsWith("+++ ")) continue;
    const p = line.slice(4).replace(/^b\//, "").trim();
    if (p === "/dev/null" || p.length === 0 || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  return out;
}
