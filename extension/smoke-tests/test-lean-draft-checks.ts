#!/usr/bin/env bun
/**
 * The checks of an unprepared run's draft (`withDraftChecks` in `lean/ci.ts`), as the ready verdict's `ci`.
 *
 * The record is a real one: the verb drives an unprepared run to its end, and each row asks for its checks
 * again with a scripted forge and a clock that only `sleep` moves. No row waits in real time.
 */
import { readyOf } from "../src/lean-ready-verdict.ts";
import type { CiDeps } from "../src/lean/ci-deps.ts";
import { CI_POLL_MS, CI_REGISTER_GRACE_MS } from "../src/lean/ci-poll.ts";
import { withDraftChecks } from "../src/lean/ci.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { handoffAllowanceMs } from "../src/lean/deadline.ts";
import type { LeanRun, Outcome } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";
import { DRAFT } from "./lib/lean-unprepared-text.ts";

const { assert, failures } = makeAssert();
const said = (v: unknown): string => JSON.stringify(v);
const pytest =
  '#!/bin/sh\nfor a in "$@"; do case "$a" in --junitxml=*) printf \'<testsuite><testcase classname="test_a" name="test_a"/></testsuite>\' > "${a#--junitxml=}";; esac; done\n';
const rig = await unpreparedRig({
  files: { "pytest.ini": "", "test_a.py": "def test_a():\n    pass\n" },
  edits: false,
  also: { "a.py": "x = 1\n" },
  pytest,
});
const real = await rig.verb(DRAFT);
const forge = rig.forge.read();
assert(readyOf(real.run).verdict === "yes", `the whole run: yes (${real.walk} ${said(readyOf(real.run))})`);
assert(
  real.code === 10 && forge.draft && !forge.merged && !forge.calls.some((c) => /^(ready|merge|update)$/.test(c[2] ?? "")),
  `and it ends as it did: exit 10, the PR a draft, never marked or merged (${String(real.code)})`,
);

const step = real.run.steps.find((s) => s.state === "review");
const { ciRead: _, ...review } = step?.outcome as Outcome;
const before = real.run.steps.filter((s) => s.state !== "review" && s.state !== "handback");
const HEAD = review.readyFacts?.head ?? "";
type Rows = { name: string; bucket: string }[];
const row = (bucket: string, name = "unit"): Rows[number] => ({ name, bucket });

/** One forge answer per poll, the last repeating. `verdict` is the run's, with that answer on its record. */
async function ask(
  polls: { rows: Rows; head?: string; status?: string; base?: string }[],
  o: { review?: Outcome; deadline?: number; run?: Partial<LeanRun> } = {},
) {
  let clock = 0;
  let views = 0;
  const cmds: string[] = [];
  const poll = () => polls[Math.min(views, polls.length) - 1] as (typeof polls)[number];
  const deps = {
    loadConfig: async () => defaultConfig(),
    now: () => clock,
    sleep: async (ms: number) => void (clock += ms),
    forge: async () => ({ forge: "github" }),
    exec: async (cmd: string) => {
      cmds.push(cmd);
      if (cmd.startsWith("gh pr checks")) return { stdout: said(poll().rows) };
      views++;
      const { head = HEAD, status = "DRAFT", base = "main" } = poll();
      return { stdout: said({ state: "OPEN", mergeStateStatus: status, headRefOid: head, baseRefName: base }) };
    },
  } as unknown as CiDeps;
  const run = { ...real.run, deadlineMs: o.deadline, ...o.run, steps: before };
  const ctx = { repoRoot: rig.repoRoot, issue: 7, run, steps: before, stepKey: "7:review:1", now: () => clock };
  const outcome = await withDraftChecks(ctx as never, o.review ?? review, deps);
  const reviewed = { key: "7:review:1", state: "review" as const, startedAt: 0, outcome };
  const verdict = readyOf({ ...run, steps: [...before, reviewed] }, HEAD);
  return { verdict, ci: verdict.reasons.find((r) => r.part === "ci"), waited: clock, cmds, outcome };
}

const LIMIT = (defaultConfig().budgets?.ci?.minutes ?? 0) * 60_000;
for (const [label, polls, state, why, waited] of [
  ["green", [{ rows: [row("pass"), row("skipping", "docs")] }], "yes", /checks passed; skipped or neutral: docs$/, CI_REGISTER_GRACE_MS],
  ["pending, then green", [{ rows: [row("pending")] }, { rows: [row("pending")] }, { rows: [row("pending")] }, { rows: [row("pass")] }], "yes", /checks passed$/, 3 * CI_POLL_MS],
  ["a check that registers late", [{ rows: [row("pass", "lint")] }, { rows: [row("pass", "lint"), row("pass")] }], "yes", /checks passed$/, CI_POLL_MS + CI_REGISTER_GRACE_MS],
  ["a check that registers late and fails", [{ rows: [row("pass", "lint")] }, { rows: [row("pass", "lint"), row("fail")] }], "no", /not passing: unit$/, CI_POLL_MS],
  ["failing", [{ rows: [row("pass", "lint"), row("fail")] }], "no", /not passing: unit$/, 0],
  ["cancelled", [{ rows: [row("pass", "lint"), row("cancel")] }], "could-not-verify", /not passing: unit$/, 0],
  ["skipped only", [{ rows: [row("skipping")] }], "could-not-verify", /no check finished successfully; skipped or neutral: unit$/, CI_REGISTER_GRACE_MS],
  ["pending until the limit", [{ rows: [row("pass", "lint"), row("pending")] }], "could-not-verify", /still pending after 30 min: unit/, LIMIT],
  ["no checks", [{ rows: [] }], "could-not-verify", /^the project ran no checks on this head$/, CI_REGISTER_GRACE_MS],
  ["a new head pushed while waiting", [{ rows: [row("pending")] }, { rows: [row("pass")], head: "b".repeat(40) }], "could-not-verify", /is not the verified head/, CI_POLL_MS],
  ["a PR into another branch", [{ rows: [row("pass")], base: "release" }], "could-not-verify", /not into the mainline/, CI_REGISTER_GRACE_MS],
  ["a conflict", [{ rows: [row("pass")], status: "DIRTY" }], "could-not-verify", /DIRTY/, CI_REGISTER_GRACE_MS],
] as [string, Parameters<typeof ask>[0], string, RegExp, number][]) {
  const r = await ask(polls);
  assert(
    r.ci?.state === state && why.test(r.ci.why) && r.verdict.verdict === state && r.waited === waited,
    `${label}: ${state} after ${String(waited / 60_000)} min (${said(r.ci)} ${String(r.waited / 60_000)})`,
  );
  assert(r.cmds.every((c) => /^gh pr (view|checks) /.test(c)), `${label}: the PR is only read (${r.cmds.join(" | ").slice(0, 200)})`);
}
{
  const r = await ask([{ rows: [row("pending")] }], { deadline: handoffAllowanceMs() + 3 * CI_POLL_MS });
  assert(
    r.ci?.state === "could-not-verify" && /cycle deadline/.test(r.ci.why) && r.waited === 3 * CI_POLL_MS,
    `the run's deadline ends the wait (${said(r.ci)} ${String(r.waited / 60_000)})`,
  );
}
for (const [label, facts] of [
  ["the review holds a finding", { held: ["x"] }],
  ["a finding was not judged", { unjudged: 1 }],
] as const) {
  const r = await ask([{ rows: [row("pending")] }], {
    review: { ...review, readyFacts: { ...review.readyFacts, ...facts } } as Outcome,
  });
  assert(r.cmds.length === 0 && r.waited === 0 && r.outcome.ciRead === undefined, `${label}: nothing is read or waited for (${said(r.ci)})`);
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
