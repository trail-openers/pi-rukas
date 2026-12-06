/**
 * lean/handback-rewind — origin's branch as a handback reads it, and the uncertified shape it reports.
 *
 * A handback reads origin's branch head once and records it as the head that stands uncertified. Nothing is
 * moved on this route: a run's review has no verified head to rewind to.
 */
import { isFullCommitSha } from "../commit-sha.ts";
import { runNetGit } from "../work-driver-net-git.ts";
import type { HandlerCtx } from "./engine.ts";
import { NO_HOOKS } from "./specify-reset.ts";
import { specifyBranch } from "./specify-tree.ts";
import type { VerifyExec } from "./verify-types.ts";

/** What one rewind attempt settled on. Every member names what origin holds now. */
export interface Rewind {
  /** True only when origin's branch was read back at the verified head. */
  shipped: boolean;
  /**
   * The head the run pushed that this step moved off — set only where the rewind moved it; the caller
   * reads it as "the unverified head the run left behind".
   */
  unshippedHead?: string;
  /** Why nothing moved, in the record's own words, when `shipped` is false. */
  reason?: string;
  /**
   * The HEAD RULE's words for why there was no head to move. Distinct from `reason`, which explains a push
   * that did not happen; this explains the finding that there was nothing to push to.
   */
  noHeadReason?: string;
  /**
   * Origin already held the certified head — the outcome the rule wants, from an earlier step. The caller
   * must not print the head it ships as unverified.
   */
  alreadyAtVerified?: boolean;
}

/** Origin's own value for the run's branch, or `undefined` when it cannot be read. */
export async function originBranchHead(
  exec: VerifyExec,
  ctx: Pick<HandlerCtx, "repoRoot" | "issue" | "run">,
): Promise<string | undefined> {
  const ref = `refs/heads/${specifyBranch(ctx.run.branch, ctx.issue)}`;
  return originRead(exec, ctx.repoRoot, ref);
}

/** Nothing to move: the rule fired and the log named no head to go back to. */
export const NO_HEAD: Rewind = {
  shipped: false,
  reason: "no verified head was recorded, so nothing was moved",
};

/**
 * The read this clone makes of one origin ref, as a network git call.
 *
 * An origin read is asked over the transport the push itself uses, so it goes through the network wrapper:
 * the non-interactive env (a credential prompt fails instead of reading /dev/tty), the process-group kill
 * (a plain call is cut only at its direct child, so an ssh grandchild holding stdout outlives the ceiling)
 * and the wrapper's own bound.
 */
async function originRead(exec: VerifyExec, cwd: string, ref: string): Promise<string | undefined> {
  const ran = await runNetGit(exec, "git", {
    argv: [...NO_HOOKS, "ls-remote", "origin", ref],
    cwd,
    timeoutMs: 60_000,
    maxBuffer: 4 * 1024 * 1024,
  }).catch(() => undefined);
  return readSha(ran?.stdout);
}

/** One `ls-remote` reply's sha, or `undefined` when the read did not answer with one. */
function readSha(stdout: string | undefined): string | undefined {
  const out = (stdout ?? "").trim();
  if (out === "") return undefined;
  const [sha = ""] = out.split(/\s+/);
  return isFullCommitSha(sha) ? sha : undefined;
}
