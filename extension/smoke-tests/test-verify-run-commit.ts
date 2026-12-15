#!/usr/bin/env bun
/**
 * The verify-gate event pair names the commit it ran on.
 *
 * A finished gate run carries its command and verdict; without the commit the
 * gate started on, a reader cannot tell which code the verdict is about once
 * the branch moves. The pair therefore captures HEAD and that commit's tree
 * the instant the gate starts, and the completion mirrors those values rather
 * than re-reading them: a result counts for its commit only, and a commit made
 * during or after the gate cannot retag a finished run.
 *
 *   1. a gate run at a tree names that tree's commit and tree object id, on
 *      both halves of the pair;
 *   2. a commit made after the gate started does not change the earlier
 *      event's identity;
 *   3. where git cannot read HEAD (a tree with no commits), the fields are
 *      ABSENT from the event, never guessed — silence stays distinguishable
 *      from a value;
 *   4. the factory mirrors `commit`/`tree` onto both halves of its pair.
 *
 * Offline: temp dirs and real git only, no model, no network, no spawn.
 */

import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { beginVerifyRun, finishVerifyRun } from "../src/work-driver-verify-events.ts";
import { makeVerifyRunEvents } from "../src/workflow-state-events-verify.ts";
import { fixture } from "./lib/consolidated-verify-fixture.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { type Counts, ctxFor, installVerifyCmd, makeExec, stateFor } from "./lib/consolidated-verify-exec.ts";

const execFileP = promisify(execFile);
const git = (cwd: string, args: string[]) => execFileP("git", args, { cwd, env: gitTestEnv() });

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const root = mkdtempSync(path.join(tmpdir(), "pi-verify-commit-"));

try {
  // ---------------------------------------------------- 1+2: the named commit
  const f = await fixture(root, "gate", ["default"]);
  installVerifyCmd(f.repo, "never-written.txt");
  const counts: Counts = { runs: [], repoRoot: f.repo };
  const exec = makeExec(counts, {});
  const ctx = ctxFor(f.repo, 3027, exec);
  const state = stateFor(f, 3027);

  const head = (await git(f.repo, ["rev-parse", "HEAD"])).stdout.trim();
  const headTree = (await git(f.repo, ["rev-parse", "HEAD^{tree}"])).stdout.trim();

  const started = await beginVerifyRun(ctx, state, "develop");
  assert(started !== undefined, "the gate brackets its run when a verify command exists");
  if (started !== undefined) {
    assert(
      started.commit === head,
      `the started event names the commit the gate ran on (got ${JSON.stringify(started.commit)}, expected ${head})`,
    );
    assert(
      started.tree === headTree,
      `the started event names that commit's tree (got ${JSON.stringify(started.tree)}, expected ${headTree})`,
    );

    // A commit lands while the gate is in flight; the gate has not finished,
    // so the pair it closes must still name the tree it actually ran against.
    writeFileSync(path.join(f.repo, "during.txt"), "moved on\n");
    await git(f.repo, ["add", "during.txt"]);
    await git(f.repo, ["commit", "-q", "-m", "task: a commit made during the gate"]);
    const [restarted, completed] = finishVerifyRun(started, true);
    assert(
      restarted?.kind === "verify-started" &&
        completed?.kind === "verify-completed" &&
        completed.commit === head &&
        completed.tree === headTree,
      `a commit made after the gate does not change the finished run's event (completed ${JSON.stringify(completed)})`,
    );
  }

  // ----------------------------------------------------- 3: absent, not guessed
  const bare = path.join(root, "bare");
  mkdirSync(path.join(bare, ".pi"), { recursive: true });
  await git(bare, ["init", "-q", "--initial-branch=main"]);
  writeFileSync(path.join(bare, ".pi", "verify-cmd"), "sh -c 'true'\n");
  const bareCtx = ctxFor(bare, 3028, makeExec({ runs: [], repoRoot: bare }, {}));
  const bareStarted = await beginVerifyRun(bareCtx, stateFor({ baseSha: "", worktrees: {} }, 3028), "develop");
  assert(
    bareStarted !== undefined &&
      !("commit" in bareStarted) &&
      !("tree" in bareStarted),
    `with no commit to read, the fields are absent rather than guessed (${JSON.stringify(bareStarted)})`,
  );

  // --------------------------------------------- 4: the factory mirrors both
  const COMMIT = "f".repeat(40);
  const TREE = "e".repeat(40);
  const pair = makeVerifyRunEvents({
    step: "develop",
    command: "bash scripts/verify.sh",
    target: { kind: "consolidated" },
    commit: COMMIT,
    tree: TREE,
    status: "success",
    ms: 10,
  });
  assert(
    pair.started.commit === COMMIT &&
      pair.started.tree === TREE &&
      pair.completed.commit === COMMIT &&
      pair.completed.tree === TREE,
    "the factory puts the same commit and tree on both halves of the pair",
  );
  const bare2 = makeVerifyRunEvents({
    step: "develop",
    command: "bash scripts/verify.sh",
    target: { kind: "consolidated" },
    status: "success",
    ms: 10,
  });
  assert(
    !("commit" in bare2.started) &&
      !("tree" in bare2.started) &&
      !("commit" in bare2.completed) &&
      !("tree" in bare2.completed),
    "the factory leaves the fields absent when the caller read nothing",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);
