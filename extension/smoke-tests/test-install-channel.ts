#!/usr/bin/env bun
/**
 * The channel step (#2919) — moving the checkout, and refusing to.
 *
 * `install_checkout_channel` is the entry point install.sh calls before its
 * first side effect. These rows drive it against real clones of a local mirror
 * remote: no row touches the network, and no row can be satisfied by a host that
 * happens to have a stale tag cached.
 *
 * The rows split along the two things the step promises. It MOVES the checkout —
 * to the release tag, or to the default branch tip under the edge channel,
 * preserving what the operator and the last install put in the tree. And it
 * REFUSES — on a dirty tree, on an unreachable fetch, on an empty tag list —
 * always naming the cause, never moving anything, and never falling through to
 * main as if that were the answer.
 */

import {
  bash,
  channel,
  cloneOf,
  extractFn,

  makeAssert,
  put,
  readFileSync,
  refuse,
  runGit,
  seedRepo,
} from "./lib/install-channel-fixture.ts";
import { rmSync } from "node:fs";
import path from "node:path";

const { assert, failed } = makeAssert();

// ---------------------------------------------------------------- the move

{
  // The release path from a SHALLOW clone with no tag objects — the shape the
  // README tells operators to run. The fetch has to be the first move, and its
  // success is what makes the tag list non-empty at all.
  const { remote } = seedRepo("release-flow", 2, [
    { name: "v0.9.0", at: 1 },
    { name: "v0.10.0", at: 2 },
    { name: "v0.10.1-rc1", at: 2 },
    { name: "v9", at: 2 },
  ]);
  const clone = cloneOf(remote, { depth: 1, stripTags: true });
  assert(runGit(clone, ["tag", "--list"]) === "", "the shallow clone starts with no tags at all");
  const r = channel(clone, "release");
  assert(
    r.status === 0 && r.stdout.includes("checked out v0.10.0"),
    `release channel moves a shallow clone to the newest release tag (status ${r.status}, stdout ${JSON.stringify(r.stdout)})`,
  );
  assert(
    runGit(clone, ["describe", "--tags", "--exact-match", "HEAD"]) === "v0.10.0",
    "HEAD is the release tag itself",
  );
}

{
  // The move preserves untracked build output — the `dist/prompts/` and
  // `extension/aot/` the previous install wrote, which install.sh's registration
  // picker then reads to decide what to register. A forced checkout or a hard
  // reset would sweep them and the picker would silently fall back to TypeScript.
  const { remote } = seedRepo("preserve", 2, [
    { name: "v1.0.0", at: 1 },
    { name: "v1.1.0", at: 2 },
  ]);
  const clone = cloneOf(remote, { depth: 1 });
  put(clone, "dist/prompts/standard/developer.md", "built by the last install\n");
  put(clone, "extension/aot/.built", "");
  const r = channel(clone, "release");
  assert(r.status === 0, `the move succeeded (status ${r.status})`);
  assert(
    readFileSync(path.join(clone, "dist/prompts/standard/developer.md"), "utf8") ===
      "built by the last install\n" &&
      readFileSync(path.join(clone, "extension/aot/.built"), "utf8") === "",
    "the untracked build output survives the move — no forced checkout, no hard reset",
  );
}

{
  // --edge lands ON the default branch, not a detached HEAD, so the documented
  // update recipe still does something afterwards.
  const { dir, remote } = seedRepo("edge", 2, [
    { name: "v1.0.0", at: 1 },
    { name: "v1.1.0", at: 2 },
  ]);
  const tip = runGit(dir, ["rev-parse", "--verify", "main"]);
  const clone = cloneOf(remote, { depth: 1 });
  const r = channel(clone, "edge");
  assert(
    r.status === 0 && r.stdout.includes("edge"),
    `the edge channel reports the channel it installed (status ${r.status}, stdout ${JSON.stringify(r.stdout)})`,
  );
  const branch = runGit(clone, ["symbolic-ref", "--short", "HEAD"]);
  assert(
    branch === "main" && runGit(clone, ["rev-parse", "HEAD"]) === tip,
    `the edge channel sits ON the default branch at its tip (got ${branch}@${runGit(clone, ["rev-parse", "--short", "HEAD"])})`,
  );
}

{
  // A checkout the release channel already moved can be moved back: the operator
  // who hit a bad release goes to the edge without re-cloning.
  const { dir, remote } = seedRepo("back", 2, [
    { name: "v1.0.0", at: 1 },
    { name: "v1.1.0", at: 2 },
  ]);
  const clone = cloneOf(remote);
  assert(channel(clone, "release").status === 0, "the release channel moved the checkout");
  const tip = runGit(dir, ["rev-parse", "--verify", "main"]);
  const r = channel(clone, "edge");
  assert(
    r.status === 0 && runGit(clone, ["rev-parse", "HEAD"]) === tip,
    "the edge channel moves a release checkout back to the branch tip",
  );
}

// --------------------------------------------------------------- the refusals

{
  // The dirty-tree guard's boundary is git's own: a tracked modification or a
  // staged change refuses and lists its files; untracked and ignored paths never
  // do, because the previous install wrote them.
  const { dir } = seedRepo("dirty", 1, [{ name: "v1.0.0" }]);
  assert(refuse(dir).status === 0, "a clean tree is safe to move");

  put(dir, "f.txt", "edited by the operator\n");
  const modified = refuse(dir);
  assert(
    modified.status === 1 && modified.stderr.includes("f.txt"),
    `a tracked modification refuses and names the file (status ${modified.status})`,
  );
  runGit(dir, ["checkout", "-q", "--", "f.txt"]);

  put(dir, "staged.txt", "new tracked file\n");
  runGit(dir, ["add", "staged.txt"]);
  const staged = refuse(dir);
  assert(
    staged.status === 1 && staged.stderr.includes("staged.txt"),
    `a staged change refuses and names the file (status ${staged.status})`,
  );
  runGit(dir, ["reset", "-q", "staged.txt"]);
  rmSync(path.join(dir, "staged.txt"));

  put(dir, "dist/prompts/standard/developer.md", "built\n");
  put(dir, "extension/aot/index.js", "built\n");
  assert(
    refuse(dir).status === 0,
    "untracked files (the built prompts and bundles a previous install wrote) never refuse the move",
  );
}

{
  // The guard in the step itself, not just in isolation: a dirty tree stops the
  // move and changes nothing.
  const { remote } = seedRepo("dirty-move", 2, [
    { name: "v1.0.0", at: 1 },
    { name: "v1.1.0", at: 2 },
  ]);
  const clone = cloneOf(remote);
  const before = runGit(clone, ["rev-parse", "HEAD"]);
  put(clone, "f.txt", "operator work\n");
  put(clone, "dist/prompts/keep.md", "built\n");
  const r = channel(clone, "release");
  assert(r.status === 1, `a dirty checkout stops the move (status ${r.status})`);
  assert(
    runGit(clone, ["rev-parse", "HEAD"]) === before,
    "HEAD did not move when the tree was dirty",
  );
  assert(
    readFileSync(path.join(clone, "f.txt"), "utf8") === "operator work\n",
    "the operator's own edit is still there — nothing was discarded",
  );

  // The mutant this row exists to catch: a guard that never refuses. Reversing
  // it here would only be evidence if the CLEAN tree could also move, so the
  // same fixture is proven movable first — a dirty tree that refuses because
  // nothing could ever move is not the behaviour under test.
  const movable = cloneOf(remote);
  put(movable, "dist/prompts/keep.md", "built\n");
  const cleanMove = channel(movable, "release");
  assert(
    cleanMove.status === 0 &&
      runGit(movable, ["describe", "--tags", "--exact-match", "HEAD"]) === "v1.1.0",
    `the same fixture moves cleanly when the tree is clean, so the refusal above is the dirt and not a broken fixture (status ${cleanMove.status})`,
  );

  const alwaysClean = extractFn("refuse_dirty_checkout").replace(
    'if ! dirty="$(git status --porcelain=v1 --untracked-files=no 2>/dev/null)"; then',
    'if false; then',
  );
  if (alwaysClean === extractFn("refuse_dirty_checkout")) {
    throw new Error("mutant never-refuses: pattern not found in refuse_dirty_checkout()");
  }
  const mutantClone = cloneOf(remote);
  put(mutantClone, "f.txt", "operator work\n");
  const stepBody = [
    extractFn("newest_release_tag"),
    extractFn("channel_remote_url"),
    extractFn("channel_remote_head_branch"),
    alwaysClean,
    extractFn("install_checkout_channel"),
    "install_checkout_channel 'release'",
  ].join("\n");
  const mutant = bash(stepBody, mutantClone);
  assert(
    mutant.status === 0,
    `mutant: a guard that never refuses moves the dirty tree this row refuses (mutant status ${mutant.status})`,
  );
}

{
  // A fetch failure is a named cause, never a silent read of "this project has
  // no releases" and never a fall through to main.
  const { remote } = seedRepo("fetch-fail", 1, [{ name: "v1.0.0" }]);
  const clone = cloneOf(remote, { stripTags: true });
  const before = runGit(clone, ["rev-parse", "HEAD"]);
  const r = channel(clone, "release", "/nonexistent/no-such-repository");
  assert(r.status === 1, `an unreachable fetch source stops the installer (status ${r.status})`);
  assert(
    r.stderr.includes("fetch") && r.stderr.includes("edge"),
    "the refusal names the failing fetch AND the edge alternative",
  );
  assert(runGit(clone, ["rev-parse", "HEAD"]) === before, "a failed fetch moved nothing");
}

{
  // No release tag anywhere: the cause is named, the alternative offered, and the
  // branch is not installed silently.
  const { remote } = seedRepo("no-tags", 1, []);
  const clone = cloneOf(remote, { stripTags: true });
  const before = runGit(clone, ["rev-parse", "HEAD"]);
  const r = channel(clone, "release");
  assert(r.status === 1, `no release tags stops the release channel (status ${r.status})`);
  assert(
    r.stderr.includes("no release tag") && r.stderr.includes("edge"),
    `the refusal names the empty tag list and offers the edge channel (stderr ${JSON.stringify(r.stderr)})`,
  );
  assert(runGit(clone, ["rev-parse", "HEAD"]) === before, "the empty-tag stop moved nothing");
}

{
  // A checkout with no `origin` at all cannot be resolved from, and says so
  // rather than installing whatever happens to be checked out. `seedRepo` makes
  // the tree without a remote, so this is the shape a vendored copy has — the
  // remote it would clone from is only ever added later.
  const { dir } = seedRepo("no-remote", 1, [{ name: "v1.0.0" }]);
  const before = runGit(dir, ["rev-parse", "HEAD"]);
  assert(runGit(dir, ["remote"]).replace(/\s/g, "") === "", "the fixture has no remote at all");
  const r = channel(dir, "release");
  assert(r.status === 1, `no origin remote stops the channel step (status ${r.status})`);
  assert(r.stderr.includes("origin"), "the refusal names the missing remote");
  assert(runGit(dir, ["rev-parse", "HEAD"]) === before, "the missing-remote stop moved nothing");
}

process.exit(failed() === 0 ? 0 : 1);
