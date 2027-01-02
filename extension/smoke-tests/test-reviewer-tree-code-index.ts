#!/usr/bin/env bun
/**
 * #2329 — a reviewer child in a throwaway tree is told which codebase-memory
 * project to query. The tree under TMPDIR has no index, and no indexed root
 * contains it, so a project name derived from the child's own cwd answers
 * "project not found". The name it is given is the reviewed checkout's own,
 * or the main checkout's when the reviewed tree sits under its `.worktrees/`.
 *
 * Drives `runWithReviewerTree` with a capturing dispatch against a real temp
 * repo: what the dispatch receives is what the child's prompt carries.
 */
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { lensPromptFor } from "../src/lens-review-format.ts";
import { LENS_ROSTER } from "../src/lens-roster.ts";
import { codebaseMemoryProject, codeIndexNote } from "../src/reviewer-tree.ts";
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

// The server's own derivation, pinned on the field name and the edge rules.
assert(
  codebaseMemoryProject("/home/boss/tehas/work/tehas") === "home-boss-tehas-work-tehas",
  "an absolute root maps to its path with '/' as '-' and no leading dash",
);
assert(
  codebaseMemoryProject("/srv/my project//a..b/") === "srv-my-project-a.b",
  "unsafe bytes become '-', runs of '-' and '.' collapse, a trailing '-' goes",
);
assert(codebaseMemoryProject("/srv/ä") === "srv-c3a4", "a non-ASCII byte becomes two hex digits");

const noIndexNote = codeIndexNote(undefined, "0123456789abcdef0123456789abcdef01234567");
assert(
  noIndexNote.includes("commit 0123456789abcdef0123456789abcdef01234567"),
  "a reviewer tree without an index still names its commit",
);
assert(!noIndexNote.includes("project"), "a missing index does not produce index instructions");

const main = realpathSync(mkdtempSync(path.join(os.tmpdir(), "rev-2329-")));
const git = makeGit(main, gitEnv);
git.run("init", "-q", "-b", "main");
writeFileSync(path.join(main, "f.txt"), "one\n");
git.run("add", "-A");
git.run("-c", "user.email=t@example.com", "-c", "user.name=test", "commit", "-q", "-m", "base");
const reviewed = path.join(main, ".worktrees", "issue-7");
git.run("worktree", "add", "-q", "-b", "issue-7", reviewed);
const head = git.out("rev-parse", "HEAD");

const capture = async (role: string, cwd = reviewed, prompt = "REVIEW THIS") => {
  let seen: DispatchSpec | undefined;
  let treeHead = "";
  await runWithReviewerTree({ role, prompt, cwd }, async (s) => {
    seen = s;
    if (s.cwd !== undefined) {
      try {
        treeHead = makeGit(s.cwd, gitEnv).out("rev-parse", "HEAD");
      } catch {
        // The fail-open case deliberately keeps a non-repository cwd.
      }
    }
    return { role, ok: true, text: "", toolUses: [] } as unknown as DispatchResult;
  });
  return { spec: seen as DispatchSpec, treeHead };
};

const lensEntry = LENS_ROSTER[0];
if (!lensEntry) throw new Error("precondition: the bundled lens roster resolves an entry");
const lensPrompt = lensPromptFor(lensEntry, "diff --git a/a b/a", "ctx", undefined, []);
const lens = await capture(
  "code-review-specialist",
  reviewed,
  `${lensPrompt}\nREVIEW THIS`,
);
const expected = codebaseMemoryProject(main);
assert(
  lens.spec.cwd !== reviewed && lens.spec.cwd?.includes("pi-rukas-review-") === true,
  "the lens child runs in a throwaway tree",
);
assert(
  lens.spec.prompt.includes(`project "${expected}"`),
  `a .worktrees/ tree's reviewer is given the main checkout's project (${expected})`,
);
const promptCommit = lens.spec.prompt.match(/throwaway copy at commit ([0-9a-f]{40})/)?.[1];
assert(
  lens.treeHead === head && promptCommit === lens.treeHead,
  "the prompt names the commit of the tree supplied to the lens child",
);
assert(
  !lens.spec.prompt.includes("checked out at the **base commit**"),
  "the isolated lens prompt does not contradict the tree's reviewed-head commit",
);
assert(
  lens.spec.prompt.includes(`commit ${head}`) && !lens.spec.prompt.includes(main),
  "the prompt names the pinned SHA and not the live checkout's path",
);
assert(lens.spec.prompt.endsWith("REVIEW THIS"), "the caller's prompt follows the note unchanged");

const adv = await capture("adversarial-developer");
assert(adv.spec.prompt.includes(`project "${expected}"`), "the adversarial child is given it too");

const sibling = `${main}-sibling`;
git.run("worktree", "add", "-q", "-b", "issue-8", sibling);
const sib = await capture("code-review-specialist", sibling);
assert(
  sib.spec.prompt.includes(`project "${codebaseMemoryProject(sibling)}"`),
  "a sibling worktree's reviewer is given that worktree's own project",
);

const plain = mkdtempSync(path.join(os.tmpdir(), "rev-2329-plain-"));
const fallback = await capture("code-review-specialist", plain, lensPrompt);
assert(fallback.spec.cwd === plain, "a failed tree creation leaves the child in the caller's cwd");
assert(
  !/commit [0-9a-f]{40}/.test(fallback.spec.prompt),
  "the fail-open lens prompt does not claim an unlooked-up commit",
);
assert(
  fallback.spec.prompt.includes("this prompt does not establish one"),
  "the fail-open lens prompt says that no commit is established",
);

const priorIsolation = process.env.PI_ENSEMBLE_REVIEWER_ISOLATION;
process.env.PI_ENSEMBLE_REVIEWER_ISOLATION = "0";
const optedOut = await capture("code-review-specialist", reviewed, lensPrompt);
if (priorIsolation === undefined) delete process.env.PI_ENSEMBLE_REVIEWER_ISOLATION;
else process.env.PI_ENSEMBLE_REVIEWER_ISOLATION = priorIsolation;
assert(optedOut.spec.cwd === reviewed, "the opt-out leaves the child in the reviewed cwd");
assert(
  !/commit [0-9a-f]{40}/.test(optedOut.spec.prompt),
  "a refused tree creation does not add a commit note to the lens prompt",
);

process.exit(exit);
