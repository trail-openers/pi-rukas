/**
 * forge-read-target — resolve the optional repository slug for a helper read.
 *
 * The broker's cwd belongs to the child and may be a scratch directory. A slug
 * instead names one of the clones the parent session already owns, using the
 * same identity grammar and candidate set as plan targets. The resolved clone
 * is used for both forge detection and every adapter command. With no slug the
 * original cwd is returned untouched.
 */

import {
  type RepoIdentity,
  findKnownRepository,
  identityText,
  noLocalCloneText,
  parseRepoIdentity,
} from "./plan-target.ts";
import { resolveRepoRoot } from "./repo-root.ts";

export interface ForgeReadTargetOptions {
  /** The parent session directory; direct broker callers default to the bind cwd. */
  sessionRepoRoot?: string;
  /** Test seam for describing clones without creating a fixture per repository. */
  identityFn?: (dir: string) => Promise<RepoIdentity | undefined>;
}

/** Return the clone directory for a slug, or the bind cwd when it is absent. */
export async function resolveForgeReadTarget(
  cwd: string,
  repository: string | undefined,
  opts: ForgeReadTargetOptions = {},
): Promise<string> {
  if (repository === undefined) return cwd;
  const wanted = parseRepoIdentity(repository);
  if (!wanted) {
    throw new Error(
      `forge_read: repository ${JSON.stringify(repository)} is not a repository identity — pass "host/owner/repo" or "owner/repo" (a namespace path is allowed). A filesystem path is not accepted: the target of a read is a repository, not a directory on this machine.`,
    );
  }
  const sessionRoot = await resolveRepoRoot(opts.sessionRepoRoot ?? cwd);
  const { match, known } = await findKnownRepository(wanted, sessionRoot, opts.identityFn);
  if (!match) {
    const listed = known.length > 0 ? "" : " (this session's clones cover: none)";
    throw new Error(
      `forge_read: ${noLocalCloneText(identityText(wanted), known)}${listed}; requested ${JSON.stringify(repository)}. No read was run from another repository.`,
    );
  }
  return match.dir;
}
