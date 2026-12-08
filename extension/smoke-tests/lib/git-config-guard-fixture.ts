/**
 * lib/git-config-guard-fixture — the real repositories the #2880 guard tests ask
 * about, all of them under the system temp directory.
 *
 * The guard's whole question is "which repository would this `git config` write?",
 * and the only honest answer to that comes from asking git itself. A scripted
 * executor can make a guard pass that would refuse nothing in the field, so these
 * tests run real `git` against real repositories and real worktrees, built with
 * the fixtures the suite already uses (`gitIn` / `ensureGitIdentity` from
 * `lib/git-worktree-fixture.ts`, `trackedTempDir` / `gitTestEnv` from
 * `lib/git-test-env.ts`). Nothing here writes to a repository of the real
 * project: every repository is a throwaway under `mktemp -d`, created and removed
 * by the fixture, and no call in this directory runs `git config` against anything
 * the tests did not build.
 *
 * The four shapes the contract needs:
 *
 *   main      — a checkout with one commit
 *   worktree  — a REAL linked worktree of it (`git worktree add`), which is the
 *               case a path-prefix test misses: the guard must resolve a write
 *               from inside a worktree to the same shared config
 *   outside   — a repository that is not part of that checkout at all
 *   nonrepo   — a directory that is in no repository (the reviewer-probe incident)
 *   nested    — a plain directory UNDER the checkout, itself not a repository
 *               (the rig incident: git walks up and writes the checkout's config)
 *   symlink   — a symlinked view of the main checkout, for the real-path comparison
 */

import { mkdirSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { gitIn, ensureGitIdentity } from "./git-worktree-fixture.ts";
import { trackedTempDir } from "./git-test-env.ts";

/** Every directory the fixture built, keyed by the role a table row names. */
export interface GitConfigFixture {
  root: string;
  main: string;
  worktree: string;
  outside: string;
  nonrepo: string;
  nested: string;
  symlink: string;
  /** The main checkout's `.git` — what a `--git-dir` row names. */
  gitDir: string;
  /** The throwaway repository's `.git`, for the aim rows that name a repository directly. */
  outsideGitDir: string;
}

/**
 * Build the five repositories and directories. Idempotent per process and
 * registered for cleanup through `trackedTempDir`, so a run that dies on the
 * watchdog leaves nothing behind beyond what the gate's tmpfs reaps.
 */
export function buildGitConfigFixture(): GitConfigFixture {
  ensureGitIdentity();
  const root = trackedTempDir("pi-ens-gitcfg-");
  const main = path.join(root, "checkout");
  const worktree = path.join(root, "linked");
  const outside = path.join(root, "throwaway");
  const nonrepo = path.join(root, "not-a-repo");
  const nested = path.join(main, "scratch", "probe");
  const symlink = path.join(root, "view");

  mkdirSync(main, { recursive: true });
  gitIn(main, ["init", "-q", "--initial-branch=main"]);
  gitIn(main, ["commit", "--allow-empty", "-qm", "base"]);
  gitIn(main, ["worktree", "add", "-q", "-b", "linked", worktree]);

  mkdirSync(outside, { recursive: true });
  gitIn(outside, ["init", "-q", "--initial-branch=main"]);
  gitIn(outside, ["commit", "--allow-empty", "-qm", "base"]);

  mkdirSync(nonrepo, { recursive: true });
  mkdirSync(nested, { recursive: true });
  symlinkSync(main, symlink);

  return {
    root,
    main,
    worktree,
    outside,
    nonrepo,
    nested,
    symlink,
    gitDir: path.join(main, ".git"),
    outsideGitDir: path.join(outside, ".git"),
  };
}

/** Remove a fixture built earlier in the process (the mutant rows rebuild one). */
export function removeGitConfigFixture(fx: GitConfigFixture): void {
  rmSync(fx.root, { recursive: true, force: true });
}

/** Substitute every `@<role>` placeholder in a row's command for its real path. */
export function materialise(command: string, fx: GitConfigFixture): string {
  return command
    .replace(/@GITDIR/g, fx.gitDir)
    .replace(/@main/g, fx.main)
    .replace(/@worktree/g, fx.worktree)
    .replace(/@outside/g, fx.outside)
    .replace(/@nonrepo/g, fx.nonrepo)
    .replace(/@gitdir/g, fx.gitDir)
    .replace(/@outside\/\.git/g, fx.outsideGitDir)
    .replace(/@nested/g, fx.nested)
    .replace(/@symlink/g, fx.symlink);
}
