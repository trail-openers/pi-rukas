/** Private-target exemption for every publish segment of one command. */

import { type Target, isRepoTarget } from "./public-hygiene-target.ts";
import {
  type RepoTarget,
  type VisibilityFn,
  isPrivateTarget,
} from "./public-hygiene-visibility.ts";

/**
 * Return a repository only when every publish segment is known to be private.
 * Unknown or public segments make the caller check all of the command's text.
 */
export async function privateTargetFor(
  targets: readonly Target[],
  visibility: VisibilityFn | undefined,
): Promise<RepoTarget | undefined> {
  if (targets.length === 0) return undefined;
  const answers = await Promise.all(
    targets.map(async (target) => {
      if (!isRepoTarget(target)) return false;
      return isPrivateTarget(target, { lookup: visibility }).catch(() => false);
    }),
  );
  if (!answers.every(Boolean)) return undefined;
  for (const target of targets) if (isRepoTarget(target)) return target;
  return undefined;
}
