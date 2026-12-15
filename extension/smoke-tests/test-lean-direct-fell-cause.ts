#!/usr/bin/env bun
import { mkdirSync } from "node:fs";
import path from "node:path";
/**
 * #3025 — a direct fall-through names its real cause.
 *
 * The defect: a fold-arm fall-through ("kept nothing" or "threw") recorded only the generic
 * reason `the direct attempt kept no source change`, discarded the fold's own account at the
 * `fell()` call, and the posted handback comment printed the generic fallback
 * `the run ended without recording why`. Four rows, one per acceptance criterion:
 *
 *   AC1 — the cause (arm, reverted test paths capped, non-test count, throw message) is a
 *         direct-owned, schema-checked outcome field.
 *   AC2 — the END-TO-END rig: the real `handbackOutcome` body for a run whose `direct` step is
 *         the real step over real git (the `test-lean-direct-empty-retry.ts` /
 *         `lib/lean-direct-on-arm.ts` `runDirectCase` rig — the prepared fold arms; the throw
 *         arm is driven through the same rig) names the cause instead of the fallback.
 *   AC3 — a test-only edit says "only test files were edited and the fold reverted them", with
 *         the reverted paths capped and neutralised.
 *   AC4 — the no-runner wording stays as pinned, and the purse, config and no-head arms keep
 *         their wordings and now reach the comment verbatim (the rows pin the words).
 */
import { buildDirectFellCause, directFellCauseProblem } from "../src/lean-direct-fell-cause.ts";
import { directFold } from "../src/lean-direct-fell-fold.ts";
import {
  DIRECT_FELL_CONFIG,
  DIRECT_FELL_NO_HEAD,
  DIRECT_FELL_PURSE,
} from "../src/lean-direct-step.ts";
import { directFellCause, directFellReason } from "../src/lean-handback-cause.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { handbackOutcome } from "../src/lean/handback.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import type { Step } from "../src/lean/state.ts";
import { withEnv } from "./lib/env-scope.ts";
import { gitExec, spawnGit } from "./lib/lean-direct-git.ts";
import { ON_ISSUE, runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { originRepo } from "./lib/lean-seed-fixtures.ts";

const ENV = { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" };

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** One driven visit: the real step, the real fold, real git; the record is the engine's own. */
async function drive(
  turns: Parameters<typeof runDirectCase>[0]["turns"],
  env: Record<string, string | undefined> = ENV,
) {
  const ran = await withEnv(env, () => runDirectCase({ turns, directFirst: true, maxChildren: 3 }));
  const direct = ran.result.run.steps.find((s) => s.state === "direct");
  const handback = ran.result.run.steps.find((s) => s.state === "handback");
  return {
    oc: direct?.outcome,
    /** What the handback step POSTED — its own record's `report` field. */
    posted: handback?.outcome?.report ?? "",
    postedKind: handback?.outcome?.kind,
    /** The record re-read through the load validator: what a resumed run would see. */
    built: buildOutcome(direct?.outcome as unknown as Record<string, unknown>, "direct") as
      | Record<string, unknown>
      | undefined,
    ran,
  };
}

// ── AC1(kept-nothing) + AC2: the record carries the fold arm, and the POSTED comment names it.
{
  const r = await drive([
    { writes: { "tests/AC1-only.test.sh": "#!/bin/sh\nexit 0\n" } },
    { writes: { "src/retry.ts": "export const retry = () => 2;\n" } },
  ]);
  assert(
    r.oc?.kind === "fell-through" &&
      r.oc.directFellCause?.arm === "kept-nothing" &&
      r.oc.directFellCause.nonTestFilesChanged === 0 &&
      r.oc.directFellCause.revertedTestPaths?.join(", ") === "tests/AC1-only.test.sh",
    `(AC1) the direct step's own outcome carries the fold arm and its reverts (${JSON.stringify(r.oc?.directFellCause)})`,
  );
  assert(r.built?.directFellCause !== undefined, "(AC1) the cause survives the load round-trip");
  assert(
    !r.posted.includes("the run ended without recording why"),
    `(AC2) the POSTED comment names a cause, not the fallback (${r.posted.slice(0, 250)})`,
  );
}

// ── AC1(threw), the fold's own throw driven directly: the arm and its message on the record.
// The rig cannot be relied on to make the production fold throw — that is the fold's judgement —
// so this row breaks the worktree's git directory and asks the step's own fold what it makes of
// the tree. `headDescendsFrom` is a `must()` the fold cannot pass, and the refusal is the cause.
{
  const repository = originRepo({
    workJson: {
      version: 1,
      verify: { fast: "true", test: "sh {file}", testDir: "tests", testGlob: "*.test.sh" },
    },
    files: { "src/a.ts": "export const a = 1;\n" },
  });
  const { repoRoot } = repository;
  const branch = `lean/issue-${String(ON_ISSUE)}`;
  const real = specifyWorktreePath(repoRoot, ON_ISSUE);
  mkdirSync(path.join(repoRoot, ".worktrees"), { recursive: true });
  spawnGit(repoRoot, "worktree", "add", "-q", "-b", branch, real, "main");
  const at = spawnGit(repoRoot, "rev-parse", "main");
  // The tree the fold is asked to fold is one git cannot answer for at all — the shape where
  // `headDescendsFrom` is a `must()` the fold cannot pass, and the fold's own refusal is the cause.
  const wt = path.join(repoRoot, ".worktrees", "gone");
  const folded = await directFold({
    exec: (cmd: string, o?: Record<string, unknown>) => gitExec(cmd, { ...(o ?? {}) }) as never,
    wt,
    repoRoot,
    branch,
    at,
    attempt: 1,
    issue: ON_ISSUE,
    verify: { testDir: "tests", testGlob: "*.test.sh" },
    nonTestFilesChanged: 1,
    recordCause: true,
  });
  assert(
    folded.report === undefined &&
      folded.fellCause?.arm === "threw" &&
      folded.fellCause.throwMessage !== undefined &&
      folded.fellCause.throwMessage.includes("failed in"),
    `(AC1) a fold whose git could not answer at all is the threw arm, with its refusal (${JSON.stringify(folded.fellCause)})`,
  );
  const steps = [
    { key: "7:ready:0", state: "ready", startedAt: 1, outcome: { kind: "ok" } },
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 2,
      outcome: {
        kind: "fell-through",
        reason: DIRECT_FELL_NO_HEAD,
        directFellCause: folded.fellCause,
      },
    },
  ] as unknown as Step[];
  let body = "";
  const ctx = {
    repoRoot: "/nonexistent",
    issue: 7,
    run: { branch: "lean/issue-7" },
    steps,
  } as unknown as HandlerCtx;
  await handbackOutcome(
    ctx,
    async (_r, _i, b) => {
      body = b;
    },
    async () => undefined,
  );
  assert(
    body.includes("the fold could not account for the tree and threw:") &&
      !body.includes("the run ended without recording why"),
    `(AC2) the POSTED comment carries the fold's refusal, not the fallback (${body.slice(0, 300)})`,
  );
  repository.dispose();
}

// ── AC3: a test-only edit names the reverted paths, capped and neutralised.
{
  const TEST_ONLY = Object.fromEntries(
    Array.from({ length: 30 }, (_, i) => [`tests/t${String(i)}.test.sh`, "#!/bin/sh\nexit 0\n"]),
  );
  const r = await drive([
    { writes: TEST_ONLY },
    { writes: { "src/retry.ts": "export const retry = () => 2;\n" } },
  ]);
  assert(
    r.oc?.kind === "fell-through",
    `(AC3) the test-only edit fell through (${String(r.oc?.kind)})`,
  );
  const cause = r.oc?.directFellCause;
  assert(
    cause?.arm === "kept-nothing" &&
      cause.nonTestFilesChanged === 0 &&
      cause.revertedTestPaths?.length === 25 &&
      cause.revertedTestPathsTruncated === true &&
      cause.revertedTestPathCount === 30,
    `(AC3) the cause carries the capped reverted list, its marker and the fold's total (${JSON.stringify(cause)?.slice(0, 220)})`,
  );
  assert(
    r.posted.includes("only test files were edited and the fold reverted them") &&
      r.posted.includes("tests/t0.test.sh") &&
      r.posted.includes("(+5 more)") &&
      // The 25 shown are the cap's own; the 5 the marker counts are not named anywhere.
      !r.posted.includes("tests/t9.test.sh") &&
      !r.posted.includes("tests/t8.test.sh"),
    `(AC3) the POSTED comment says test files only, lists the capped paths and says five were cut (${r.posted.slice(0, 400)})`,
  );
}
// A path that would read as markup in a comment leaves through the inert seam.
{
  const r = await drive([
    { writes: { "tests/#1337-`x`.test.sh": "#!/bin/sh\nexit 0\n" } },
    { writes: { "src/retry.ts": "export const retry = () => 2;\n" } },
  ]);
  assert(
    r.oc?.kind === "fell-through" &&
      r.posted.includes("only test files were edited and the fold reverted them") &&
      // The path's `#` reaches the comment full-width — that is the inert seam's shape, and it is
      // also what keeps the line from opening a heading — and a raw `#` never appears at all.
      r.posted.includes("tests/＃1337") &&
      !r.posted.includes("tests/#1337"),
    `(AC3) a markup-shaped path does not reach the comment raw (${r.posted.slice(0, 300)})`,
  );
  assert(
    /tests\/[^ ]*1337[^ ]*test\.sh/.test(r.posted),
    `(AC3) and it still reaches it in its neutralised shape (${r.posted.slice(0, 300)})`,
  );
}

// ── AC1(threw): the fold's refusal reaches the record and the comment.
{
  // The #2987 guard is the fold's own throw; on this tree the kept file names the reverted one.
  const r = await drive(
    [
      {
        writes: {
          "src/export_test.rs": "pub fn export_all() {}\n",
          "src/runner.rs": "fn main() {\n  run export_test --all;\n}\n",
        },
      },
      { writes: { "src/retry.ts": "export const retry = () => 2;\n" } },
    ],
    { ...ENV, PI_ENSEMBLE_LEAN_DIRECT_FOLD_DEP_GUARD: undefined },
  );
  assert(
    r.oc?.kind === "fell-through",
    `(AC1) a fold that threw fell through (${String(r.oc?.kind)})`,
  );
  const cause = r.oc?.directFellCause;
  assert(
    cause?.arm === "threw" &&
      typeof cause.throwMessage === "string" &&
      cause.throwMessage.includes("reference reverted deleted"),
    `(AC1) the cause names the threw arm with the fold's refusal (${JSON.stringify(cause)?.slice(0, 220)})`,
  );
  assert(
    r.posted.includes("the fold could not account for the tree and threw:") &&
      r.posted.includes("reference reverted deleted"),
    `(AC2) the POSTED comment carries the fold's refusal (${r.posted.slice(0, 300)})`,
  );
}
// A control character in the child's refusal would break the record's line, so the builder sanitises
// it into the shape the loader screens for — the arm keeps its message rather than losing it to a
// silent drop the loader would then refuse outright.
{
  const built = buildDirectFellCause({
    arm: "threw",
    nonTestFilesChanged: 1,
    throwMessage: `git failed\n\u0007on ${"x".repeat(5000)}`,
  });
  assert(
    typeof built.throwMessage === "string" &&
      built.throwMessage.startsWith("git failed") && /\s/.test(built.throwMessage.slice("git failed".length, "git failed".length + 4)) &&
      !/\p{Cc}/u.test(built.throwMessage) &&
      built.throwMessage.length === 1200,
    `(AC1) a control-character message is sanitised and capped, not dropped (${String(built.throwMessage?.slice(0, 40))})`,
  );
  assert(
    directFellCauseProblem(built) === undefined,
    `(AC1) the sanitised message passes the loader (${String(directFellCauseProblem(built))})`,
  );
  const blank = buildDirectFellCause({ arm: "threw", nonTestFilesChanged: 1, throwMessage: "\n\u0007" });
  assert(
    typeof blank.throwMessage === "string" &&
      blank.throwMessage.trim() !== "" &&
      directFellCauseProblem(blank) === undefined,
    `(AC1) a message nothing can sanitise into keeps the fixed fallback (${String(blank.throwMessage)})`,
  );
  const steps = [
    { key: "7:ready:0", state: "ready", startedAt: 1, outcome: { kind: "ok" } },
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 2,
      outcome: { kind: "fell-through", reason: "r", directFellCause: built },
    },
  ] as unknown as Step[];
  let body = "";
  const ctx = {
    repoRoot: "/nonexistent",
    issue: 7,
    run: { branch: "lean/issue-7" },
    steps,
  } as unknown as HandlerCtx;
  await handbackOutcome(
    ctx,
    async (_r, _i, b) => {
      body = b;
    },
    async () => undefined,
  );
  assert(
    body.includes("the fold could not account for the tree and threw: git failed") &&
      !body.includes("the run ended without recording why"),
    `(AC1) the POSTED comment names the threw arm with its sanitised message (${body.slice(0, 260)})`,
  );
  const kept = buildDirectFellCause({
    arm: "threw",
    nonTestFilesChanged: 1,
    throwMessage: `git diff failed (${"x".repeat(5000)})`,
  });
  assert(
    directFellCauseProblem(kept) === undefined && kept.throwMessage?.length === 1200,
    "(AC1) a long clean message is capped and the loader accepts what the builder kept",
  );
}

// The truncation marker and the count are one claim, so the loader refuses a pair the list cannot
// support — a record that would render "(+0 more)" over a list that lost nothing.
{
  const truncated = {
    arm: "kept-nothing",
    nonTestFilesChanged: 0,
    revertedTestPaths: Array.from({ length: 25 }, (_, i) => `t${String(i)}.ts`),
    revertedTestPathsTruncated: true,
    revertedTestPathCount: 26,
  };
  assert(
    outcomeProblem({ kind: "fell-through", directFellCause: truncated }, "direct") === undefined,
    "(AC1) a consistent truncation pair still loads",
  );
}

// ── AC1: the field is schema-checked and direct-owned.
for (const [bad, why] of [
  [{ arm: "maybe", nonTestFilesChanged: 0 }, "arm"],
  [{ arm: "kept-nothing", nonTestFilesChanged: -1 }, "non-negative"],
  [{ arm: "threw", nonTestFilesChanged: 0 }, "throwMessage"],
  [
    { arm: "kept-nothing", nonTestFilesChanged: 0, revertedTestPaths: ["a\nb"] },
    "control character",
  ],
  [
    { arm: "kept-nothing", nonTestFilesChanged: 0, revertedTestPaths: ["x".repeat(301)] },
    "300 characters",
  ],
  [
    {
      arm: "kept-nothing",
      nonTestFilesChanged: 0,
      revertedTestPaths: Array.from({ length: 26 }, (_, i) => `t${String(i)}.ts`),
    },
    "at most 25",
  ],
  [
    {
      arm: "kept-nothing",
      nonTestFilesChanged: 0,
      revertedTestPaths: ["a.ts"],
      revertedTestPathsTruncated: true,
      revertedTestPathCount: 1,
    },
    "must exceed the named paths",
  ],
  [
    {
      arm: "kept-nothing",
      nonTestFilesChanged: 0,
      revertedTestPathCount: 2,
    },
    "must equal the named paths",
  ],
] as const) {
  const problem = outcomeProblem({ kind: "fell-through", directFellCause: bad }, "direct");
  assert(
    typeof problem === "string" && problem.includes(why),
    `(AC1) the loader refuses a bogus ${why} (${String(problem)})`,
  );
}
{
  const forged = outcomeProblem(
    { kind: "done", directFellCause: { arm: "kept-nothing", nonTestFilesChanged: 1 } },
    "handback",
  );
  assert(
    typeof forged === "string" && /only recorded by a direct step/.test(forged),
    `(AC1) a handback step may not carry the cause (${String(forged)})`,
  );
  const built = buildOutcome(
    {
      kind: "fell-through",
      reason: "r",
      directFellCause: { arm: "threw", nonTestFilesChanged: 2, throwMessage: "boom" },
    },
    "direct",
  ) as unknown as Record<string, unknown>;
  assert(
    (built.directFellCause as { arm?: string } | undefined)?.arm === "threw",
    "(AC1) a valid cause is kept through the load rebuild",
  );
}

// ── AC4: the purse, config and no-head arms keep their wording, verbatim, in the POSTED line.
for (const [reason, needle] of [
  [`${DIRECT_FELL_PURSE} (3 of 3)`, DIRECT_FELL_PURSE],
  [DIRECT_FELL_CONFIG, DIRECT_FELL_CONFIG],
  ["the direct attempt left no commit", "left no commit"],
] as const) {
  const steps = [
    { key: "7:ready:0", state: "ready", startedAt: 1, outcome: { kind: "ok" } },
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 2,
      outcome: { kind: "fell-through", reason },
    },
  ] as unknown as Step[];
  assert(
    directFellReason(steps) === reason,
    `(AC4) the ${needle} arm's reason reaches the reader verbatim (${String(directFellReason(steps))})`,
  );
  assert(
    directFellCause(steps) === undefined,
    `(AC4) the ${needle} arm carries no fold cause (${JSON.stringify(steps[1]?.outcome)})`,
  );
  let body = "";
  const ctx = {
    repoRoot: "/nonexistent",
    issue: 7,
    run: { branch: "lean/issue-7" },
    steps,
  } as unknown as HandlerCtx;
  const oc = await handbackOutcome(
    ctx,
    async (_r, _i, b) => {
      body = b;
    },
    async () => undefined,
  );
  assert(
    oc.kind === "done" &&
      body.includes(needle) &&
      !body.includes("the run ended without recording why"),
    `(AC4) the POSTED comment keeps the ${needle} wording and drops the fallback (${body.slice(0, 200)})`,
  );
}
// The no-runner arm keeps its pinned wording through `endedBy`, and this module adds none of its own.
{
  const steps = [
    {
      key: "7:ready:0",
      state: "ready",
      startedAt: 1,
      outcome: { kind: "ok", notConfigured: true },
    },
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 2,
      outcome: {
        kind: "no-runner",
        reason: "the direct attempt kept no source change (no project test command)",
      },
    },
  ] as unknown as Step[];
  assert(
    directFellReason(steps) === undefined && directFellCause(steps) === undefined,
    "(AC4) a no-runner row is none of this module's business (endedBy keeps it pinned)",
  );
}

console.log(exit === 0 ? "✓ test-lean-direct-fell-cause" : "✗ test-lean-direct-fell-cause");
process.exit(exit);
