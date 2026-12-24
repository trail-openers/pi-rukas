#!/usr/bin/env bun
/**
 * test-lean-ready-pr-state — a PR the run marked ready is reported ready, and only then.
 *
 * The rows drive the production verb, engine, handlers and forge adapter over the fake forge CLIs: a
 * direct run (and one adopted run) whose certificate is clean, whose merge is left to a person. What the
 * run says (`prState`, `cap`, the handback comment) is held against what the forge holds. The rows after
 * them edit the saved log of such a run, one missing half of the evidence at a time.
 */
import { chmodSync, writeFileSync } from "node:fs";
import path from "node:path";
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import { neededFromLog } from "../src/lean/handback.ts";
import { type LeanRun, type Outcome, type Step, loadRun, saveRun } from "../src/lean/state.ts";
import { adoptRig } from "./lib/lean-adopt-fixture.ts";
import { GATE_WORK_JSON, ROW_RUNNER_SCRIPT } from "./lib/lean-adopt-land.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import type { FakeForgeState } from "./lib/lean-land-fake-forge.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { type Drive, cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();
const LAND = { PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" };
const DRAFT_WORDS = /stays a draft/;
const OTHER = "b".repeat(40);

/** A configured project: the roster's report names one passing test, and the full tier exits 0. */
const files = (autoMerge: boolean): Record<string, string> => ({
  ".pi/work.json": JSON.stringify({
    version: 1,
    autoMerge,
    verify: {
      test: "sh {file}",
      testDir: "tests",
      testGlob: "*.test.sh",
      roster: "sh roster.sh {report}",
      full: "true",
    },
  }),
  "roster.sh":
    'printf \'<testsuite><testcase classname="t" name="works"/></testsuite>\' > "$1"\n',
  "tests/base.test.sh": "exit 0\n",
});

interface Row {
  got: Drive;
  forge: FakeForgeState;
  repoRoot: string;
}
async function direct(
  o: {
    autoMerge?: boolean;
    env?: Record<string, string>;
    forge?: "gitlab";
    patch?: Partial<FakeForgeState>;
  } = {},
): Promise<Row> {
  const rig = await unpreparedRig({
    files: files(o.autoMerge === true),
    ...(o.forge === undefined ? {} : { forge: o.forge }),
  });
  if (o.patch !== undefined) rig.forge.patch(o.patch);
  const got = await rig.verb(["7", "--json"], { ...LAND, ...o.env });
  return { got, forge: rig.forge.read(), repoRoot: rig.repoRoot };
}
const seen = (r: Row): string =>
  JSON.stringify({
    walk: r.got.walk,
    prState: r.got.issue.prState,
    cap: r.got.issue.cap,
    code: r.got.code,
    draft: r.forge.draft,
    comment: r.forge.comments.at(-1),
  });

// ── the merge is a person's: exit 10, ready, awaiting-human-merge, and a comment that says the same.
let clean: Row | undefined;
for (const [name, opts, why] of [
  ["autoMerge false", {}, "autoMerge: false"],
  [
    "PI_ENSEMBLE_LEAN_MERGE=never",
    { autoMerge: true, env: { PI_ENSEMBLE_LEAN_MERGE: "never" } },
    "--merge never",
  ],
  ["autoMerge false, on GitLab", { forge: "gitlab" as const }, "autoMerge: false"],
] as [string, Parameters<typeof direct>[0], string][]) {
  const r = await direct(opts);
  clean ??= r;
  const comment = r.forge.comments.at(-1) ?? "";
  assert(
    /direct:delivered publish:ok review:done ci:green land:refused handback:done$/.test(r.got.walk) &&
      !r.forge.draft,
    `${name}: the direct route reached a refused land over a PR the forge holds ready (${seen(r)})`,
  );
  assert(
    r.got.code === 10 &&
      r.got.issue.prState === "ready" &&
      r.got.issue.cap === "awaiting-human-merge" &&
      r.got.issue.reviewComplete === true,
    `${name}: exit 10, prState ready, cap awaiting-human-merge (${seen(r)})`,
  );
  assert(
    comment.includes(why) && !DRAFT_WORDS.test(comment),
    `${name}: the comment names who merges and claims no draft (${comment})`,
  );
}

// ── a forge that will not say, or answers for another head, never yields ready; the run goes on.
for (const [name, patch] of [
  ["a read-back that fails", { viewFails: true }],
  ["no draft state in the read-back", { row: { isDraft: null } }],
  ["a read-back for a different head", { row: { headRefOid: OTHER } }],
  ["a PR that still reads as a draft", { row: { isDraft: true } }],
] as [string, Partial<FakeForgeState>][]) {
  const r = await direct({ patch });
  assert(
    /review:done ci:/.test(r.got.walk) &&
      r.got.code === 10 &&
      r.got.issue.prState === "draft" &&
      r.got.issue.cap === undefined &&
      DRAFT_WORDS.test(r.forge.comments.at(-1) ?? ""),
    `${name}: draft, no cap, and the comment says so (${seen(r)})`,
  );
}

// ── the forge no longer holds what `ci` judged when `land` asks: not a PR that only lacks a merge,
// granted or not.
for (const [name, late, why, autoMerge = true] of [
  ["a moved head", { headRefOid: OTHER }, /the PR head b{12} is not the verified head/],
  ["failing checks", { mergeStateStatus: "UNSTABLE", bucket: "fail" }, /checks failing: ci/],
  ["a conflict", { mergeStateStatus: "DIRTY" }, /DIRTY/],
  ["a draft", { mergeStateStatus: "DRAFT", isDraft: true }, /DRAFT/],
  ["a closed PR and no grant", { state: "CLOSED" }, /autoMerge: false.*CLOSED/, false],
] as [string, Record<string, unknown>, RegExp, boolean?][]) {
  const r = await direct({ autoMerge, patch: { late } });
  const comment = r.forge.comments.at(-1) ?? "";
  assert(
    /review:done ci:green land:refused handback:done$/.test(r.got.walk) &&
      r.got.code === 10 &&
      r.got.issue.prState === "draft" &&
      r.got.issue.cap === undefined &&
      r.got.issue.reviewComplete === undefined,
    `${name} at land: draft, no cap (${seen(r)})`,
  );
  assert(
    why.test(comment) && !DRAFT_WORDS.test(comment),
    `${name} at land: the comment gives land's own reason (${comment})`,
  );
}

// ── a mark the forge refuses is a named refusal at `review`, and nothing goes on to `ci`.
{
  const r = await direct({ patch: { draftFails: true } });
  const said = r.got.run.steps.find((s) => s.state === "review")?.outcome;
  assert(
    /could not mark the certified direct head's PR ready/.test(said?.message ?? said?.reason ?? "") &&
      !r.got.walk.includes("ci:") &&
      r.got.issue.prState === "draft",
    `a failed mark: refused by name before ci, draft (${seen(r)}; ${JSON.stringify(said)})`,
  );
}

// ── one half of the evidence taken from the clean run's own saved log.
if (clean === undefined) throw new Error("no clean run");
const { repoRoot } = clean;
const saved = clean.got.run;
const at = (state: Step["state"]): Step => {
  const step = saved.steps.find((s) => s.state === state);
  if (step === undefined) throw new Error(`the clean run has no ${state} step`);
  return step;
};
const answer = (steps: Step[]) => ({
  prState: leanIssueResult({ ...saved, steps }, 10, repoRoot).prState,
  draftSaid: DRAFT_WORDS.test(neededFromLog(steps)),
});
const swap = (state: Step["state"], over: Partial<Outcome>): Step[] =>
  saved.steps.map((s) =>
    s.state === state && s.outcome ? { ...s, outcome: { ...s.outcome, ...over } } : s,
  );
const work = saved.steps.filter((s) => s.state !== "handback");
const red = swap("ci", { kind: "red", reason: "the full tier failed" }).filter(
  (s) => s.state !== "land",
);

assert(
  JSON.stringify(answer(saved.steps)) === JSON.stringify({ prState: "ready", draftSaid: false }),
  `the loaded record answers as the live run did (${JSON.stringify(answer(saved.steps))})`,
);
for (const [name, steps, prState, draftSaid] of [
  ["land put the PR back to draft", swap("land", { draft: true }), "draft", true],
  // The PR is ready on the forge here, so the comment claims no draft.
  ["ci red", red, "draft", false],
  ["land died", [...work.slice(0, -1), { ...at("land"), outcome: undefined }], "draft", false],
  ["a republish after the review", [...work, { ...at("publish"), key: "7:publish:1" }], "draft", true],
  [
    "a republish that died",
    [...work, { key: "7:publish:1", state: "publish", startedAt: 9 }],
    "draft",
    true,
  ],
  ["stopped before ci", work.slice(0, work.indexOf(at("ci"))), "ready", false],
] as [string, Step[], string, boolean][]) {
  const got = answer(steps);
  assert(
    got.prState === prState && got.draftSaid === draftSaid,
    `${name}: prState ${prState}, comment ${draftSaid ? "says" : "does not say"} draft (${JSON.stringify(got)}; ${neededFromLog(steps)})`,
  );
}
assert(
  neededFromLog(red) === "the full tier failed",
  "ci red after a ready mark: the comment names the red",
);
assert(
  /marked ready/.test(neededFromLog(work.slice(0, work.indexOf(at("ci"))))),
  "stopped before ci: the comment says the PR is marked ready",
);

// ── the loader keeps the record, and refuses a malformed or misplaced one.
const readBack = at("review").outcome?.prReadBack;
assert(
  readBack?.draft === false && readBack.head === at("publish").outcome?.publishedHead,
  `the review step holds what the forge answered, and for which head (${JSON.stringify(readBack)})`,
);
const reload = (steps: Step[]): LeanRun | string => {
  try {
    saveRun(repoRoot, { ...saved, steps });
    return loadRun(repoRoot, 7) as LeanRun;
  } catch (err) {
    return (err as Error).message;
  }
};
const kept = reload(saved.steps);
assert(
  typeof kept !== "string" &&
    JSON.stringify(kept.steps.find((s) => s.state === "review")?.outcome?.prReadBack) ===
      JSON.stringify(readBack),
  `a saved and reloaded run keeps the record (${typeof kept === "string" ? kept : "loaded"})`,
);
assert(
  typeof kept !== "string" && answer(kept.steps).prState === "ready",
  "a saved and reloaded run still answers ready",
);
for (const [name, state, value] of [
  ["a short head", "review", { head: "abc123", draft: false }],
  ["no head", "review", { draft: false }],
  ["a draft that is not a boolean", "review", { head: OTHER, draft: "false" }],
  ["a bare boolean", "review", false],
  ["the record on a ci step", "ci", readBack],
  ["the record on a publish step", "publish", readBack],
] as [string, Step["state"], unknown][]) {
  const got = reload(swap(state, { prReadBack: value } as Partial<Outcome>));
  assert(
    typeof got === "string" && got.includes("prReadBack"),
    `${name} is refused by name (${typeof got === "string" ? got : "loaded"})`,
  );
}
for (const [name, state, value] of [
  ["a mark that is not true", "land", "yes"],
  ["the mark on a ci step", "ci", true],
] as [string, Step["state"], unknown][]) {
  const got = reload(swap(state, { personMerges: value } as Partial<Outcome>));
  assert(
    typeof got === "string" && got.includes("personMerges"),
    `${name} is refused by name (${typeof got === "string" ? got : "loaded"})`,
  );
}

// ── an adopted head is marked ready by the same review, and reads the same. Last: its rig leaves its own stub `pi` cached.
{
  const rig = await adoptRig({
    workJson: GATE_WORK_JSON,
    baseFiles: {
      "tests/test_base.py": "def test_base():\n    assert True\n",
      "tests/test_retry.py": "def test_retry():\n    assert True\n",
    },
  });
  const runner = path.join(path.dirname(rig.piStub), "lean-row-runner");
  writeFileSync(runner, ROW_RUNNER_SCRIPT);
  chmodSync(runner, 0o755);
  const got = await rig.verb(["7", "--adopt", rig.adoptedHead], {
    ...LAND,
    PI_ENSEMBLE_LEAN_MERGE: "never",
  });
  const report = got.run?.steps.at(-1)?.outcome?.report ?? "";
  assert(
    !rig.forge.read().draft &&
      got.issue.prState === "ready" &&
      got.issue.cap === "awaiting-human-merge" &&
      !DRAFT_WORDS.test(report),
    `an adopted head: ready, awaiting-human-merge (${got.walk}; ${JSON.stringify(got.issue.prState)}; ${report})`,
  );
  rig.dispose();
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
