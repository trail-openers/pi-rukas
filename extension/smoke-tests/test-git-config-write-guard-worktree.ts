#!/usr/bin/env bun
/**
 * #2889 — a work tree the command names must not move the target git writes to.
 *
 * The #2880 resolver read `--work-tree` / `GIT_WORK_TREE=` as a location and asked
 * `rev-parse --show-toplevel` with its cwd set to the directory the override named.
 * Measured against real git, that is the wrong question: `--show-toplevel` prints a
 * work-tree override verbatim — even for a path that holds no repository, where the
 * same git refuses to answer for its own cwd — while `git config` writes the
 * repository it discovers from the RUN directory. So a write run from the protected
 * checkout with its work tree pointed at a throwaway was ALLOWED by the guard and
 * still wrote the checkout's `.git/config`.
 *
 * This file pins git's own behaviour, by writing and reading the key back, so the
 * rows in `lib/git-config-guard-tables.ts` that refuse or allow the same command
 * texts are judged against what git does and not against the guard's model of it:
 *
 *   W1  a work-tree-only override from the checkout writes the CHECKOUT's config;
 *   W2  the same spelling naming a path that does not exist writes the run directory's;
 *   W3  a work tree beside a named git directory writes the NAMED repository;
 *   W4  the guard's verdict for each of those command texts, asked with the protected
 *       root as a PARAMETER (`contextOf`), never by chdir.
 *
 * Every `git config` write here runs in a throwaway repository the fixture built
 * under the system temp directory, with the location variables set on the COMMAND
 * (`gitTestEnv()` deletes them from the environment it hands a child, so an inherited
 * one would make the row test nothing). No row writes a repository of this project,
 * and no row chdirs: the guard is always handed `contextOf(fx.main)`.
 */

import { assert, exit } from "./lib/assert-rig.ts";
import {
  buildGitConfigFixture,
  removeGitConfigFixture,
  writeLandedIn,
} from "./lib/git-config-guard-fixture.ts";
import { contextOf, shippedExecutor } from "./lib/git-config-guard-mutant.ts";
import { sharedConfigWriteRefusal } from "../src/git-config-write-guard.ts";

const fx = buildGitConfigFixture();

/** A key one row writes, unique enough to tell the two configs apart. */
let n = 0;
const nextKey = (): string => `p${(n++).toString(36)}x8q2`;

/** The guard's verdict for one command text, asked from `cwd` with a parameterised root. */
async function verdict(command: string, cwd: string): Promise<string> {
  const d = await sharedConfigWriteRefusal(command, cwd, shippedExecutor(), process.env, contextOf(fx.main));
  if (d.faulted === true) return "faulted";
  return d.refused === undefined ? "allowed" : "refused";
}

// ============================================================
// W1. A work tree with no git directory writes the repository of the RUN directory.
// ============================================================
{
  const key = nextKey();
  const landed = writeLandedIn(fx, fx.main, { GIT_WORK_TREE: fx.outside }, key);
  assert(landed.join(",") === "main", `W1: GIT_WORK_TREE from the checkout writes the checkout (landed in ${landed.join(",") || "nothing"})`);

  const optKey = nextKey();
  const guard = await verdict(`git --work-tree=${fx.outside} config user.name ${optKey}`, fx.main);
  assert(guard === "refused", `W1: the guard refuses the option spelling of the same write (got ${guard})`);
  const assignment = await verdict(`GIT_WORK_TREE=${fx.outside} git config user.name ${optKey}`, fx.main);
  assert(assignment === "refused", `W1: the guard refuses the assignment spelling too (got ${assignment})`);
}

// ============================================================
// W2. A work tree naming no existing directory changes nothing either.
// ============================================================
{
  const key = nextKey();
  const landed = writeLandedIn(fx, fx.main, { GIT_WORK_TREE: fx.nonexistent }, key);
  assert(landed.join(",") === "main", `W2: a nonexistent work tree writes the run directory's repository (landed in ${landed.join(",") || "nothing"})`);
  const guard = await verdict(`GIT_WORK_TREE=${fx.nonexistent} git config user.name ${key}`, fx.main);
  assert(guard === "refused", `W2: the guard refuses that same command from the checkout (got ${guard})`);
}

// ============================================================
// W3. A work tree BESIDE a named git directory: the named repository is written.
// ============================================================
{
  const key = nextKey();
  const landed = writeLandedIn(
    fx,
    fx.main,
    { GIT_DIR: fx.outsideGitDir, GIT_WORK_TREE: fx.main },
    key,
  );
  assert(landed.join(",") === "outside", `W3: a work tree beside GIT_DIR writes the named repository (landed in ${landed.join(",") || "nothing"})`);
  const named = await verdict(`GIT_DIR=${fx.outsideGitDir} GIT_WORK_TREE=${fx.main} git config user.name ${key}`, fx.main);
  assert(named === "allowed", `W3: the guard allows that same command (got ${named})`);
}

// ============================================================
// W4. From a verified repository OUTSIDE the set, a work-tree-only write runs.
// ============================================================
{
  const key = nextKey();
  const landed = writeLandedIn(fx, fx.outside, { GIT_WORK_TREE: fx.main }, key);
  assert(landed.join(",") === "outside", `W4: a work tree aimed at the checkout from the throwaway writes the throwaway (landed in ${landed.join(",") || "nothing"})`);
  const guard = await verdict(`GIT_WORK_TREE=${fx.main} git config user.name ${key}`, fx.outside);
  assert(guard === "allowed", `W4: a work tree naming the checkout moves nothing from outside it (got ${guard})`);

  const ownKey = nextKey();
  const own = writeLandedIn(fx, fx.outside, { GIT_WORK_TREE: fx.nonexistent }, ownKey);
  assert(own.join(",") === "outside", `W4: a nonexistent work tree in the throwaway writes the throwaway (landed in ${own.join(",") || "nothing"})`);
  const ownGuard = await verdict(`GIT_WORK_TREE=${fx.nonexistent} git config user.name ${ownKey}`, fx.outside);
  assert(ownGuard === "allowed", `W4: the guard allows that write (got ${ownGuard})`);
}

// ============================================================
// W5. The run directory is the directory the last `-C` left, with a tree ignored.
// ============================================================
{
  // A git directory naming the checkout, handed from the throwaway's own directory:
  // the named repository is written, the same way a tree beside it changes nothing.
  const key = nextKey();
  const landed = writeLandedIn(fx, fx.outside, { GIT_DIR: fx.gitDir }, key);
  assert(landed.join(",") === "main", `W5: a git directory naming the checkout from the throwaway writes the checkout (landed in ${landed.join(",") || "nothing"})`);
  // No `-C` write here: that would land in a repository this row does not own, so the
  // guard is only ASKED about the `-C` shapes, with the protected root as a parameter.
  const intoThrowaway = await verdict(`git -C ${fx.outside} --work-tree=${fx.main} config user.name ${key}`, fx.main);
  assert(intoThrowaway === "allowed", `W5: a -C into the throwaway with a work tree at the checkout is judged by the -C directory (got ${intoThrowaway})`);
  const intoCheckout = await verdict(`git -C ${fx.main} --work-tree=${fx.outside} config user.name ${key}`, fx.outside);
  assert(intoCheckout === "refused", `W5: a -C into the checkout with a work tree at the throwaway is a checkout write (got ${intoCheckout})`);
}

removeGitConfigFixture(fx);
console.log(`\nexit ${exit}`);
process.exit(exit);
