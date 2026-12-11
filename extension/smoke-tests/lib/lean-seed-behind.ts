/**
 * The `behind` knob of `lib/lean-seed-fixtures.ts`, split out at AGENTS.md §12's line cap.
 *
 * One commit AHEAD of the clone, pushed to the bare `.origin.git` and nowhere else, so the clone's local
 * `main` and its `origin/*` refs all lag by exactly that commit. This is the shape the stale-base defect was
 * observed in: the cycle read a ref the clone last saw while the remote had already moved on.
 *
 * The commit is built in a scratch worktree OUTSIDE the clone and pushed from there, because the only other
 * way to make an origin commit is to commit in the clone and fast-forward it afterwards — which would erase
 * the staleness the knob exists to create. The clone's refs, index and working tree are not written here, and
 * `pushBehind` reports what the BARE repo answered rather than what the scratch tree believes it built: a
 * behind-knob that pushed the wrong commit and still returned the sha the row wanted is this fixture's own
 * history, and the two checks below are what make that shape throw instead of pass.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";

/** One git the fixture runs, always addressed with `-C <dir>` so no call inherits a cwd from the test. */
export type FixtureGit = (dir: string, args: string[]) => string;

/**
 * The only untracked entries a pristine `originRepo` clone carries once this knob has run: the bare
 * `.origin.git` the fixture creates and never commits, plus the scratch trees this knob registers under
 * `.git/worktrees/` (they are removed, but git lists an absent registered worktree as `!!` rather than saying
 * nothing). A behind-remote row compares this exact text before and after base resolution, and this module
 * re-checks it after each ahead-commit, so a knob that dirtied the clone cannot pass as "stale".
 */
const DIRTINESS_BEFORE =
  /^(?:\?\? \.origin\.git\/|!! [^\n]*\/\.behind-\d+\/)(?:\n(?:\?\? \.origin\.git\/|!! [^\n]*\/\.behind-\d+\/))*$/;

/** The scratch tree `pushBehind` builds for round `n`, beside (never inside) the clone. */
export function behindScratch(repoRoot: string, n: number): string {
  return path.join(path.dirname(repoRoot), `${path.basename(repoRoot)}-behind-${String(n)}`);
}

/**
 * Move the origin `rounds` commits ahead of `repoRoot` and return what the origin now holds.
 *
 * `git` is the fixture's single chokepoint — every call it makes is addressed to a directory named here, so a
 * fixture can never commit into the checkout it happens to run from (this repo has been bitten by one that
 * did). `tip` is the commit the clone was built on, captured before this knob runs: both invariants below are
 * stated against it, because a knob that moved the clone's own `main` would quietly turn the behind-remote row
 * into a tautology.
 */
export function pushBehind(
  git: FixtureGit,
  repoRoot: string,
  originDir: string,
  tip: string,
  rounds: number,
): string {
  let remoteTip = tip;
  for (let n = 0; n < rounds; n++) {
    // Outside the clone entirely: a scratch tree inside it would show in the clone's own porcelain status, and
    // a behind-remote row asserts that status is byte-identical across base resolution. Sibling of the clone
    // under the same tracked temp root, so `dispose` — which deletes that root — takes it with the repo.
    const work = behindScratch(repoRoot, n);
    git(repoRoot, ["worktree", "add", "--detach", "-q", work, remoteTip]);
    writeFileSync(path.join(work, `behind-${String(n)}.txt`), `ahead ${String(n)}\n`, "utf8");
    git(work, ["add", "-A"]);
    git(work, ["commit", "-q", "-m", `ahead ${String(n)}`]);
    const ahead = git(work, ["rev-parse", "HEAD"]);
    // The scratch tree is DETACHED, so a positional `main` would push the clone's own HEAD and the origin would
    // never move. The commit is named by OID on the left of the colon and the destination in full on the right.
    git(repoRoot, ["push", "-q", "origin", `${ahead}:refs/heads/main`]);
    // What the ORIGIN holds, asked of the bare repo itself — never what the scratch tree believes it built.
    remoteTip = git(originDir, ["rev-parse", "main"]);
    if (remoteTip === tip) throw new Error(`behind: the origin never moved past ${tip}`);
    // The pushed commit is the one built here: `cat-file` in the bare repo peels it or git fails, and a
    // failure means the origin holds some other commit under `main`.
    git(originDir, ["cat-file", "-e", `${ahead}^{commit}`]);
    if (remoteTip !== ahead)
      throw new Error(`behind: the origin's main is ${remoteTip}, not the ahead commit ${ahead}`);
    git(repoRoot, ["worktree", "remove", "--force", work]);
    // The clone is untouched by the push: `main` still names the ORIGINAL commit, and its status is still what
    // it was before the first ahead-commit.
    if (git(repoRoot, ["rev-parse", "main"]) !== tip)
      throw new Error(`behind: the clone's main moved to ${git(repoRoot, ["rev-parse", "main"])}`);
    const dirt = git(repoRoot, ["status", "--porcelain"]);
    if (!DIRTINESS_BEFORE.test(dirt))
      throw new Error(`behind: dirtied the clone: ${JSON.stringify(dirt)}`);
  }
  return remoteTip;
}
