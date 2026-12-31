import path from "node:path";
import type { WriteFence } from "./write-fence-contract.ts";

/** The direct seat's write fence: the same three paths the build seat gets, rooted at `wt`. */
export function directWriteFence(wt: string, repoRoot: string, issue: number): WriteFence {
  return {
    root: wt,
    repo: repoRoot,
    // `<repoRoot>/tmp/lean-<issue>`: the worktree's parent is `.worktrees`, so one `..` from it is
    // the repo root — the scratch dir the scratch hygiene convention names.
    scratch: path.join(path.dirname(wt), "..", "tmp", `lean-${String(issue)}`),
  };
}
