#!/usr/bin/env bun
/** The direct gate passes its head to the base probe and does not call an empty base green. */
import { mock } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { inCallerVerify } from "../src/lean-caller-verify.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import type { ProjectRosterOutcome } from "../src/lean/verify-roster.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { defaultSpec } from "./lib/lean-publish-fixture.ts";
import {
  tempGitRepo,
  worktreeCommit,
} from "./lib/lean-spec-intake-fixtures.ts";
import { ROOTS, outsideDir } from "./lib/lean-specify-fixture.ts";

const realRoster = await import("../src/lean/verify-roster.ts");
let rosterOutcome: ProjectRosterOutcome = { status: "none", reason: "unset" };
mock.module(new URL("../src/lean/verify-roster.ts", import.meta.url).href, () => ({
  ...realRoster,
  buildProjectRoster: async () => rosterOutcome,
}));
const { directVerifyOutcome } = await import("../src/lean-direct-verify.ts");
const { assert, failures } = makeAssert();
const ISSUE = 3293;
const branch = `lean/issue-${ISSUE}`;

async function fixture(tier: string) {
  const repo = tempGitRepo(`direct-baseline-context-${ISSUE}`);
  const baseSha = worktreeCommit(repo.dir, {
    ".gitignore": ".worktrees/\n",
    "tier.sh": tier,
  });
  const wt = specifyWorktreePath(repo.dir, ISSUE);
  await execp("git", {
    argv: ["worktree", "add", "-q", "-b", branch, wt, baseSha],
    cwd: repo.dir,
  });
  const headSha = worktreeCommit(wt, { "change.txt": "head\n" });
  return { ...repo, wt, baseSha, headSha };
}

async function gate(
  f: Awaited<ReturnType<typeof fixture>>,
  tier: "fast" | "full" = "fast",
) {
  rosterOutcome = {
    status: "roster",
    record: {
      baseSha: f.baseSha,
      files: ["tests/test_a.py"],
      passed: ["tests/test_a.py::test_old"],
      failed: [],
      baseFailed: [],
      total: 1,
      baseTotal: 1,
    },
  };
  return await withEnv({ PI_RUKAS_BASELINE_HEAD_SHA: undefined }, () =>
    directVerifyOutcome(
      {
        repoRoot: f.dir,
        issue: ISSUE,
        run: { branch, baseSha: f.baseSha, deadlineMs: undefined },
        now: Date.now,
        reserveMs: 0,
      },
      {
        exec: ((cmd: string, opts: Record<string, unknown> = {}) => execp(cmd, opts)) as never,
        timeoutMs: 5_000,
        loadConfig: async () =>
          ({
            version: 1,
            autoMerge: false,
            budgets: {},
            verify: {
              ...(tier === "fast" ? { fast: "sh tier.sh" } : { full: "sh tier.sh" }),
              test: "sh {file}",
            },
          }) as never,
        fetchIssueBody: async () => renderPiSpec(defaultSpec()),
      },
    ),
  );
}

// A failure printed by both commits is pre-existing, and the base probe still gets the head SHA.
{
  const marks = outsideDir();
  const log = path.join(marks, "head.sha");
  const f = await fixture(`#!/bin/sh
if [ -n "$PI_RUKAS_BASELINE_HEAD_SHA" ]; then
  printf '%s\\n' "$PI_RUKAS_BASELINE_HEAD_SHA" > ${JSON.stringify(log)}
fi
echo "FAILED tests/test_a.py::test_old - boom" >&2
exit 1
`);
  try {
    const result = await gate(f);
    assert(
      result.verdict === "green" && result.tierRed === undefined,
      `(pre-existing) the same failure at head and base is not attributed to the change (${result.verdict}: ${result.reason})`,
    );
    assert(
      readFileSync(log, "utf8").trim() === f.headSha,
      "(environment) the direct gate gives the base probe its head commit",
    );
  } finally {
    f.cleanup();
  }
}

// A base runner that selects nothing leaves the head red unjudged, with the reason in the gate output.
{
  const f = await fixture(`#!/bin/sh
if [ -n "$PI_RUKAS_BASELINE_HEAD_SHA" ]; then
  echo "no tests selected"
  exit 0
fi
echo "FAILED tests/test_a.py::test_new - boom" >&2
exit 1
`);
  try {
    const result = await gate(f);
    assert(
      result.verdict === "unknown" && /base probe: .*no tests selected/.test(result.reason),
      `(empty) the gate says the base selected no tests instead of calling it green (${result.verdict}: ${result.reason})`,
    );
  } finally {
    f.cleanup();
  }
}

// A caller-supplied full tier keeps the specific empty-selection reason too.
{
  const f = await fixture(`#!/bin/sh
if [ -n "$PI_RUKAS_BASELINE_HEAD_SHA" ]; then
  echo "no tests selected"
  exit 0
fi
echo "FAILED tests/test_a.py::test_new - boom" >&2
exit 1
`);
  try {
    const result = await inCallerVerify(
      { repoRoot: f.dir, baseSha: f.baseSha, caller: { full: "sh tier.sh" } },
      () => gate(f, "full"),
    );
    assert(
      result.verdict === "unknown" && /no tests selected/.test(result.reason),
      `(caller) the caller-command wrapper does not hide the empty-selection reason (${result.verdict}: ${result.reason})`,
    );
  } finally {
    f.cleanup();
  }
}

for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
process.exit(failures());
