/**
 * The parent session repository for one async dispatch tree.
 *
 * A child's cwd may be a scratch directory, so it cannot discover the
 * session's clones. High-level dispatchers establish this context from their
 * own repository root; spawn options can override it explicitly.
 */

import { AsyncLocalStorage } from "node:async_hooks";

const storage = new AsyncLocalStorage<string>();

/** Run one dispatch tree with its parent session repository. */
export function runWithSessionRepoRoot<T>(repoRoot: string, work: () => T): T {
  return storage.run(repoRoot, work);
}

/** The enclosing parent session repository, when one was established. */
export function currentSessionRepoRoot(): string | undefined {
  return storage.getStore();
}
