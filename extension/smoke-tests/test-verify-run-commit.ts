#!/usr/bin/env bun
/**
 * The verify-gate event pair names the commit it ran on.
 *
 * A finished gate run carries its command and verdict; without the commit the
 * verdict is about, a reader cannot tell which code a green describes once
 * the branch moves. The consolidated command judges the tree the probe BUILDS
 * at repoRoot (cycle-base checkout + `cherry-pick --no-commit` of the
 * workstreams' commits) — never the root's own checkout — so the pair may
 * name only what the probe PROVED: the tree the skip comparison established
 * (`#1240`), plus that tree's worktree HEAD when that HEAD still is exactly
 * the tree. An identity read from the root's checkout at gate start is a
 * claim about content the gate never ran against, which is why the fields
 * bind at the finish and stay ABSENT where nothing was proven.
 *
 *   1. the real develop gate (N=1, workstream commits, probe skips its run on
 *      the proven tree): the pair names the VERIFIED worktree's commit and
 *      tree — not the repoRoot checkout HEAD the gate ran against nothing
 *      of;
 *   2. commits made after the gate finished (in the verified worktree and at
 *      the root) do not change the earlier event's identity;
 *   3. where the probe could not prove anything (N>1: the command ran
 *      against the uncommitted cherry-pick index), the fields are ABSENT
 *      from the pair — never guessed, never the root's checkout HEAD;
 *   4. the proven identity degrades honestly: a worktree whose HEAD moved
 *      after the pass still names the tree but claims no commit;
 *   5. `beginVerifyRun` alone names nothing: at gate start the tree to be
 *      judged does not exist yet;
 *   6. the factory mirrors `commit`/`tree` onto both halves of its pair.
 *
 * Offline: temp dirs and real git only, no model, no network, no spawn.
 * Same harness as the #1240 skip tests — the identity is git's, so a stub
 * could not establish it.
 */

import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { beginVerifyRun, provenVerifyIdentity } from "../src/work-driver-verify-events.ts";
import { makeVerifyRunEvents } from "../src/workflow-state-events-verify.ts";
import { verifyStepOutcome } from "../src/work-driver-verify.ts";
import {
  type Counts,
  ctxFor,
  installVerifyCmd,
  makeExec,
  ranAt,
  stateFor,
} from "./lib/consolidated-verify-exec.ts";
import { fixture } from "./lib/consolidated-verify-fixture.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";

const execFileP = promisify(execFile);
const git = (cwd: string, args: string[]) => execFileP("git", args, { cwd, env: gitTestEnv() });

// Empty glob list disables the frontend-only classification (#1012) so the
// gate always reaches the verify chain in this fixture.
process.env.PI_ENSEMBLE_FRONTEND_ONLY_GLOBS = "";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const root = mkdtempSync(path.join(tmpdir(), "pi-verify-commit-"));

const headOf = async (cwd: string) => (await git(cwd, ["rev-parse", "HEAD"])).stdout.trim();
const headTreeOf = async (cwd: string) =>
  (await git(cwd, ["rev-parse", "HEAD^{tree}"])).stdout.trim();

try {
  // ------------------------------------------------------------------ 1 + 2
  // The real develop gate, N=1 with a workstream commit: the per-worktree
  // verify passes, the consolidated probe proves its cherry-picked index
  // equals that tree and skips its command. The root checkout sits on the
  // base the gate ran NOTHING against — the identity must come from the
  // proven tree, not from the root.
  {
    const f = await fixture(root, "gate", ["default"]);
    installVerifyCmd(f.repo, "never-written.txt");
    const wt = f.worktrees.default as string;
    writeFileSync(path.join(wt, "a.txt"), "a\n");
    await git(wt, ["add", "."]);
    await git(wt, ["commit", "-q", "-m", "task: add a"]);
    const wtHead = await headOf(wt);
    const wtTree = await headTreeOf(wt);
    const mainHead = await headOf(f.repo);
    const mainTree = await headTreeOf(f.repo);
    assert(wtHead !== mainHead && wtTree !== mainTree, "the fixture's tree differs from the root checkout");

    const counts: Counts = { runs: [], repoRoot: f.repo };
    const gate = await verifyStepOutcome(ctxFor(f.repo, 3027, makeExec(counts)), stateFor(f, 3027), "develop");
    assert(gate.ok, `the gate passes (failures: ${gate.failures.join(" | ")})`);
    assert(
      !ranAt(counts.runs, f.repo),
      `the probe proved its tree and skipped its command (${JSON.stringify(counts.runs)})`,
    );
    const skipped = gate.consolidatedVerifySkipped;
    assert(skipped !== undefined, "the gate captured the identity the probe proved");

    const [started, completed] = gate.verifyEvents ?? [];
    assert(
      started?.kind === "verify-started" && completed?.kind === "verify-completed",
      `the bracket's pair is recorded (${JSON.stringify(gate.verifyEvents?.map((e) => e.kind))})`,
    );
    assert(
      completed?.tree === skipped?.treeHash && completed.tree === wtTree,
      `the finished run's event names the tree the gate judged (got ${JSON.stringify(completed?.tree)}, expected ${wtTree})`,
    );
    assert(
      completed?.commit === wtHead,
      `the finished run's event names the commit of that tree (got ${JSON.stringify(completed?.commit)}, expected ${wtHead})`,
    );
    assert(
      completed?.commit !== mainHead && completed?.tree !== mainTree,
      `the pair names the verified tree, not the root checkout the probe replaced (${JSON.stringify([completed?.commit, completed?.tree])})`,
    );
    assert(
      started?.commit === completed?.commit && started?.tree === completed?.tree,
      "the pair's halves agree on the identity",
    );

    // Commits made after the gate: in the verified worktree (moving the
    // proof's HEAD) and at the root. The finished run already named its
    // identity; nothing after it can move it.
    writeFileSync(path.join(wt, "b.txt"), "b\n");
    await git(wt, ["add", "."]);
    await git(wt, ["commit", "-q", "-m", "task: a commit made after the gate"]);
    writeFileSync(path.join(f.repo, "during.txt"), "moved on\n");
    await git(f.repo, ["add", "during.txt"]);
    await git(f.repo, ["commit", "-q", "-m", "task: a commit at the root"]);
    assert(
      completed?.commit === wtHead && completed?.tree === wtTree,
      `a commit made after the gate does not change the finished run's event (${JSON.stringify([completed?.commit, completed?.tree])})`,
    );
  }

  // ------------------------------------------------------------------------ 3
  // N>1: the combination genuinely is a new tree, the command runs against
  // the probe's UNCOMMITTED cherry-pick index, and nothing proves an
  // identity. The pair names nothing — the old read would have named the
  // root's base checkout.
  {
    const f = await fixture(root, "combined", ["a", "b"]);
    installVerifyCmd(f.repo, "never-written.txt");
    for (const [id, file] of [
      ["a", "a.txt"],
      ["b", "b.txt"],
    ] as const) {
      const wt = f.worktrees[id] as string;
      writeFileSync(path.join(wt, file), `${file}\n`);
      await git(wt, ["add", "."]);
      await git(wt, ["commit", "-q", "-m", `task: ${file}`]);
    }

    const counts: Counts = { runs: [], repoRoot: f.repo };
    const gate = await verifyStepOutcome(ctxFor(f.repo, 3028, makeExec(counts)), stateFor(f, 3028), "develop");
    assert(gate.ok, `the combined gate passes (failures: ${gate.failures.join(" | ")})`);
    assert(ranAt(counts.runs, f.repo), "the consolidated command ran against the probe's tree");
    assert(gate.consolidatedVerifySkipped === undefined, "nothing was proven");
    const [, completed] = gate.verifyEvents ?? [];
    assert(
      completed !== undefined && !("commit" in completed) && !("tree" in completed),
      `with nothing proven the fields are absent, never the root checkout (${JSON.stringify(completed)})`,
    );
  }

  // ------------------------------------------------------------------------ 4
  // The proven identity degrades honestly: the worktree moved after the
  // pass, so its HEAD is no longer the tree that was judged — the tree keeps
  // its name, the commit does not.
  {
    const f = await fixture(root, "moved", ["default"]);
    installVerifyCmd(f.repo, "never-written.txt");
    const wt = f.worktrees.default as string;
    writeFileSync(path.join(wt, "a.txt"), "a\n");
    await git(wt, ["add", "."]);
    await git(wt, ["commit", "-q", "-m", "task: add a"]);
    const wtTree = await headTreeOf(wt);
    const ctx = ctxFor(f.repo, 3029, makeExec({ runs: [], repoRoot: f.repo }));
    writeFileSync(path.join(wt, "late.txt"), "late\n");
    await git(wt, ["add", "."]);
    await git(wt, ["commit", "-q", "-m", "task: the worktree moved"]);
    const moved = await provenVerifyIdentity(ctx, { treeHash: wtTree, worktree: wt });
    assert(
      moved?.tree === wtTree && !("commit" in moved),
      `a worktree whose HEAD is no longer the proven tree names the tree but claims no commit (${JSON.stringify(moved)})`,
    );
  }

  // ------------------------------------------------------------------------ 5
  // The start alone names nothing: at the instant the gate starts, the tree
  // the consolidated command will judge does not exist — only the probe can
  // establish its identity, at the finish.
  {
    const f = await fixture(root, "unproven", ["default"]);
    installVerifyCmd(f.repo, "never-written.txt");
    const ctx = ctxFor(f.repo, 3030, makeExec({ runs: [], repoRoot: f.repo }));
    const started = await beginVerifyRun(ctx, stateFor(f, 3030), "develop");
    assert(
      started !== undefined && !("commit" in started) && !("tree" in started),
      `the persisted start claims no identity the gate has not proven (${JSON.stringify(started)})`,
    );

    // And where git cannot read HEAD at all (a tree with no commits), the
    // absence is the same shape — silence, never a guess.
    const bare = path.join(root, "bare");
    mkdirSync(path.join(bare, ".pi"), { recursive: true });
    await git(bare, ["init", "-q", "--initial-branch=main"]);
    writeFileSync(path.join(bare, ".pi", "verify-cmd"), "sh -c 'true'\n");
    const bareCtx = ctxFor(bare, 3031, makeExec({ runs: [], repoRoot: bare }, {}));
    const bareStarted = await beginVerifyRun(
      bareCtx,
      stateFor({ baseSha: "", worktrees: {} }, 3031),
      "develop",
    );
    assert(
      bareStarted !== undefined && !("commit" in bareStarted) && !("tree" in bareStarted),
      `with no commit to read, the fields are absent rather than guessed (${JSON.stringify(bareStarted)})`,
    );
  }

  // ------------------------------------------------------------------------ 6
  // The factory mirrors both fields onto both halves of its pair — the
  // reader's join key cannot let the halves disagree.
  {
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
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);
