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
  stubGit,
  withPath,
} from "./lib/install-channel-fixture.ts";
import { rmSync } from "node:fs";
import { existsSync } from "node:fs";
import path from "node:path";

const { assert, failed } = makeAssert();

/**
 * Rewrite the extracted channel step, refusing to build a mutant that matched
 * nothing — a mutant that silently equals production is a green row that tested
 * nothing.
 */
function mutateStep(label: string, edits: [string, string][]): string {
  let body = extractFn("install_checkout_channel");
  for (const [from, to] of edits) {
    if (!body.includes(from)) {
      throw new Error(`mutant ${label}: pattern not found in install_checkout_channel() — ${from}`);
    }
    body = body.replace(from, to);
  }
  return body;
}

/** Run a rewritten step over `dir` on one channel, with the helper's collaborators. */
function stepWith(
  mutatedStep: string,
  dir: string,
  name: string,
): { stdout: string; stderr: string; status: number | null } {
  const body = [
    extractFn("newest_release_tag"),
    extractFn("channel_remote_url"),
    extractFn("channel_remote_head_branch"),
    extractFn("refuse_dirty_checkout"),
    mutatedStep,
    `install_checkout_channel '${name}'`,
  ].join("\n");
  return bash(body, dir);
}

/** Rewrite one extracted collaborator, refusing a mutant that matched nothing. */
function mutateGuard(fn: string, label: string, edits: [string, string][]): string {
  let body = extractFn(fn);
  for (const [from, to] of edits) {
    if (!body.includes(from)) {
      throw new Error(`mutant ${label}: pattern not found in ${fn}() — ${from}`);
    }
    body = body.replace(from, to);
  }
  return body;
}

// ---------------------------------------------------------------- the move

{
  // The release path from a SHALLOW clone with no tag objects — a shape
  // operators use, and the reason the step must fetch tags itself: a shallow
  // clone carries no tag objects, so the tag list would otherwise be empty and
  // a healthy clone would be refused. The fetch has to be the first move, and
  // its success is what makes the tag list non-empty at all.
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

{
  // A clone whose LOCAL branch of the default-branch name sits behind the
  // fetched tip is the shape the edge channel used to get wrong: `git fetch`
  // with an explicit refspec does not update refs/heads/<branch>, so checking
  // that branch out by name reported success at the OLD commit. The tip is what
  // must be installed, and a move that lands elsewhere must refuse rather than
  // call an old commit the edge.
  const { dir, remote } = seedRepo("edge-stale", 2, [
    { name: "v1.0.0", at: 1 },
    { name: "v1.1.0", at: 2 },
  ]);
  const tip = runGit(dir, ["rev-parse", "--verify", "main"]);
  const clone = cloneOf(remote);
  runGit(clone, ["reset", "-q", "--hard", "HEAD~1"]);
  const stale = runGit(clone, ["rev-parse", "--verify", "HEAD"]);
  assert(stale !== tip, "the fixture's local main sits behind the remote's tip");
  const r = channel(clone, "edge");
  assert(
    r.status === 0 && runGit(clone, ["rev-parse", "HEAD"]) === tip,
    `a stale local branch does not become the edge: HEAD ends at origin's tip (status ${r.status}, HEAD ${runGit(clone, ["rev-parse", "--short", "HEAD"])}, tip ${tip.slice(0, 7)})`,
  );

  // The mutant: resolve the tip from the LOCAL branch instead of the fetched
  // ref — the pre-fix shape, which read `main` rather than `origin/main` — and
  // drop the post-move verification that catches it. Together they are the
  // attack the review reproduced: success reported at the OLD commit.
  const bodyNoGuard = mutateStep("edge-no-guard", [
    ['target="$(git rev-parse --verify --quiet "refs/remotes/origin/$branch")"', 'target="$(git rev-parse --verify --quiet "refs/heads/$branch")"'],
    ['if [ "$(git rev-parse HEAD)" != "$target" ]; then', "    if false; then"],
  ]);
  const stale2 = cloneOf(remote);
  runGit(stale2, ["reset", "-q", "--hard", "HEAD~1"]);
  const m = stepWith(bodyNoGuard, stale2, "edge");
  assert(
    m.status === 0 && runGit(stale2, ["rev-parse", "HEAD"]) === stale,
    `mutant: without the post-move verification a stale local branch installs at the OLD commit and exits 0 (status ${m.status}, HEAD ${runGit(stale2, ["rev-parse", "--short", "HEAD"])})`,
  );

  const trustLocal = mutateStep("edge-trusts-branch", [
    ['if [ "$local_branch" = "$target" ]; then', "    if true; then"],
  ]);
  const stale3 = cloneOf(remote);
  runGit(stale3, ["reset", "-q", "--hard", "HEAD~1"]);
  const m2 = stepWith(trustLocal, stale3, "edge");
  assert(
    m2.status === 1 && m2.stderr.includes("nothing was installed"),
    `mutant: trusting the local branch, the guard refuses naming the cause instead of the old commit (status ${m2.status}, stderr ${JSON.stringify(m2.stderr)})`,
  );
}

{
  // A LOCAL branch whose name collides with the winning tag's is the shape that
  // makes a bare `git checkout <name>` resolve through refs/heads first: git
  // checks out the wrong commit and exits 0. The step must move to the
  // resolved object id, which nothing can shadow.
  const { dir, remote } = seedRepo("tag-shadow", 3, [
    { name: "v1.0.0", at: 1 },
    { name: "v2.0.0", at: 3 },
  ]);
  const tagCommit = runGit(dir, ["rev-parse", "--verify", "refs/tags/v2.0.0^{commit}"]);
  // The operator's own local branch, named exactly like the newest release tag
  // and sitting at a different commit — the shape that makes a bare
  // `git checkout <name>` resolve through refs/heads before refs/tags.
  const shadowBranch = (): string => {
    const c = cloneOf(remote);
    runGit(c, ["branch", "v2.0.0", "main~1"]);
    return c;
  };
  const clone = shadowBranch();
  const branchCommit = runGit(clone, ["rev-parse", "--verify", "refs/heads/v2.0.0"]);
  assert(
    tagCommit !== branchCommit &&
      runGit(clone, ["rev-parse", "--verify", "refs/tags/v2.0.0^{commit}"]) === tagCommit,
    "the clone holds a local branch and a tag of the same name at two different commits",
  );
  const r = channel(clone, "release");
  assert(
    r.status === 0 && runGit(clone, ["rev-parse", "HEAD"]) === tagCommit,
    `the install lands on the tag's commit, not the colliding branch's (status ${r.status}, HEAD ${runGit(clone, ["rev-parse", "--short", "HEAD"])}, tag ${tagCommit.slice(0, 7)}, branch ${branchCommit.slice(0, 7)})`,
  );
  assert(
    r.stdout.includes("checked out v2.0.0"),
    `the success line still names the tag the operator asked for (stdout ${JSON.stringify(r.stdout)})`,
  );

  // The mutant that checks out by name: with the post-move guard removed this is
  // the silent wrong-commit install the review reproduced.
  const byName = mutateStep("release-detach-by-name", [
    ['if ! git checkout --detach "$release_commit"; then', 'if ! git checkout --detach "$release_tag" 2>/dev/null; then'],
    ['if [ "$(git rev-parse HEAD)" != "$release_commit" ]; then', "    if false; then"],
  ]);
  const clone2 = shadowBranch();
  const m = stepWith(byName, clone2, "release");
  assert(
    m.status === 0 && runGit(clone2, ["rev-parse", "HEAD"]) === branchCommit,
    `mutant: detach by tag NAME installs the colliding branch's commit and exits 0 (status ${m.status}, HEAD ${runGit(clone2, ["rev-parse", "--short", "HEAD"])})`,
  );
}

{
  // The fetch is the installer's one network child, so it must never be able to
  // ask a human a question: the row drives it through a stub git that records
  // its own environment, which is the only way to pin what was EXPORTED rather
  // than what the code appears to export.
  const { remote } = seedRepo("fetch-env", 1, [{ name: "v1.0.0" }]);
  const clone = cloneOf(remote, { stripTags: true });
  const stub = stubGit({ failFetch: true });
  const r = channel(clone, "release", undefined, {
    ...withPath(stub.bin),
    ...stub.env,
    GIT_TERMINAL_PROMPT: "",
    GIT_SSH_COMMAND: "",
  });
  const recorded = readFileSync(stub.log, "utf8");
  assert(
    r.status === 1 && r.stderr.includes("fetch"),
    `a fetch that fails is a refusal naming the fetch (status ${r.status})`,
  );
  assert(
    r.stderr.includes("edge"),
    `the release channel's fetch refusal offers the edge channel (stderr ${JSON.stringify(r.stderr)})`,
  );
  assert(
    recorded.includes("GIT_TERMINAL_PROMPT=0"),
    `the fetch runs with GIT_TERMINAL_PROMPT=0 exported (recorded ${JSON.stringify(recorded)})`,
  );
  assert(
    /GIT_SSH_COMMAND=ssh -o BatchMode=yes -o ConnectTimeout=30/.test(recorded),
    `the fetch runs with a BatchMode GIT_SSH_COMMAND default (recorded ${JSON.stringify(recorded)})`,
  );
  assert(
    /timeout=(present|absent)/.test(recorded),
    `the fetch is wrapped in timeout where the platform ships one (recorded ${JSON.stringify(recorded)})`,
  );

  // The same stub on the edge channel: the refusal names the CALLER's channel
  // and does not offer a flag the operator already passed.
  const stubEdge = stubGit({ failFetch: true });
  const cloneEdge = cloneOf(remote);
  const rEdge = channel(cloneEdge, "edge", undefined, {
    ...withPath(stubEdge.bin),
    ...stubEdge.env,
  });
  assert(
    rEdge.status === 1 && rEdge.stderr.includes("edge refused"),
    `the edge channel's fetch refusal names the edge channel (stderr ${JSON.stringify(rEdge.stderr)})`,
  );
  assert(
    !rEdge.stderr.includes("--edge"),
    `the edge channel's refusal does not offer --edge to someone who asked for it (stderr ${JSON.stringify(rEdge.stderr)})`,
  );

  // A dirty tree refuses BEFORE the fetch: a refusal that moved refs would make
  // "nothing was moved" false, so the stub records whether git was ever asked.
  const stubDirty = stubGit({ failFetch: false });
  const cloneDirty = cloneOf(remote, { stripTags: true });
  put(cloneDirty, "f.txt", "operator work\n");
  const rDirty = channel(cloneDirty, "release", undefined, {
    ...withPath(stubDirty.bin),
    ...stubDirty.env,
  });
  assert(
    rDirty.status === 1 && !existsSync(stubDirty.log),
    `a dirty tree is refused with no fetch at all — no ref moved (status ${rDirty.status}, fetch invoked: ${existsSync(stubDirty.log)})`,
  );
  assert(
    runGit(cloneDirty, ["tag", "--list"]) === "",
    "the clone still has no tags — the fetch never ran",
  );
}

{
  // An in-progress merge, cherry-pick or rebase is dirt even where the status
  // looks clean: the operation's state is what the move would drop.
  const { remote } = seedRepo("inprogress", 3, [{ name: "v1.0.0", at: 3 }]);
  const clone = cloneOf(remote);
  runGit(clone, ["checkout", "-q", "-b", "side"]);
  put(clone, "s.txt", "side\n");
  runGit(clone, ["add", "-A"]);
  runGit(clone, ["commit", "-q", "-m", "side"]);
  runGit(clone, ["checkout", "-q", "main"]);
  runGit(clone, ["merge", "--no-ff", "--no-commit", "side"]);
  assert(
    runGit(clone, ["rev-parse", "--git-path", "MERGE_HEAD"]) !== "" &&
      existsSync(path.join(clone, ".git", "MERGE_HEAD")),
    "the fixture is mid-merge",
  );
  const before = runGit(clone, ["rev-parse", "HEAD"]);
  const r = channel(clone, "release");
  assert(
    r.status === 1 && r.stderr.includes("in progress"),
    `an in-progress merge refuses the move and names the state (status ${r.status}, stderr ${JSON.stringify(r.stderr)})`,
  );
  assert(
    runGit(clone, ["rev-parse", "HEAD"]) === before,
    "the merge was neither completed nor discarded by the refusal",
  );

  // The mutant that removes the state check: with a clean-looking index only
  // this guard stands between a half-merged tree and an install. The guard lives
  // in the extracted collaborator, so the mutant rewrites that function.
  const noStateBody = [
    extractFn("newest_release_tag"),
    extractFn("channel_remote_url"),
    extractFn("channel_remote_head_branch"),
    mutateGuard("refuse_dirty_checkout", "no-state-check", [
      ['if [ -e "$(git rev-parse --git-path "$state" 2>/dev/null)" ]; then', "    if false; then"],
    ]),
    extractFn("install_checkout_channel"),
    "install_checkout_channel 'release'",
  ].join("\n");
  const clone2 = cloneOf(remote);
  runGit(clone2, ["checkout", "-q", "-b", "side2"]);
  // The side branch touches only a file mainline does NOT touch, so the merge is
  // conflict-free and stages no new path: MERGE_HEAD is written while the status
  // stays empty, which is the only shape where the state check, and nothing
  // else, refuses the move.
  runGit(clone2, ["commit", "-q", "--amend", "-m", "side2 no new files"]);
  runGit(clone2, ["checkout", "-q", "main"]);
  runGit(clone2, ["merge", "--no-ff", "--no-commit", "side2"]);
  // `--absolute-git-dir`, not `.git`: a fixture clone's gitdir is where the row
  // cannot guess, and a literal `.git/MERGE_HEAD` that does not exist turns a
  // green behaviour into a red assertion about a path.
  const gitDir = runGit(clone2, ["rev-parse", "--absolute-git-dir"]);
  assert(
    existsSync(path.join(gitDir, "MERGE_HEAD")) &&
      runGit(clone2, ["status", "--porcelain=v1", "-uno"]) === "",
    `the mutant's fixture is mid-merge with nothing the dirt check can see (MERGE_HEAD at ${gitDir}, status ${JSON.stringify(runGit(clone2, ["status", "--porcelain=v1", "-uno"]))})`,
  );
  const m = bash(noStateBody, clone2);
  assert(
    m.status === 0,
    `mutant: without the state check a mid-merge checkout is moved anyway (status ${m.status}, stderr ${JSON.stringify(m.stderr)})`,
  );
}

process.exit(failed() === 0 ? 0 : 1);
