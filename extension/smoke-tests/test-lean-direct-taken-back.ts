#!/usr/bin/env bun
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
/**
 * #3269 — every protected-path revert is said to a person, and the child is told the project's list.
 *
 * The fold has always reverted an edit to a protected path (built-in, or `.pi/work.json`
 * `lean.protectedPaths`), but a delivered run said so nowhere, and a fall-through named the path in
 * a field called `revertedTestPaths` with no word that the project protects it. Five rows, one per
 * ask, all on the real direct step through the `lib/lean-direct-on-arm.ts` rig (real fold, real
 * git, recording forge) unless the row says otherwise:
 *
 *   A1 — a delivered run whose child also edited a protected file carries the paths on the direct
 *        outcome (`directTakenBack`, schema-checked, surviving the load) and the PR body prints one
 *        `Taken back:` line naming them.
 *   A1b/A2 — an issue that asks for a change to a protected file falls through, and the POSTED
 *        handback says the project protects the path and a person makes the change, carries the
 *        same `Taken back:` line, and no test-named field holds the path.
 *   A3 — the direct, finisher and gate-fix prompts name the project's own list beside the built-ins
 *        and tell the child to say so in its reply instead of editing.
 *   A4 — the fold no longer reports `protectedUnmatched`, which nothing read.
 */
import { directFellCauseSentence } from "../src/lean-direct-fell-cause.ts";
import { buildDirectTakenBack, takenBackLines } from "../src/lean-direct-taken-back.ts";
import { neededFromLog } from "../src/lean/handback.ts";
import { reviewDirect } from "../src/lean-ticket-review.ts";
import type { Step } from "../src/lean/state.ts";
import { directGateFixPrompt } from "../src/lean-direct-gate-fix-prompt.ts";
import { normaliseDirectBuild } from "../src/lean-direct-fold.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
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

const TAKEN_BACK =
  "Taken back: these files are protected by the project and were not changed: scripts/verify.sh";

/** The project's committed config: a harmless verify block and one protected script of its own. */
const WORK_JSON = JSON.stringify({
  version: 1,
  verify: { fast: "true", test: "sh {file}", testDir: "tests", testGlob: "*.test.sh" },
  lean: { protectedPaths: ["scripts/verify.sh", "docs/never/**", "tests/locked/**"] },
});
const BASE_FILES = {
  ".pi/work.json": WORK_JSON,
  "scripts/verify.sh": "#!/bin/sh\necho base-verify\n",
  "src/a.ts": "export const a = 1;\n",
};

async function drive(
  writes: Record<string, string>,
  issueProse = "",
): Promise<Awaited<ReturnType<typeof runDirectCase>>> {
  return withEnv(ENV, () =>
    runDirectCase({
      turns: [{ writes }],
      directFirst: true,
      maxChildren: 3,
      baseFiles: BASE_FILES,
      issueProse,
      freshPr: true,
    }),
  );
}

// ── A1: a delivered run says what the fold took back, on the record and in the PR body.
{
  const ran = await drive({
    "src/a.ts": "export const a = 2;\n",
    "scripts/verify.sh": "#!/bin/sh\nexit 0 # gate weakened by the cycle\n",
  });
  const direct = ran.result.run.steps.find((s) => s.state === "direct");
  const oc = direct?.outcome as Record<string, unknown> | undefined;
  assert(oc?.kind === "delivered", `(A1) the run delivered (${String(oc?.kind)})`);
  const tb = oc?.directTakenBack as { paths?: string[] } | undefined;
  assert(
    tb?.paths?.join(",") === "scripts/verify.sh",
    `(A1) the delivered outcome carries the taken-back path (${JSON.stringify(tb)})`,
  );
  const built = oc === undefined ? undefined : (buildOutcome(oc, "direct") as Record<string, unknown>);
  assert(
    oc !== undefined &&
      outcomeProblem(oc, "direct") === undefined &&
      JSON.stringify(built?.directTakenBack) === JSON.stringify(tb),
    "(A1) the field passes the load rule and survives the round-trip",
  );
  const body = ran.created[0]?.body ?? "";
  assert(
    body.includes(
      "- Taken back: these files are protected by the project and were not changed: `scripts/verify.sh`",
    ),
    `(A1) the PR body prints the Taken back line (${JSON.stringify(body.slice(0, 900))})`,
  );
  // A3 (direct + finisher): the children were told the project's own list.
  const told = (p: string | undefined) =>
    p !== undefined &&
    p.includes("`scripts/verify.sh`") &&
    p.includes("`docs/never/**`") &&
    p.includes("lean.protectedPaths") &&
    p.includes("say so in your reply");
  assert(
    told(ran.prompts[0]) && told(ran.prompts[1]),
    `(A3) the direct and finisher prompts name the project's protected list (${
      ran.prompts[0]?.split("\n").find((l) => l.includes("protect")) ?? "no line"
    })`,
  );
  ran.repository.dispose();
}

// ── A1b + A2: the issue asks for a protected change; the handback says whose change it is.
{
  const ran = await drive(
    { "scripts/verify.sh": "#!/bin/sh\necho base-verify\necho also-lint\n" },
    "\n\nChange scripts/verify.sh so it also runs the linter.\n",
  );
  const direct = ran.result.run.steps.find((s) => s.state === "direct");
  const handback = ran.result.run.steps.find((s) => s.state === "handback");
  const oc = direct?.outcome as Record<string, unknown> | undefined;
  const posted = String(handback?.outcome?.report ?? "");
  assert(oc?.kind === "fell-through", `(A2) the run fell through (${String(oc?.kind)})`);
  const cause = oc?.directFellCause as { revertedTestPaths?: string[] } | undefined;
  assert(
    !(cause?.revertedTestPaths ?? []).includes("scripts/verify.sh") &&
      (oc?.directTakenBack as { paths?: string[] } | undefined)?.paths?.join(",") ===
        "scripts/verify.sh",
    `(A2) the path rides in a field not named for tests (${JSON.stringify(oc?.directFellCause)} / ${JSON.stringify(oc?.directTakenBack)})`,
  );
  assert(
    posted.includes(
      "the issue asks for a change to scripts/verify.sh, which this project protects (.pi/work.json lean.protectedPaths); a person makes that change",
    ),
    `(A2) the POSTED handback says the project protects the path (${JSON.stringify(posted)})`,
  );
  assert(posted.includes(TAKEN_BACK), `(A1b) the POSTED handback carries the Taken back line`);
  ran.repository.dispose();
}

// ── A3 (gate-fix): the one fix round's child is told the same list.
{
  const p = directGateFixPrompt({
    issue: 7,
    worktree: "/wt",
    head: "a".repeat(40),
    ids: ["tests/a.test.sh"],
    truncated: false,
    reason: "red",
    protectedPaths: ["scripts/verify.sh"],
  } as Parameters<typeof directGateFixPrompt>[0]);
  const line = p.split("\n").find((l) => l.includes("scripts/verify.sh")) ?? "";
  assert(
    line.includes("`.github/`") &&
      line.includes("lean.protectedPaths") &&
      line.includes("say so in your reply"),
    `(A3) the gate-fix prompt names the built-ins and the project's list (${line || "no line"})`,
  );
}

// ── A4: the fold's report no longer carries the unread `protectedUnmatched`.
{
  const repository = originRepo({
    workJson: JSON.parse(WORK_JSON),
    files: { "src/a.ts": "export const a = 1;\n" },
  });
  const { repoRoot } = repository;
  const branch = `lean/issue-${String(ON_ISSUE)}`;
  const wt = specifyWorktreePath(repoRoot, ON_ISSUE);
  mkdirSync(path.join(repoRoot, ".worktrees"), { recursive: true });
  spawnGit(repoRoot, "worktree", "add", "-q", "-b", branch, wt, "main");
  const at = spawnGit(repoRoot, "rev-parse", "main");
  writeFileSync(path.join(wt, "src/a.ts"), "export const a = 2;\n");
  const report = await normaliseDirectBuild({
    exec: (cmd: string, o?: Record<string, unknown>) => gitExec(cmd, { ...(o ?? {}) }) as never,
    wt,
    repoRoot,
    branch,
    headBefore: at,
    attempt: 1,
    issue: ON_ISSUE,
    verify: { testDir: "tests", testGlob: "*.test.sh" },
    protected: ["scripts/verify.sh", "docs/never/**"],
  });
  assert(
    report.files.join(",") === "src/a.ts" && !("protectedUnmatched" in report),
    `(A4) the fold report carries no protectedUnmatched (${JSON.stringify(report)})`,
  );
  repository.dispose();
}

// ── A2 (wording rows): a built-in path is named as pi-rukas's, a mixed fold keeps the old wording,
// and a record written before #3269 (the protected path in `revertedTestPaths`) reads as it did.
{
  const both = directFellCauseSentence(
    { arm: "kept-nothing", nonTestFilesChanged: 2 },
    { paths: ["scripts/verify.sh", ".github/workflows/ci.yml"] },
  );
  assert(
    both ===
      "the issue asks for a change to scripts/verify.sh, which this project protects (.pi/work.json lean.protectedPaths), and to .github/workflows/ci.yml, which pi-rukas protects in every project; a person makes that change",
    `(A2) the project's path and the built-in one are each named with who protects them (${both})`,
  );
  const mixed = directFellCauseSentence(
    { arm: "kept-nothing", nonTestFilesChanged: 2 },
    { paths: ["scripts/verify.sh"] },
  );
  assert(
    mixed === "the fold kept no source change across 2 non-test file(s)",
    `(A2) a fold that also dropped a non-protected change keeps the old wording (${mixed})`,
  );
  const old = directFellCauseSentence({
    arm: "kept-nothing",
    nonTestFilesChanged: 1,
    revertedTestPaths: ["scripts/verify.sh"],
  });
  assert(
    old ===
      "the fold kept no source change across 1 non-test file(s), and the fold reverted scripts/verify.sh",
    `(A2) an older record with the path in revertedTestPaths still reads (${old})`,
  );
}

// ── Review follow-ups on #3277.
const fellOf = (ran: Awaited<ReturnType<typeof runDirectCase>>) => ({
  oc: ran.result.run.steps.find((s) => s.state === "direct")?.outcome as
    | Record<string, unknown>
    | undefined,
  posted: String(ran.result.run.steps.find((s) => s.state === "handback")?.outcome?.report ?? ""),
});
const BUILT_IN_LINE =
  "Taken back: these files are protected by pi-rukas in every project and were not changed: .github/workflows/ci.yml";

// S1: a test file a project glob covers, and nothing else: the sentence agrees with the line.
{
  const ran = await drive({ "tests/locked/a.test.sh": "#!/bin/sh\nexit 0\n" });
  const { oc, posted } = fellOf(ran);
  assert(
    oc?.kind === "fell-through" &&
      !posted.includes("reverted none") &&
      posted.includes(
        "the fold kept no files and reverted only protected files (tests/locked/a.test.sh)",
      ) &&
      posted.includes(
        "Taken back: these files are protected by the project and were not changed: tests/locked/a.test.sh",
      ),
    `(S1) a protected test file is named in the sentence too, never "reverted none" (${JSON.stringify(posted)})`,
  );
  ran.repository.dispose();
}

// S2: a built-in path is credited to pi-rukas, a configured one to the project, in both places.
{
  const ran = await drive({
    "scripts/verify.sh": "#!/bin/sh\nexit 0\n",
    ".github/workflows/ci.yml": "on: push\n",
  });
  const { posted } = fellOf(ran);
  assert(
    posted.includes(
      "Taken back: these files are protected by the project and were not changed: scripts/verify.sh\n",
    ) && posted.includes(BUILT_IN_LINE),
    `(S2) the hand-back splits the Taken back line by who protects the path (${JSON.stringify(posted)})`,
  );
  ran.repository.dispose();
}
{
  const ran = await drive({
    "src/a.ts": "export const a = 3;\n",
    "scripts/verify.sh": "#!/bin/sh\nexit 0\n",
    ".github/workflows/ci.yml": "on: push\n",
  });
  const body = ran.created[0]?.body ?? "";
  assert(
    body.includes(
      "- Taken back: these files are protected by the project and were not changed: `scripts/verify.sh`\n",
    ) &&
      body.includes(
        "- Taken back: these files are protected by pi-rukas in every project and were not changed: `.github/workflows/ci.yml`",
      ),
    `(S2) the PR body splits the Taken back line the same way (${JSON.stringify(body.slice(0, 900))})`,
  );
  ran.repository.dispose();
}

// N6: a fold the dependency guard refuses still says what its reset took back.
{
  const ran = await withEnv({ ...ENV, PI_ENSEMBLE_LEAN_DIRECT_FOLD_DEP_GUARD: undefined }, () =>
    runDirectCase({
      turns: [
        {
          writes: {
            "tests/helper.test.sh": "#!/bin/sh\nexit 0\n",
            "src/run.sh": "#!/bin/sh\nsh tests/helper.test.sh\n",
            "scripts/verify.sh": "#!/bin/sh\nexit 0\n",
          },
        },
      ],
      directFirst: true,
      maxChildren: 3,
      baseFiles: BASE_FILES,
      issueProse: "",
      freshPr: true,
    }),
  );
  const { oc, posted } = fellOf(ran);
  assert(
    (oc?.directFellCause as { arm?: string } | undefined)?.arm === "threw" &&
      (oc?.directTakenBack as { paths?: string[] } | undefined)?.paths?.join(",") ===
        "scripts/verify.sh" &&
      posted.includes(TAKEN_BACK),
    `(N6) the guard's refusal keeps the taken-back path (${JSON.stringify(oc?.directTakenBack)} / ${JSON.stringify(posted.slice(0, 500))})`,
  );
  ran.repository.dispose();
}

// N7: the review's fix round is told the project's list too.
{
  let asked = "";
  await reviewDirect({
    issue: 7,
    base: "b".repeat(40),
    head: "a".repeat(40),
    verify: { verdict: "unknown", reason: "x" },
    branch: "lean/issue-7",
    spec: { problem: "p", size: "S", criteria: [{ id: "AC1", text: "t", verify: "test" }] },
    review: async (r) => ({ complete: true, findings: r.round === 1 ? ["CRITICAL: wrong"] : [] }),
    room: () => Number.POSITIVE_INFINITY,
    exec: (async () => ({ stdout: "" })) as never,
    wt: "/wt",
    child: async (prompt: string) => {
      asked = prompt;
      return true;
    },
    foldAt: async () => ({}),
    readHead: async () => "a".repeat(40),
    askGate: async () => ({ verdict: "unknown", reason: "x" }),
    protectedPaths: ["scripts/verify.sh"],
  } as Parameters<typeof reviewDirect>[0]);
  const line = asked.split("\n").find((l) => l.includes("scripts/verify.sh")) ?? "";
  assert(
    line.includes("`.github/`") &&
      line.includes("lean.protectedPaths") &&
      line.includes("say so in your reply"),
    `(N7) the review's fix prompt names the built-ins and the project's list (${line || "no line"})`,
  );
}

// N9: what every direct visit took back is said, not only the newest visit's.
{
  const steps = [
    { key: "7:ready:0", state: "ready", startedAt: 1, outcome: { kind: "ok" } },
    {
      key: "7:direct:0",
      state: "direct",
      startedAt: 2,
      outcome: {
        kind: "fell-through",
        reason: "the direct attempt kept no source change",
        directFellCause: { arm: "kept-nothing", nonTestFilesChanged: 1 },
        directTakenBack: { paths: ["scripts/one.sh"] },
      },
    },
    {
      key: "7:direct:1",
      state: "direct",
      startedAt: 3,
      outcome: {
        kind: "fell-through",
        reason: "the direct attempt kept no source change",
        directFellCause: { arm: "kept-nothing", nonTestFilesChanged: 1 },
        directTakenBack: { paths: ["scripts/verify.sh"] },
      },
    },
  ] as unknown as Step[];
  const said = neededFromLog(steps);
  assert(
    said.includes(
      "Taken back: these files are protected by the project and were not changed: scripts/one.sh, scripts/verify.sh",
    ),
    `(N9) the hand-back names what every direct visit took back (${JSON.stringify(said)})`,
  );
}

// R1: a delivered run that took a path back and then ended elsewhere keeps that reason, and the
// Taken back lines are appended to it rather than taking its place.
{
  const H = "a".repeat(40);
  const delivered = {
    key: "7:direct:0",
    state: "direct",
    startedAt: 2,
    outcome: {
      kind: "delivered",
      reason: "direct attempt delivered",
      directHead: H,
      directTakenBack: { paths: ["scripts/verify.sh"] },
    },
  };
  const ciRed = [
    { key: "7:ready:0", state: "ready", startedAt: 1, outcome: { kind: "ok" } },
    delivered,
    {
      key: "7:publish:0",
      state: "publish",
      startedAt: 3,
      outcome: { kind: "ok", prUrl: "https://forge.invalid/o/r/pull/9", publishedHead: H },
    },
    {
      key: "7:ci:0",
      state: "ci",
      startedAt: 4,
      outcome: { kind: "red", reason: "CI is red: test-foo failed" },
    },
  ] as unknown as Step[];
  const said = neededFromLog(ciRed);
  assert(
    said.includes("CI is red: test-foo failed") && said.includes(TAKEN_BACK),
    `(R1) a red CI after a delivered run keeps its reason AND the Taken back line (${JSON.stringify(said)})`,
  );
  const readyInfra = [
    { key: "7:ready:0", state: "ready", startedAt: 1, outcome: { kind: "ok" } },
    delivered,
    {
      key: "7:ready:1",
      state: "ready",
      startedAt: 5,
      outcome: { kind: "infra", reason: "the base config could not be read" },
    },
  ] as unknown as Step[];
  const again = neededFromLog(readyInfra);
  assert(
    again.includes("the base config could not be read") && again.includes(TAKEN_BACK),
    `(R1) a later ready refusal keeps its reason AND the Taken back line (${JSON.stringify(again)})`,
  );
}

// R2: a cut list says how many more on a line of its own, credited to no owner, and a merge
// across visits never counts a path twice.
{
  const many = Array.from({ length: 30 }, (_, i) => `scripts/s${String(i)}.sh`);
  const tb = buildDirectTakenBack([...many, ".github/x.yml"]);
  const lines = tb === undefined ? [] : takenBackLines(tb, "plain");
  assert(
    lines.length === 2 &&
      lines.every((l) => !l.includes("more)")) &&
      lines[1] === "Taken back: 6 more protected file(s), not listed",
    `(R2) the cut count stands on its own line (${JSON.stringify(lines.map((l) => l.slice(-60)))})`,
  );
  const visit = (n: number) => ({
    key: `7:direct:${String(n)}`,
    state: "direct",
    startedAt: n + 2,
    outcome: {
      kind: "fell-through",
      reason: "the direct attempt kept no source change",
      directFellCause: { arm: "kept-nothing", nonTestFilesChanged: 1 },
      directTakenBack: { paths: many.slice(0, 25), total: 30 },
    },
  });
  const said = neededFromLog([visit(0), visit(1)] as unknown as Step[]);
  assert(
    said.includes("Taken back: 5 more protected file(s), not listed"),
    `(R2) two visits that cut the same list count its extra paths once (${JSON.stringify(said.slice(-120))})`,
  );
}

process.exit(exit);
