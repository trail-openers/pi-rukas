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


process.exit(failed() === 0 ? 0 : 1);
