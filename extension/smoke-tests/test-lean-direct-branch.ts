#!/usr/bin/env bun
/**
 * test-lean-direct-branch — the `direct` step reads its branch the way every sibling step does.
 *
 * The defect (#2676, second blocker): `directOutcome` asserted `assertSafeRef` on the RAW `run.branch`.
 * `newRun` seeds `branch: ""` (`lean/engine.ts`) and `runWorkLean` never passes a branch, so on the
 * bench's only state — a fresh run — the assertion threw `base ref "" is not a valid ref name` and the
 * step handed back before a developer was dispatched. `build`, `specify`, `challenge`, `verify`,
 * `publish` and the direct gate itself all derive `specifyBranch(run.branch, issue)` first; the step was
 * the only reader of the raw field.
 *
 * The end-to-end row (`test-lean-direct-verb-fresh.ts`) proves the run reaches `direct` and delivers
 * through the shipped verb. These rows pin the halves the verb cannot separate: a step whose record
 * carries a branch keeps it (so the fix is a derivation, not a hard-coded name); the step hands the
 * FOLD the derived branch too, so the fold's commit lands ON the branch rather than on a detached HEAD
 * (`resetWorktreeToBase` reads an empty branch as "own no branch"); and the tree primitive refuses an
 * empty base or branch before it touches git (so the primitive guards itself rather than leaving one
 * caller to remember the guard).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { directDeps, directOutcome } from "../src/lean-direct-handler.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { handbackBody } from "../src/lean/handback.ts";
import type { PiSpec } from "../src/lean/spec.ts";
import {
  ensureSpecifyWorktreeWithProvision,
  specifyBranch,
  specifyWorktreePath,
} from "../src/lean/specify-tree.ts";
import { put, FRESH_IMPLEMENTED, FRESH_SPEC_BODY, FRESH_SRC_REL } from "./lib/lean-direct-fresh.ts";
import { gitExec, onGitEnv, spawnGit } from "./lib/lean-direct-git.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { fakeGhDir, originRepo, withStubForge } from "./lib/lean-seed-fixtures.ts";

import {
  assertMutantsBehave,
  foldMutated,
  primitiveUnmutated,
  primitiveWithMutants,
  reportLines,
} from "./lib/lean-direct-branch-mutants.ts";

const { assert, failures } = makeAssert();

const ISSUE = 2778;
/** The source the fake seat writes — the same bytes the fresh-run fixture's child writes. */
const IMPLEMENTED = FRESH_IMPLEMENTED;
/** The contract the attempt is made against, as the step's own fold call is handed it. The same one
 *  criterion the forge stub's body carries, so brief and contract cannot disagree. */
const SPEC: PiSpec = {
  problem: "The retry helper gives up on the first transient failure.",
  size: "S",
  criteria: [{ id: "AC1", text: "retries a transient failure twice", verify: "test" }],
};
/** The scratch project's config: the test location the fold's source-only rule reads. */
const REPO_WORK_JSON = {
  version: 1,
  verify: { fast: "true", test: "sh {file}", testDir: "tests", testGlob: "*.test.sh" },
};
const scratch = mkdtempSync(join(tmpdir(), "lean-direct-branch-"));
/** The forge stub: the issue body every step reads carries the one `test` criterion.
 *  `withStubForge` also turns the forge off, so the read reaches this script, not an adapter. */
const ghDir = fakeGhDir(FRESH_SPEC_BODY);

/** A repo with a mainline commit and no worktree at all — the fresh state the step must answer for. */
const repository = originRepo({
  workJson: REPO_WORK_JSON,
  files: { [FRESH_SRC_REL]: "export const retry = () => {\n  throw new Error('x');\n};\n" },
});
const repoRoot = repository.repoRoot;
const base = spawnGit(repoRoot, "rev-parse", "main");
const wt = specifyWorktreePath(repoRoot, ISSUE);

/** What each dispatched seat was handed. */
const seats: { cwd: string; role: string }[] = [];

/** The step's deps, with every outside call the row can see: the seat, the tree, the fold's git. */
function deps(): DirectStepDeps {
  const d = directDeps(true, repoRoot, ISSUE, ctx(""));
  return {
    ...d,
    exec: (cmd, o) => gitExec(cmd, { ...(o ?? {}) }) as never,
    ensureTree: (o) =>
      ensureSpecifyWorktreeWithProvision(
        (cmd, po) => gitExec(cmd, { ...(po ?? {}) }) as never,
        o,
      ) as never,
    dispatch: (async (spec) => {
      seats.push({ cwd: spec.cwd ?? "", role: spec.role });
      if (existsSync(spec.cwd ?? "")) put(spec.cwd as string, FRESH_SRC_REL, IMPLEMENTED);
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
}

/** The engine's handler context for a run whose record carries `branch`. */
function ctx(branch: string): HandlerCtx {
  return {
    repoRoot,
    issue: ISSUE,
    exec: ((cmd: string, o?: Record<string, unknown>) =>
      gitExec(cmd, { ...(o ?? {}) })) as HandlerCtx["exec"],
    run: {
      issue: ISSUE,
      version: "test",
      state: "direct",
      baseSha: base,
      branch,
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
    stepKey: `${String(ISSUE)}:direct:1`,
    now: () => 1700000001000,
  };
}

/** Take the tree and the derived branch down, so the next case really starts from no tree. */
function resetTree(): void {
  // Each removal is best-effort: what a case asserts is that nothing is THERE when it starts, and an
  // absent tree or an absent branch is that same answer, not a fault to throw over.
  gitOut(repoRoot, ["worktree", "remove", "--force", wt]);
  gitOut(repoRoot, ["worktree", "prune"]);
  rmSync(join(repoRoot, ".worktrees"), { recursive: true, force: true });
  gitOut(repoRoot, ["branch", "-D", specifyBranch("", ISSUE)]);
  seats.length = 0;
}

/** `git <args>` in `dir`, or "" when git exits non-zero (a detached HEAD makes `symbolic-ref` do that). */
function gitOut(cwd: string, args: string[]): string {
  try {
    return spawnGit(cwd, ...args);
  } catch {
    return "";
  }
}

/** git's exit status in `dir`, for the calls whose ANSWER is the status (`check-ignore -q`). */
function spawnStatus(cwd: string, ...args: string[]): number {
  return spawnSync("git", args, { cwd, encoding: "utf8", env: onGitEnv() }).status ?? -1;
}

// ── (1) A fresh run's record carries no branch; the step derives it and the seat works on it.
{
  resetTree();
  const outcome = await withStubForge(ghDir, () => directOutcome(ctx(""), deps()));
  assert(outcome.kind === "delivered", `(1) a run.branch of "" DELIVERS (${outcome.kind})`);
  assert(seats.length === 1, `(1) one seat was dispatched (recorded ${String(seats.length)})`);
  assert(
    seats[0]?.cwd === wt,
    `(1) the seat worked in the lean worktree (${String(seats[0]?.cwd)})`,
  );
  assert(existsSync(wt), "(1) the run created .worktrees/lean-<issue> for a branch-less record");
  assert(
    gitOut(wt, ["symbolic-ref", "--short", "-q", "HEAD"]) === `lean/issue-${String(ISSUE)}`,
    `(1) the tree is on the DERIVED branch (${JSON.stringify(gitOut(wt, ["symbolic-ref", "--short", "-q", "HEAD"]))})`,
  );
  const head = gitOut(wt, ["rev-parse", "HEAD"]);
  assert(
    outcome.kind === "delivered" && outcome.directHead === head,
    `(1) the delivered head is the commit that branch holds (${JSON.stringify(
      outcome.kind === "delivered" ? outcome.directHead : "",
    )})`,
  );
  assert(
    gitOut(repoRoot, ["show", `${head}:${FRESH_SRC_REL}`]) === IMPLEMENTED.trimEnd(),
    `(1) and the branch holds the seat's source (${JSON.stringify(
      gitOut(repoRoot, ["show", `${head}:${FRESH_SRC_REL}`]),
    )})`,
  );
}

// ── (2) A record that DOES carry a branch keeps it: the fix derives, it does not overwrite.
{
  resetTree();
  const mine = `lean/kept-${String(ISSUE)}`;
  spawnGit(repoRoot, "branch", mine, base);
  const outcome = await withStubForge(ghDir, () => directOutcome(ctx(mine), deps()));
  assert(outcome.kind === "delivered", `(2) a run with a branch still DELIVERS (${outcome.kind})`);
  assert(
    gitOut(wt, ["symbolic-ref", "--short", "-q", "HEAD"]) === mine,
    `(2) the tree is on the record's OWN branch, not a derived one (${JSON.stringify(
      gitOut(wt, ["symbolic-ref", "--short", "-q", "HEAD"]),
    )})`,
  );
}

/** A recorder that answers nothing and says which argv it was handed — the no-git-yet witness. */
function argvProbe(seen: string[][]) {
  return (async (_cmd: string, o: Record<string, unknown> = {}) => {
    seen.push((o.argv as string[]) ?? [_cmd]);
    return { stdout: "", stderr: "" };
  }) as unknown as Parameters<typeof ensureSpecifyWorktreeWithProvision>[0];
}

// ── (3) The primitive refuses an empty branch BEFORE it touches git.
{
  resetTree();
  const seen: string[][] = [];
  let threw = "";
  await ensureSpecifyWorktreeWithProvision(argvProbe(seen), {
    repoRoot,
    issue: ISSUE,
    fromRef: base,
    branch: "   ",
  }).catch((err: unknown) => {
    threw = (err as Error).message;
  });
  assert(
    threw.includes("no branch"),
    `(3) an empty branch is refused by name (${JSON.stringify(threw)})`,
  );
  assert(seen.length === 0, `(3) and no git ran before the refusal (${JSON.stringify(seen)})`);
  assert(!existsSync(wt), "(3) and no tree was created");
}

// ── (4) The primitive refuses an empty base BEFORE it touches git, and says what is missing.
{
  resetTree();
  // The witness has to be able to tell "nothing was excluded" from "the file was always this way",
  // so this case starts from a clone whose exclude carries neither entry.
  spawnGit(repoRoot, "config", "core.excludesFile", "/dev/null");
  rmSync(join(repoRoot, ".git", "info", "exclude"), { force: true });
  const seen: string[][] = [];
  let threw = "";
  await ensureSpecifyWorktreeWithProvision(argvProbe(seen), {
    repoRoot,
    issue: ISSUE,
    fromRef: "",
    branch: specifyBranch("", ISSUE),
  }).catch((err: unknown) => {
    threw = (err as Error).message;
  });
  assert(
    threw.includes("no base sha"),
    `(4) an empty base is refused by name (${JSON.stringify(threw)})`,
  );
  assert(
    !threw.includes('base ref ""'),
    `(4) the refusal is not the old misleading "base ref" wording (${JSON.stringify(threw)})`,
  );
  assert(seen.length === 0, `(4) and no git ran before the refusal (${JSON.stringify(seen)})`);
  assert(!existsSync(wt), "(4) and no tree was created");
  // The exclude the primitive writes sits AFTER both refusals, so a run refused here left nothing
  // behind. `check-ignore` is git's own answer to "is this path excluded", so the claim is about the
  // rule rather than about bytes an earlier case in this file happened to write.
  const ignored = spawnStatus(repoRoot, "check-ignore", "-q", ".worktrees/probe");
  assert(ignored !== 0, "(4) a refused primitive wrote no .worktrees/ exclude entry either");
}

// ── (5) The handback comment names the DERIVED branch, not the empty one the record carried.
// The crash this issue is about was `assertSafeRef(ctx.run.branch)` in the DIRECT handler; the same empty
// field reaches `handbackOutcome` a step later (`branch: ctx.run.branch`), and a row that pinned only the
// handler would let the comment keep printing an empty branch for a run that really has one. Both are
// normalised in `directOutcome` now, so the derived value is what every consumer sees.
{
  const body = handbackBody(ISSUE, {
    needed: "retry() gives up too early",
    frozen: ["src/retry.test.ts"],
    branch: specifyBranch("", ISSUE),
    prUrl: `https://forge.invalid/o/r/pull/${String(ISSUE)}`,
  });
  const branchLines = (s: string): string =>
    JSON.stringify(
      s
        .split("\n")
        .filter((l) => l.startsWith("Branch:"))
        .join(" | "),
    );
  assert(
    body.includes(`Branch: \`lean/issue-${String(ISSUE)}\``),
    `(5) the handback names the derived branch (${branchLines(body)})`,
  );
  // And the field it used to carry — the empty one — never reaches the reader as a bare pair of backticks.
  const untouched = handbackBody(ISSUE, {
    needed: "retry() gives up too early",
    frozen: [],
    branch: "",
  });
  assert(
    !untouched.includes("Branch: ``"),
    `(5) an empty branch is not printed bare (${branchLines(untouched)})`,
  );
}

// ── (6) The step hands the FOLD the derived branch, so the fold's commit lands ON the branch.
// Four sites already ask `specifyBranch(ctx.run.branch, issue)`; the fold call was the fifth. The step
// swallows a fold throw into a fall-through, so a raw read does not crash: the run reads as an
// uneventful fall-through whose head sits on a detached HEAD. So the row asks git what the tree names
// afterwards rather than trusting the step's account of itself. Built from the real fold over a real
// scratch repo: the tree by the same primitive production uses, the seat the same write the step's own
// fake child makes, and the fold reached through `runDirectAttempt` — the shipped call site.
{
  resetTree();
  const outcome = await withStubForge(ghDir, () => directOutcome(ctx(""), deps()));
  assert(outcome.kind === "delivered", `(6) the direct attempt delivered a head (${outcome.kind})`);
  assert(
    gitOut(wt, ["symbolic-ref", "--short", "-q", "HEAD"]) === `lean/issue-${String(ISSUE)}`,
    `(6) after the fold the tree is ON the derived branch, not detached (${JSON.stringify(
      gitOut(wt, ["symbolic-ref", "--short", "-q", "HEAD"]),
    )})`,
  );
  assert(
    existsSync(join(wt, FRESH_SRC_REL)) &&
      readFileSync(join(wt, FRESH_SRC_REL), "utf8") === IMPLEMENTED,
    "(6) the tree still holds the seat's source after the fold",
  );
  assert(
    gitOut(wt, ["show", `HEAD:${FRESH_SRC_REL}`]) === IMPLEMENTED.trimEnd(),
    `(6) the branch's own commit holds the seat's source (${JSON.stringify(
      gitOut(wt, ["show", `HEAD:${FRESH_SRC_REL}`]),
    )})`,
  );
  const head = gitOut(wt, ["rev-parse", "HEAD"]);
  assert(
    head !== "" && gitOut(repoRoot, ["rev-parse", specifyBranch("", ISSUE)]) === head,
    "(6) and the branch, not a detached HEAD, is what holds the delivered commit",
  );
}

// ── (7) Re-entry: a tree a previous visit left ON the derived branch is folded, not detached.
{
  const headBefore = gitOut(wt, ["rev-parse", "HEAD"]);
  // New bytes for the second seat, so the fold has something to commit: the fold is a no-op when the
  // tree already holds exactly what the seat writes, and a no-op would pass this row for the wrong reason.
  const SECOND = "export const retry = () => 2;\n";
  const second = deps();
  second.dispatch = (async (spec) => {
    seats.push({ cwd: spec.cwd ?? "", role: spec.role });
    if (existsSync(spec.cwd ?? "")) put(spec.cwd as string, FRESH_SRC_REL, SECOND);
    return {
      role: spec.role,
      ok: true,
      text: "done",
      toolUses: [],
      ms: 1,
      exitCode: 0,
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
    };
  }) as DirectStepDeps["dispatch"];
  seats.length = 0;
  const again = await withStubForge(ghDir, () => directOutcome(ctx(""), second));
  assert(again.kind === "delivered", `(7) a second visit still delivers (${again.kind})`);
  assert(
    gitOut(wt, ["symbolic-ref", "--short", "-q", "HEAD"]) === `lean/issue-${String(ISSUE)}`,
    `(7) the re-entered tree is still ON the derived branch (${JSON.stringify(
      gitOut(wt, ["symbolic-ref", "--short", "-q", "HEAD"]),
    )})`,
  );
  const head = gitOut(wt, ["rev-parse", "HEAD"]);
  assert(
    head !== "" && head !== headBefore,
    `(7) and the branch moved forward from where the visit started (${JSON.stringify(head)})`,
  );
  assert(
    gitOut(wt, ["show", `HEAD:${FRESH_SRC_REL}`]) === SECOND.trimEnd(),
    `(7) the new commit holds the second seat's source (${JSON.stringify(
      gitOut(wt, ["show", `HEAD:${FRESH_SRC_REL}`]),
    )})`,
  );
}

// (8) The fold's branch argument, read off the argv the fold's own reset issued, on the shipped step and
// on a COPY of the source whose fold is reverted to the raw record field. The record carries `branch: ""`
// in both runs — the fresh-run state — so the only difference between the two shapes is that one token.
// The witness is the argv of each fold's own reset step plus what git says the tree names, never the
// step's account of itself. The copy is edited, never the checked-out source (`lib/...-mutants.ts`).
{
  const mutDir = mkdtempSync(join(tmpdir(), "lean-direct-fold-mut-"));
  const report = await foldMutated(mutDir, {
    issue: ISSUE,
    srcRel: FRESH_SRC_REL,
    bytes: IMPLEMENTED,
    spec: SPEC,
    workJson: REPO_WORK_JSON,
  });
  for (const line of reportLines({ "fold-raw-branch": report })) console.log(line);
  assert(
    report.includes(`shipped: kind=delivered on=lean/issue-${String(ISSUE)} branch-holds=yes`),
    `(8) the shipped step's fold put its commit on the derived branch (${report})`,
  );
  assert(
    report.includes("mutant: kind=fell-through on=<none>"),
    `(8) with the one token reverted, the fold moved HEAD off the branch: git names no branch (${report})`,
  );
  rmSync(mutDir, { recursive: true, force: true });
}

// ── (9) The guards are what stop it, not git: each refusal removed, on a copy of the source.
// A guard is a THROW in front of a call that would otherwise have run, so the row that only shows the
// throw passing proves the throw is reachable. These rows remove ONE refusal at a time from a copy of
// `specify-tree.ts` and report what git then did: with the base refusal gone the call dies at git's own
// ref guard (the shipped crash's sentence), and with the branch refusal gone git BUILDS the tree and
// detaches its HEAD — a head no later step can name. The control is the shipped primitive on the same
// empty inputs, which must refuse.
{
  const mutDir = mkdtempSync(join(tmpdir(), "lean-direct-branch-mut-"));
  const control = await primitiveUnmutated(mutDir);
  console.log(`  · control (shipped primitive, empty inputs): ${control}`);
  const reports = await primitiveWithMutants(mutDir);
  for (const line of reportLines(reports)) console.log(line);
  assert(
    control.includes("threw:") &&
      control.includes("carries no base sha") &&
      control.includes("git calls: 0") &&
      control.includes("exclude written: false"),
    `(6) the shipped primitive refuses an empty input before it writes anything (${control})`,
  );
  assertMutantsBehave(reports, assert);
  rmSync(mutDir, { recursive: true, force: true });
}

rmSync(scratch, { recursive: true, force: true });
repository.dispose();
console.log(failures() === 0 ? "direct branch checks passed." : "FAILURES");
process.exit(failures());
