#!/usr/bin/env bun
/**
 * #3534 — the lens prompt describes the checkout the reviewer actually gets.
 *
 * The lens builder is pure and runs before reviewer isolation. The isolation
 * wrapper therefore owns the commit-specific note: it is added only after a
 * throwaway tree has been opened at the reviewed head. This test captures the
 * spec at that boundary and reads HEAD in the tree while it still exists.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { lensPromptFor } from "../src/lens-review-format.ts";
import { LENS_ROSTER } from "../src/lens-roster.ts";
import { runWithReviewerTree } from "../src/spawn-reviewer-isolation.ts";
import type { DispatchResult, DispatchSpec } from "../src/types.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { isolateLedger } from "./lib/review-ledger-test-helpers.ts";
import { makeGit } from "./lib/reviewer-child-stub.ts";

isolateLedger();
const gitEnv = gitTestEnv();

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const result = (spec: DispatchSpec): DispatchResult => ({
  role: spec.role,
  ok: true,
  text: "",
  toolUses: [],
  ms: 0,
  exitCode: 0,
});

const root = mkdtempSync(path.join(os.tmpdir(), "lens-working-directory-"));
try {
  const repo = path.join(root, "repo");
  mkdirSync(repo);
  const git = makeGit(repo, gitEnv);
  git.run("init", "-q", "-b", "main");
  git.run("config", "user.email", "t@example.com");
  git.run("config", "user.name", "test");
  writeFileSync(path.join(repo, "f.txt"), "base\n");
  git.run("add", "-A");
  git.run("commit", "-q", "-m", "base");
  const base = git.out("rev-parse", "HEAD");
  writeFileSync(path.join(repo, "f.txt"), "reviewed head\n");
  git.run("add", "-A");
  git.run("commit", "-q", "-m", "reviewed head");
  const head = git.out("rev-parse", "HEAD");
  assert(base !== head, "the fixture has distinct base and reviewed-head commits");
  git.run("checkout", "-q", base);
  assert(git.out("rev-parse", "HEAD") === base, "the caller cwd is deliberately at the base");

  const prompt = lensPromptFor(LENS_ROSTER[0]!, "diff", "ctx", undefined, []);
  let seen: DispatchSpec | undefined;
  let treeHead = "";
  await runWithReviewerTree(
    { role: "code-review-specialist", prompt, cwd: repo, reviewedHeadSha: head },
    async (spec) => {
      seen = spec;
      treeHead = makeGit(spec.cwd!, gitEnv).out("rev-parse", "HEAD");
      return result(spec);
    },
  );
  assert(seen !== undefined && seen.cwd !== repo, "the reviewer was given a throwaway tree");
  assert(treeHead === head, "the tree given to the child is at the reviewed head");
  assert(
    seen?.prompt.includes(`commit ${treeHead}`) === true,
    "the composed lens prompt names the exact commit held by that tree",
  );
  assert(
    !seen?.prompt.includes(`commit ${base}`) && !/base commit|NOT the branch/i.test(seen?.prompt ?? ""),
    "the prompt does not describe the reviewed-head tree as the base checkout",
  );

  const plain = path.join(root, "plain");
  mkdirSync(plain);
  let fallback: DispatchSpec | undefined;
  await runWithReviewerTree(
    { role: "code-review-specialist", prompt, cwd: plain },
    async (spec) => {
      fallback = spec;
      return result(spec);
    },
  );
  assert(fallback?.cwd === plain && fallback.failOpen === true, "a missing tree falls back to the caller cwd");
  assert(
    !/commit [0-9a-f]{40}/i.test(fallback?.prompt ?? "") &&
      !/base commit|NOT the branch/i.test(fallback?.prompt ?? ""),
    "the no-tree prompt does not invent a commit or retain the base-checkout claim",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);
