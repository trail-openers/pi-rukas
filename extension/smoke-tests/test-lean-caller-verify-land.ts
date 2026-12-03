#!/usr/bin/env bun
/**
 * The caller's test commands on the frozen route (#2676, #2800), in a repository with no pi-rukas file:
 * `ready`, `verify`, `publish`, `ci` and `land` are the production steps over `lib/lean-land-review-rig.ts`,
 * and the steps that buy a model are scripted. A run that brought working commands and `--merge allowed`
 * lands; one whose commands may never have run a test does not.
 */
import { execp } from "../src/exec.ts";
import { withCallerCommands } from "../src/lean-caller-verify-run.ts";
import { runWorkLeanVerb } from "../src/headless/work-lean.ts";
import { inCallerVerify } from "../src/lean-caller-verify.ts";
import { directVerifyDeps, directVerifyOutcome } from "../src/lean-direct-verify.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { reviewOutcome } from "../src/lean/review.ts";
import type { Outcome } from "../src/lean/state.ts";
import { probeTierAtBase } from "../src/lean/verify-baseline.ts";
import { verifyDeps } from "../src/lean/verify-deps.ts";
import { verifyOutcome } from "../src/lean/verify.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ISSUE, cleanupRigs, landRig, walk } from "./lib/lean-land-review-rig.ts";
import { BRANCH, cleanupRoots, depsWith } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const suite = (cases: string): string => `printf '<testsuite>${cases}</testsuite>' > "$1"\n`;
const PROJECT = {
  "t/one.check.sh": "exit 0\n",
  "t/one.sh": "exit 0\n",
  "t/suite.sh": suite('<testcase name="a"/>'),
  "t/broken.sh": `${suite('<testcase name="a"><error/></testcase>')}echo "FAILED a"\nexit 1\n`,
  "t/all.sh": "exit 0\n",
  "t/named.sh": 'echo "FAILED t/b.py::test_b - AssertionError: no"\nexit 1\n',
};
// The base holds another text at the frozen path, so a red tier is compared with the base's own run.
const EDITED = { ...PROJECT, "tests/AC1.test.ts": "// before\n" };
const WORKS = {
  full: "sh t/all.sh",
  test: "sh t/one.sh {file}",
  roster: "sh t/suite.sh {report}",
  testDir: "t",
  testGlob: "*.check.sh",
};
const IDLE = { ...WORKS, roster: "sh t/broken.sh {report}" };
const NAMED = { ...WORKS, full: "sh t/named.sh" };

for (const forge of ["github", "gitlab"] as const)
  for (const [label, caller, committed, base, landed, why] of [
    ["working commands from the caller", WORKS, undefined, PROJECT, true, /./],
    [
      "a caller's suite with no passing test",
      IDLE,
      undefined,
      PROJECT,
      false,
      /not one test passed/,
    ],
    [
      "a caller's tier with the same named failure at the base",
      NAMED,
      undefined,
      EDITED,
      false,
      /the caller's command/,
    ],
    ["that tier committed: excused, as today", undefined, NAMED, EDITED, true, /./],
  ] as [
    string,
    object | undefined,
    object | undefined,
    Record<string, string>,
    boolean,
    RegExp,
  ][]) {
    const rig = await landRig({
      forge,
      review: (ctx: HandlerCtx): Promise<Outcome> => reviewOutcome(ctx, depsWith({})),
      workJson: committed === undefined ? null : JSON.stringify({ version: 1, verify: committed }),
      base,
      ...(base === EDITED ? { change: { "tests/AC1.test.ts": "// frozen\n" } } : {}),
    });
    const scripted = rig.handlers as Record<string, unknown>;
    delete scripted.ready;
    // The production step.
    const own = withCallerCommands({ verify: (ctx) => verifyOutcome(ctx, verifyDeps()) });
    scripted.verify = own.verify;
    const r = await rig.drive({
      callerMerge: "allowed",
      ...(caller === undefined ? {} : { callerVerify: caller }),
    } as never);
    const f = rig.forge.read();
    const said = JSON.stringify(r.run.steps.map((s) => s.outcome?.reason ?? s.outcome?.message));
    assert(
      (r.state === "landed") === landed &&
        f.merged === landed &&
        r.code === (landed ? 0 : 10) &&
        why.test(said),
      `${forge}, ${label}: ${landed ? "lands" : "does not land"} (${r.code} ${walk(r.run)} ${said.slice(0, 900)})`,
    );
  }

// ── the same landing asked of the verb, from its options to its JSON ──────────────────────────────
// The run seam is the rig's: specify, build and challenge need a model that speaks their submit protocol.
for (const forge of ["github", "gitlab"] as const) {
  const rig = await landRig({
    forge,
    review: (ctx: HandlerCtx): Promise<Outcome> => reviewOutcome(ctx, depsWith({})),
    workJson: null,
    base: PROJECT,
  });
  const scripted = rig.handlers as Record<string, unknown>;
  for (const state of ["ready", "verify"]) delete scripted[state];
  const argv = [String(ISSUE), "--merge", "allowed", "--verify-full", WORKS.full, "--verify-test", WORKS.test];
  const more = ["--verify-roster", WORKS.roster, "--test-dir", WORKS.testDir, "--test-glob", WORKS.testGlob];
  const env = { PI_ENSEMBLE_LEAN_RUN: undefined, PI_ENSEMBLE_ROLE: undefined, PI_ENSEMBLE_SUBAGENT_MODE: undefined };
  const ctx = { repoRoot: rig.repoRoot, host: { sendUserMessage: () => undefined } } as never;
  const out = await withEnv(env, () =>
    runWorkLeanVerb([...argv, ...more], ctx, async (_root, _issue, opts) => {
      const result = await rig.drive({ callerMerge: opts?.callerMerge, callerVerify: opts?.callerVerify } as never);
      return { summary: "done", result };
    }),
  );
  const issue = (out.doc.issues as Record<string, unknown>[])[0] ?? {};
  assert(
    out.exitCode === 0 && out.doc.state === "landed" && rig.forge.read().merged && JSON.stringify(issue.callerCommands) === JSON.stringify({ used: ["--verify-full", "--verify-test", "--verify-roster", "--test-dir", "--test-glob"], ignored: [] }),
    `${forge}: the verb lands on the caller's commands and says whose they are (${out.exitCode} ${JSON.stringify(out.doc).slice(0, 700)})`,
  );
}

// ── the base probe itself, and what the direct gate tells the proof-fix loop ───────────────────────
{
  const rig = await landRig({
    forge: "github",
    review: async () => ({ kind: "done" }),
    workJson: null,
    base: PROJECT,
  });
  const at = { repoRoot: rig.repoRoot, baseSha: rig.baseSha };
  const probe = (cmd: string) =>
    probeTierAtBase({
      ...at,
      issue: ISSUE,
      cmd,
      timeoutMs: 60_000,
      exec: execp as never,
      frozen: {},
    });
  const scoped = <T>(fn: () => Promise<T>) => inCallerVerify({ ...at, caller: NAMED }, fn);
  assert(
    (await probe("sh t/named.sh")).status === "red",
    "control: outside such a run the base is red",
  );
  const mine = await scoped(() => probe("sh t/named.sh"));
  assert(
    mine.status === "unusable" && mine.stream === undefined,
    `the caller's tier: no colour and no text to compare (${JSON.stringify(mine)})`,
  );
  assert(
    (await scoped(() => probe("sh t/broken.sh /dev/null"))).status === "red",
    "another command in that run is read as before",
  );
  assert(
    (await inCallerVerify({ ...at, caller: WORKS }, () => probe("sh t/all.sh"))).status === "green",
    "a green base stays green",
  );
  const gate = await scoped(() =>
    directVerifyOutcome(
      {
        repoRoot: rig.repoRoot,
        issue: ISSUE,
        run: { branch: BRANCH, baseSha: rig.baseSha, deadlineMs: undefined },
        now: Date.now,
        reserveMs: 0,
      },
      { ...directVerifyDeps(), fetchIssueBody: async () => "" },
    ),
  );
  assert(
    gate.verdict === "unknown" &&
      gate.redAtHead === true &&
      /the caller's command/.test(gate.reason),
    `the direct gate: unknown, and marked red at the head (${JSON.stringify(gate)})`,
  );
}

cleanupRigs();
cleanupRoots();
process.exit(failures());
