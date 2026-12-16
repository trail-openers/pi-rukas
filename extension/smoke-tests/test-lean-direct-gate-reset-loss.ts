#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-direct-gate-reset-loss — #3058: a re-entered direct step must not reset away
 * the uncommitted work of the visit that died, and an empty fold must not hand back without a cause.
 *
 * A lean direct run dispatched a developer (about 163 minutes) and died with its edits uncommitted;
 * the run re-entered the direct step, whose provisioning puts the worktree back at the run's base
 * (`ensureSpecifyWorktreeWithProvision` → `resetWorktreeToBase`: `checkout -f -B` + `reset --hard`
 * + `clean -fdx`), and the second visit's fold saw a tree at the base: nothing kept, nothing
 * reverted, and the kept-nothing cause (#3025) recorded only when the fold reverted files — so an
 * empty fold recorded NO cause at all, and the handback's reason chain meant a cause would REPLACE
 * the step reason rather than append to it.
 *
 * Row 1 drives the REAL handler twice over one real git tree (the `test-lean-direct-branch.ts` rig):
 * visit one's seat edits the tracked file the base commit carries and the visit ends with no outcome
 * persisted — the engine's kill shape, a fold never run — then visit two provisions the same tree and
 * dispatches again. The edit must reach visit two's delivered head. The gate's own killed-leg cleanup
 * (`resetGateTree`, `lean-direct-tree.ts`) resets to the head the FOLD already committed, so it can
 * never reach uncommitted bytes; the loss lived at re-entry, and row 1 is the reproduction.
 * Rows 2–3 pin the empty fold's cause and the handback's precedence — step reason FIRST, cause
 * appended, neither replacing the other. A cause names only what the fold itself observed: which
 * files it kept, which it reverted. Who moved the tree is not knowable from its bytes, so no cause
 * ever names a mover.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { directDeps, directOutcome } from "../src/lean-direct-handler.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import { handbackBody, neededFromLog } from "../src/lean/handback.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import type { Step } from "../src/lean/state.ts";
import {
  ensureSpecifyWorktreeWithProvision,
  specifyWorktreePath,
} from "../src/lean/specify-tree.ts";
import {
  put,
  FRESH_IMPLEMENTED,
  FRESH_SPEC_BODY,
  FRESH_SRC_REL,
} from "./lib/lean-direct-fresh.ts";
import { gate } from "./lib/lean-direct-gate-harness.ts";
import { gitExec, spawnGit } from "./lib/lean-direct-git.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { fakeGhDir, originRepo, withStubForge } from "./lib/lean-seed-fixtures.ts";

const { assert, failures } = makeAssert();

// ── (1) AC1: the work of the visit that died survives re-entry provisioning and reaches the head.
// The tracked pre-existing file the base commit carries, and the edit visit one's seat leaves
// UNCOMMITTED — the field shape: a developer cut mid-visit with its bytes never folded.
const REISSUE = 2779;
const BASE_SOURCE = "export const retry = () => {\n  throw new Error('x');\n};\n";
const EDITED = "export const retry = () => 2; // the dispatch's own work\n";
const REPO_WORK_JSON = {
  version: 1,
  verify: {
    fast: "true",
    test: "sh {file}",
    roster: "sh roster.sh {report}",
    testDir: "tests",
    testGlob: "*.test.sh",
  },
};
{
  const repository = originRepo({
    workJson: REPO_WORK_JSON,
    files: { [FRESH_SRC_REL]: BASE_SOURCE },
  });
  const repoRoot = repository.repoRoot;
  const base = spawnGit(repoRoot, "rev-parse", "main");
  const wt = specifyWorktreePath(repoRoot, REISSUE);
  const ghDir = fakeGhDir(FRESH_SPEC_BODY);

  const ctx = (): HandlerCtx => ({
    repoRoot,
    issue: REISSUE,
    exec: ((cmd: string, o?: Record<string, unknown>) =>
      gitExec(cmd, { ...(o ?? {}) })) as HandlerCtx["exec"],
    run: {
      issue: REISSUE,
      version: "test",
      state: "direct",
      baseSha: base,
      branch: "",
      models: {},
      counters: {
        buildAttempts: 1,
        challengeDone: false,
        reviewDone: false,
        ciFixUsed: false,
        repairsSpent: 0,
      },
      steps: [],
    } as unknown as HandlerCtx["run"],
    steps: [],
    stepKey: `${String(REISSUE)}:direct:0`,
    now: () => 1700000001000,
  });

  /** The step's deps with a seat that writes what the visit says and answers like a real seat. */
  const depsWith = (edit: () => void): DirectStepDeps => {
    const d = directDeps(true, repoRoot, ctx());
    return {
      ...d,
      exec: (cmd, o) => gitExec(cmd, { ...(o ?? {}) }) as never,
      ensureTree: (o) =>
        ensureSpecifyWorktreeWithProvision(
          (cmd, po) => gitExec(cmd, { ...(po ?? {}) }) as never,
          o,
        ) as never,
      dispatch: (async (spec) => {
        edit();
        return {
          role: spec.role,
          ok: true,
          text: "done",
          toolUses: [],
          ms: 1,
          exitCode: 0,
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
        };
      }) as DirectStepDeps["dispatch"],
      arm: () => ({ opts: {}, fired: () => undefined }) as never,
    };
  };

  // Visit 1: the seat edits the tracked file; the visit then dies the way the kill path kills it —
  // no outcome persisted, no fold. The rig cannot cut inside the step, so the kill's residue is
  // stated in git's own bytes: the fold's commit is undone as a cut leaves it (branch back at base,
  // the edit UNCOMMITTED on the tree), which is the state the engine's kill path persists no outcome
  // for. `resetWorktreeToBase` in visit two's provisioning takes all three of those facts away.
  await withStubForge(ghDir, () =>
    directOutcome(ctx(), depsWith(() => put(wt, FRESH_SRC_REL, EDITED))),
  );
  spawnGit(wt, "reset", "--hard", base);
  spawnGit(wt, "clean", "-qfdx");
  spawnGit(repoRoot, "update-ref", `refs/heads/lean/issue-${String(REISSUE)}`, base);
  put(wt, FRESH_SRC_REL, EDITED);
  const dirtyBefore = spawnGit(wt, "status", "--porcelain");
  const branchBefore = spawnGit(wt, "rev-parse", `lean/issue-${String(REISSUE)}`);
  // Visit 2: the re-entered step, driven through the same handler seam the engine does.
  const second = await withStubForge(ghDir, () => directOutcome(ctx(), depsWith(() => {})));

  assert(
    dirtyBefore === `M ${FRESH_SRC_REL}` && branchBefore === base,
    `(1) the drive reached the field shape: visit two starts from an UNCOMMITTED edit of the tracked file, the branch back at the base — the residue of a visit cut before its fold (${JSON.stringify(dirtyBefore)}, branch ${JSON.stringify(branchBefore.slice(0, 10))})`,
  );
  let bytes = "";
  try {
    bytes = readFileSync(path.join(wt, FRESH_SRC_REL), "utf8");
  } catch {
    bytes = "";
  }
  assert(
    second.kind === "delivered" &&
      String(second.directHead ?? "").length === 40 &&
      spawnGit(wt, "show", `HEAD:${FRESH_SRC_REL}`) === EDITED.trimEnd() &&
      bytes === EDITED &&
      spawnGit(repoRoot, "rev-parse", `lean/issue-${String(REISSUE)}`) === second.directHead,
    `(1) the dead visit's uncommitted edit survived re-entry's reset-to-base and reached the head (kind ${String(second.kind)}, tree holds ${JSON.stringify(bytes.slice(0, 60))}, head ${JSON.stringify(second.kind === "delivered" ? String(second.directHead).slice(0, 8) : "")})`,
  );
  assert(
    existsSync(wt),
    "(1) and the re-entered tree is there for the seat to work in",
  );
  spawnGit(repoRoot, "worktree", "remove", "--force", wt);
  spawnGit(repoRoot, "worktree", "prune");
  repository.dispose();
}

// ── (2) AC2: the readers compose the step reason FIRST and the cause appended — rows for reason
// only, cause only, and both. Neither replaces the other.
{
  const fell = (reason?: string, cause?: Record<string, unknown>) =>
    [
      { key: "7:ready:0", state: "ready", startedAt: 1, outcome: { kind: "ok" } },
      {
        key: "7:direct:0",
        state: "direct",
        startedAt: 2,
        outcome: {
          kind: "fell-through",
          ...(reason === undefined ? {} : { reason }),
          ...(cause === undefined ? {} : { directFellCause: cause }),
        },
      },
    ] as unknown as Step[];
  const EMPTY_CAUSE = { arm: "kept-nothing", nonTestFilesChanged: 0 };
  const reasonOnly = neededFromLog(fell("the direct attempt kept no source change"));
  assert(
    reasonOnly === "the direct attempt kept no source change",
    `(2 reason only) with no cause the reason stands alone (${JSON.stringify(reasonOnly)})`,
  );
  const causeOnly = neededFromLog(fell(undefined, EMPTY_CAUSE));
  assert(
    causeOnly === "the fold kept no files and reverted none",
    `(2 cause only) with no reason the cause stands alone (${JSON.stringify(causeOnly)})`,
  );
  const both = neededFromLog(fell("the direct attempt kept no source change", EMPTY_CAUSE));
  assert(
    both === "the direct attempt kept no source change; the fold kept no files and reverted none",
    `(2 both) the reason leads and the cause is appended, never replacing it (${JSON.stringify(both)})`,
  );
  const posted = handbackBody(7, { needed: both, branch: "lean/issue-7" });
  assert(
    posted.includes(
      "the direct attempt kept no source change; the fold kept no files and reverted none",
    ) && !posted.includes("the run ended without recording why"),
    `(2 both) the POSTED comment carries reason-then-cause, and never the fallback (${posted.slice(0, 260).replace(/\n/g, " | ")})`,
  );
}

// ── (3) AC2 end to end: the empty fold driven through the real step records the cause, and the
// POSTED comment says the reason first and appends the cause. A child that answered with nothing at
// all — no text, no tool use, no bytes — is the step's own empty attempt: the fold keeps nothing and
// reverts nothing, and before this issue the record was silent and the comment had only one of the
// two facts to print. The cause states the observed facts and names no mover: a reset leaves no
// trace in the bytes the fold reads.
{
  const r = await gate(
    {
      "roster@head": { code: 0, failing: [] },
      "full@head": { code: 0, failing: null },
    } as never,
    { turn: { emptyAnswer: true } },
  );
  const cause = (r.outcome.directFellCause ?? {}) as Record<string, unknown>;
  assert(
    r.outcome.kind === "fell-through" &&
      cause.arm === "kept-nothing" &&
      cause.nonTestFilesChanged === 0 &&
      cause.revertedTestPaths === undefined &&
      cause.resetBy === undefined,
    `(3) the empty fold recorded a cause on the record (${JSON.stringify(r.outcome).slice(0, 240)})`,
  );
  const needed = neededFromLog([
    { key: "7:ready:0", state: "ready", startedAt: 1, outcome: { kind: "ok" } },
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 2,
      outcome: {
        kind: "fell-through",
        reason: String(r.outcome.reason ?? ""),
        directFellCause: cause,
      },
    },
  ] as unknown as Step[]);
  const posted = handbackBody(7, { needed, branch: "lean/issue-7" });
  assert(
    posted.includes("the direct attempt kept no source change") &&
      posted.includes("the fold kept no files and reverted none") &&
      posted.indexOf("the direct attempt kept no source change") <
        posted.indexOf("the fold kept no files and reverted none") &&
      !posted.includes("the run ended without recording why"),
    `(3) the POSTED comment says the reason first and appends the cause (${posted.slice(0, 320).replace(/\n/g, " | ")})`,
  );
}

// ── (4) The cause never names a mover it did not observe. A seat that reported work and an empty
// fold is the field report's record shape, and the honest sentence is the observed one: the fold kept
// no files and reverted none. The step OBSERVED no reset — the fold's bytes cannot say who moved the
// tree — so no dispatch shape, however loudly it reported, earns a sentence naming one.
{
  const r = await gate(
    {
      "roster@head": { code: 0, failing: [] },
      "full@head": { code: 0, failing: null },
    } as never,
    { turn: { stopReason: "length", reportedWorkWithStop: true } },
  );
  const cause = (r.outcome.directFellCause ?? {}) as Record<string, unknown>;
  assert(
    r.outcome.kind === "fell-through" &&
      cause.arm === "kept-nothing" &&
      cause.resetBy === undefined,
    `(4) a reported dispatch and an empty fold record the observed cause with no mover named (${JSON.stringify(r.outcome).slice(0, 260)})`,
  );
  const needed = neededFromLog([
    { key: "7:ready:0", state: "ready", startedAt: 1, outcome: { kind: "ok" } },
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 2,
      outcome: {
        kind: "fell-through",
        reason: String(r.outcome.reason ?? ""),
        directFellCause: cause,
      },
    },
  ] as unknown as Step[]);
  assert(
    needed === "the direct attempt kept no source change; the fold kept no files and reverted none",
    `(4) the comment says the reason first and appends what the fold observed, never a mover (${JSON.stringify(needed)})`,
  );
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-gate-reset-loss");
