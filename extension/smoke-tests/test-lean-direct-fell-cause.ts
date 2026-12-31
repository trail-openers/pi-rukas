#!/usr/bin/env bun
import { mkdirSync } from "node:fs";
import path from "node:path";
/** The direct fold's fall-through cause: the threw arm, schema, and handback wording. */
import { buildDirectFellCause, directFellCauseProblem } from "../src/lean-direct-fell-cause.ts";
import { directFellCauseSentence } from "../src/lean-direct-fell-cause.ts";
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

/** Drive the real step and read both its outcome and the handback it posts. */
async function drive(
  turns: Parameters<typeof runDirectCase>[0]["turns"],
  env: Record<string, string | undefined> = ENV,
) {
  const ran = await withEnv(env, () => runDirectCase({ turns, directFirst: true, maxChildren: 3 }));
  const direct = ran.result.run.steps.find((s) => s.state === "direct");
  const handback = ran.result.run.steps.find((s) => s.state === "handback");
  return {
    oc: direct?.outcome,
    posted: handback?.outcome?.report ?? "",
    built: buildOutcome(direct?.outcome as unknown as Record<string, unknown>, "direct") as
      | Record<string, unknown>
      | undefined,
    ran,
  };
}

// ── A protected-only fold keeps its cause through the record and the posted handback.
{
  const r = await drive([{ writes: { ".github/workflows/ci.yml": "name: ci\n" } }]);
  assert(
    r.oc?.kind === "fell-through" &&
      r.oc.directFellCause?.arm === "kept-nothing" &&
      r.oc.directFellCause.nonTestFilesChanged === 0 &&
      (r.oc.directTakenBack as { paths?: string[] } | undefined)?.paths?.includes(
        ".github/workflows/ci.yml",
      ),
    `(protected) the direct outcome carries the fold arm and taken-back path (${JSON.stringify(r.oc)})`,
  );
  assert(r.built?.directFellCause !== undefined, "(protected) the cause survives the load round-trip");
  assert(
    !r.posted.includes("the run ended without recording why") &&
      r.posted.includes("the issue asks for a change to .github/workflows/ci.yml"),
    `(protected) the POSTED comment names the cause, not the fallback (${r.posted.slice(0, 300)})`,
  );
  r.ran.repository.dispose();
}

// ── The dependency guard still throws through the real engine when a protected path is reverted.
{
  const r = await drive(
    [
      {
        writes: {
          ".github/workflows/ci.yml": "name: ci\n",
          "src/runner.rs": "fn main() { run .github/workflows/ci.yml; }\n",
        },
      },
    ],
    { ...ENV, PI_ENSEMBLE_LEAN_DIRECT_FOLD_DEP_GUARD: undefined },
  );
  const cause = r.oc?.directFellCause;
  assert(
    r.oc?.kind === "fell-through" &&
      cause?.arm === "threw" &&
      typeof cause.throwMessage === "string" &&
      cause.throwMessage.includes("reference reverted deleted"),
    `(guard) the fold's refusal reaches the record (${JSON.stringify(cause)})`,
  );
  assert(
    r.posted.includes("the fold could not account for the tree and threw:") &&
      r.posted.includes("reference reverted deleted"),
    `(guard) the POSTED comment carries the refusal (${r.posted.slice(0, 300)})`,
  );
  r.ran.repository.dispose();
}

// ── A fold whose git cannot answer is the threw arm, with its refusal on the record and in the comment.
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
      typeof folded.fellCause.throwMessage === "string" &&
      folded.fellCause.throwMessage.length > 0,
    `(threw) a fold whose git could not answer carries its refusal (${JSON.stringify(folded.fellCause)})`,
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
    `(threw) the POSTED comment carries the fold's refusal (${body.slice(0, 300)})`,
  );
  repository.dispose();
}

// ── Throw messages are flattened, capped, and given a fallback.
{
  const built = buildDirectFellCause({
    arm: "threw",
    nonTestFilesChanged: 1,
    throwMessage: " \n git failed\n\u0007emitted\tnow \u0007 ",
  });
  assert(
    built.throwMessage === "git failed emitted now" && directFellCauseProblem(built) === undefined,
    "control characters and line breaks are flattened and the record loads",
  );
  for (const throwMessage of ["", " \n\u0007 "]) {
    const empty = buildDirectFellCause({ arm: "threw", nonTestFilesChanged: 1, throwMessage });
    assert(
      empty.throwMessage === "the fold threw without an error message" &&
        directFellCauseProblem(empty) === undefined,
      "an empty refusal gets a fixed fallback and the record loads",
    );
  }
  const kept = buildDirectFellCause({
    arm: "threw",
    nonTestFilesChanged: 1,
    throwMessage: `git diff failed (${"x".repeat(5000)})`,
  });
  assert(
    directFellCauseProblem(kept) === undefined && kept.throwMessage?.length === 1200,
    "a long clean message is capped and the loader accepts what the builder kept",
  );
}

// ── The field is schema-checked and direct-owned.
{
  const empty = directFellCauseSentence({ arm: "kept-nothing", nonTestFilesChanged: 0 });
  assert(
    empty === "the fold kept no files and reverted none",
    `(sentence) an empty fold renders the kept-nothing line (${JSON.stringify(empty)})`,
  );
  const changed = directFellCauseSentence({ arm: "kept-nothing", nonTestFilesChanged: 2 });
  assert(
    changed === "the fold kept no change across 2 changed file(s)",
    `(sentence) a fold with changed paths names their count (${JSON.stringify(changed)})`,
  );
  const threw = directFellCauseSentence({
    arm: "threw",
    nonTestFilesChanged: 0,
    throwMessage: "the tree could not be read",
  });
  assert(
    threw.includes("the tree could not be read") && threw.includes("the fold could not account"),
    `(sentence) the threw arm names the fold's own refusal (${JSON.stringify(threw.slice(0, 80))})`,
  );
}

for (const [bad, why] of [
  [{ arm: "maybe", nonTestFilesChanged: 0 }, "arm"],
  [{ arm: "kept-nothing", nonTestFilesChanged: -1 }, "non-negative"],
  [{ arm: "threw", nonTestFilesChanged: 0 }, "throwMessage"],
] as const) {
  const problem = outcomeProblem({ kind: "fell-through", directFellCause: bad }, "direct");
  assert(
    typeof problem === "string" && problem.includes(why),
    `(schema) the loader refuses a bogus ${why} (${String(problem)})`,
  );
}
{
  const forged = outcomeProblem(
    { kind: "done", directFellCause: { arm: "kept-nothing", nonTestFilesChanged: 1 } },
    "handback",
  );
  assert(
    typeof forged === "string" && /only recorded by a direct step/.test(forged),
    "a handback step may not carry the cause",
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
    "a valid cause is kept through the load rebuild",
  );
}

// ── The purse, config and no-head arms keep their wording through the handback.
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
    `the ${needle} arm's reason reaches the reader verbatim`,
  );
  assert(
    directFellCause(steps) === undefined,
    `the ${needle} arm carries no fold cause`,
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
    `the POSTED comment keeps the ${needle} wording and drops the fallback`,
  );
}

// The no-runner arm keeps its pinned wording through `endedBy`.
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
    "a no-runner row is none of this module's business",
  );
}

console.log(exit === 0 ? "✓ test-lean-direct-fell-cause" : "✗ test-lean-direct-fell-cause");
process.exit(exit);
