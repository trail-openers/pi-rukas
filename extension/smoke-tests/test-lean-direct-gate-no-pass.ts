#!/usr/bin/env bun
/**
 * The direct gate over a project roster in which no test passed at head (Refs #2676).
 *
 * A roster whose every head test failed proves nothing about the head, even when the base failed the
 * same tests and every failure is excused as pre-existing: such a gate is `unknown`, with a reason that
 * names the empty roster, never `green`. A roster with one passing test stays as it was. The roster is
 * scripted (`buildProjectRoster` is mocked); the worktree, the tiers and their base probe are real.
 */
import { mock } from "bun:test";
import { renderPiSpec } from "../src/lean/spec.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import type { ProjectRosterOutcome } from "../src/lean/verify-roster.ts";
import { defaultSpec } from "./lib/lean-publish-fixture.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

let scripted: ProjectRosterOutcome = { status: "none", reason: "unset" };
const realRoster = await import("../src/lean/verify-roster.ts");
mock.module(new URL("../src/lean/verify-roster.ts", import.meta.url).href, () => ({
  ...realRoster,
  buildProjectRoster: async () => scripted,
}));
const { directVerifyOutcome } = await import("../src/lean-direct-verify.ts");
const { execp } = await import("../src/exec.ts");

const { dir, cleanup } = tempGitRepo("gate-no-pass");
const base = worktreeCommit(dir, { README: "x\n" });
const branch = "lean/issue-7";
await execp("git", {
  argv: ["worktree", "add", "-q", "-b", branch, specifyWorktreePath(dir, 7), base],
  cwd: dir,
});
const body = renderPiSpec(defaultSpec());

/** The gate over the scripted roster, with `fast` as the only tier. */
const gate = (roster: ProjectRosterOutcome, fast = "true") => {
  scripted = roster;
  return directVerifyOutcome(
    {
      repoRoot: dir,
      issue: 7,
      run: { branch, baseSha: base, deadlineMs: undefined },
      now: Date.now,
      reserveMs: 0,
    },
    {
      exec: ((cmd: string, o: Record<string, unknown>) => execp(cmd, o ?? {})) as never,
      loadConfig: async () =>
        ({
          version: 1,
          autoMerge: false,
          budgets: {},
          verify: { fast, test: "sh {file}" },
        }) as never,
      fetchIssueBody: async () => body,
    },
  );
};
const names = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `t${String(i + from)}`);
const record = (passed: string[], failed: string[]) => ({
  baseSha: base,
  files: ["tests/a.py"],
  passed,
  failed,
  baseFailed: failed,
  total: passed.length + failed.length,
  baseTotal: passed.length + failed.length,
  ...(failed.length === 0 ? { baseSkipped: true, baseTotal: 0, baseFailed: [] } : {}),
});
const NAMES_IT = /not one test of the project roster passed at head/;

// The stored run's shape: 32 of 32 red at head, all 32 red at the base too.
{
  const v = await gate({ status: "roster", record: record([], names(32)) });
  assert(
    v.verdict === "unknown",
    `(32/32 red at both) the verdict is unknown (got ${v.verdict}: ${v.reason})`,
  );
  assert(
    NAMES_IT.test(v.reason),
    `(32/32 red at both) the reason names the roster no test passed (${v.reason})`,
  );
  assert(v.projectRoster?.total === 32, "(32/32 red at both) the roster is still recorded");
  assert(
    v.redAtHead === undefined,
    "(32/32 red at both) it is not a red at head the fix loop must reject",
  );
}
// One passing test, the rest red at both: as today, green.
{
  const v = await gate({ status: "roster", record: record(["t0"], names(31, 1)) });
  assert(
    v.verdict === "green",
    `(1 passing) the verdict stays green (got ${v.verdict}: ${v.reason})`,
  );
}
// A roster that ran nothing: total 0 is no roster.
{
  const v = await gate({ status: "roster", record: { ...record([], []), total: 0 } });
  assert(
    v.verdict === "unknown" && NAMES_IT.test(v.reason),
    `(total 0) unknown with the cause (${v.verdict}: ${v.reason})`,
  );
}
// A roster that did not run.
{
  const v = await gate({ status: "none", reason: "at head: the runner never started" });
  assert(
    v.verdict === "unknown" && /never started/.test(v.reason),
    `(not run) unknown (${v.verdict}: ${v.reason})`,
  );
}
// A tier red at the head and at the base: excused, so beside an empty roster nothing passed at all.
{
  const v = await gate({ status: "roster", record: record([], names(3)) }, "false");
  assert(
    v.verdict === "unknown" && NAMES_IT.test(v.reason),
    `(tier red at both, empty roster) unknown (${v.verdict}: ${v.reason})`,
  );
  const n = await gate({ status: "none", reason: "no roster" }, "false");
  assert(
    n.verdict === "unknown",
    `(tier red at both, no roster) unknown (${n.verdict}: ${n.reason})`,
  );
  const one = await gate({ status: "roster", record: record(["t0"], names(3, 1)) }, "false");
  assert(
    one.verdict === "green",
    `(tier red at both, 1 passing) green as today (${one.verdict}: ${one.reason})`,
  );
}

// The fix loop compares two no-pass readings: one more failing test is not another reason, and an added
// tier failure the roster's ids cannot see rejects the round.
{
  const { gateProblem } = await import("../src/lean-direct-proof-fix-gate.ts");
  const before = await gate({ status: "roster", record: record([], names(32)) });
  const after = await gate({ status: "roster", record: record([], names(33)) });
  assert(
    gateProblem(before, after) === undefined,
    `(fix loop, no ids) 33 failing after 32 is the same reason (${gateProblem(before, after) ?? "ok"})`,
  );
  const ids = (n: number) => ({ failed: names(n), criteria: [] });
  const was = { ...before, ids: ids(32) };
  assert(
    gateProblem(was, { ...before, ids: ids(32) }) === undefined,
    "(fix loop, ids) the same no-pass reading is accepted",
  );
  const tier = {
    ...before,
    reason: `${before.reason} | verify.fast: killed after 60 s`,
    ids: ids(32),
  };
  assert(
    /for another reason than its roster's/.test(gateProblem(was, tier) ?? ""),
    `(fix loop, ids) an added tier failure rejects the round (${gateProblem(was, tier) ?? "accepted"})`,
  );
}

cleanup();
process.exit(exit);
