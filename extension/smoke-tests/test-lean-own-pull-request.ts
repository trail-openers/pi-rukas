#!/usr/bin/env bun
/**
 * lean: which pull request is the run's own, step by step.
 *
 * It is the one on the run's branch in this repository, and against the run's base when one was given; after
 * `publish` it is the one that step recorded. The rows put another PR on the list before the run's own. The
 * whole runs are in `test-lean-own-pull-request-run.ts` and `test-lean-own-pull-request-source.ts`.
 */
import type { NormalizedPullRequest } from "../src/forge-types.ts";
import { continuePrAdopt } from "../src/lean/continue-pr.ts";
import type { ContinuePrDeps } from "../src/lean/continue-pr.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs, landRig } from "./lib/lean-land-review-rig.ts";
import { fakeForge, fakePr } from "./lib/lean-publish-forge.ts";
import { ROOTS, originHead, runPublish } from "./lib/lean-publish-fixture.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const URL_41 = "https://forge.example/pull/41";
const listed = (issue: number, over: Partial<NormalizedPullRequest>): NormalizedPullRequest => ({
  ...fakePr(41, URL_41, `lean/issue-${String(issue)}`, false),
  ...over,
});

// ── publish: a row that is not the run's own is passed over.
for (const [issue, name, over, stackOn] of [
  [931, "a PR from another repository", { crossRepository: true }, undefined],
  [932, "a PR against another base", { baseRefName: "other" }, "main"],
] as [number, string, Partial<NormalizedPullRequest>, string | undefined][]) {
  const r = await runPublish({
    issue,
    noPush: true,
    openPrs: [listed(issue, over)],
    ...(stackOn === undefined ? {} : { stackOn }),
  });
  assert(
    r.outcome?.prUrl === "https://forge.example/pull/77" &&
      r.forge.prCreateCalls.length === 1 &&
      !r.forge.prDraftCalls.includes(41),
    `${name}: the run opens its own and leaves that one alone (${r.outcome?.prUrl}; ${r.threw?.message})`,
  );
}
{
  const r = await runPublish({
    issue: 933,
    noPush: true,
    openPrs: [listed(933, { crossRepository: true }), { ...listed(933, {}), number: 42, url: "https://forge.example/pull/42" }],
  });
  assert(
    r.outcome?.prUrl === "https://forge.example/pull/42" && r.forge.prCreateCalls.length === 0,
    `the run's own PR is reused behind another one (${r.outcome?.prUrl}; ${r.threw?.message})`,
  );
}
{
  const others = [41, 43].map((n) => ({ ...listed(935, { crossRepository: true }), number: n }));
  const r = await runPublish({ issue: 935, noPush: true, openPrs: others });
  assert(
    r.outcome?.prUrl === "https://forge.example/pull/77" && r.forge.prDraftCalls.length === 0,
    `two from another repository do not stop the first push (${r.outcome?.prUrl}; ${r.threw?.message})`,
  );
}
{
  const r = await runPublish({
    issue: 934,
    noPush: true,
    openPrs: [listed(934, { crossRepository: undefined })],
  });
  assert(
    /did not say which repository PR #41 is from/.test(r.threw?.message ?? "") &&
      r.forge.prCreateCalls.length === 0 &&
      r.forge.prDraftCalls.length === 0,
    `a forge that does not say: refused, and nothing is opened (${r.outcome?.prUrl}; ${r.threw?.message})`,
  );
}

// ── --continue-pr: the same rule.
for (const [name, crossRepository, why] of [
  ["a PR from another repository", true, /has no open pull request on lean\/issue-7/],
  ["a forge that does not say", undefined, /did not say which repository PR #41 is from/],
] as [string, boolean | undefined, RegExp][]) {
  const git: string[] = [];
  const f = fakeForge({ prs: [listed(7, { crossRepository })] });
  const deps = {
    forge: async () => f,
    exec: async (_cmd: string, o?: { argv?: string[] }) => {
      git.push((o?.argv ?? []).join(" "));
      return { stdout: "" };
    },
    now: () => 0,
  } as unknown as ContinuePrDeps;
  const said = await continuePrAdopt("/r", 7, deps).then(
    (r) => (r.ok ? "adopted" : r.message),
    (err: unknown) => (err as Error).message,
  );
  assert(why.test(said) && git.length === 0, `--continue-pr, ${name}: not adopted (${said})`);
}

// ── a full list may leave out the run's own PR: no push over another head, and a first push still goes.
const page = (issue: number, n: number): NormalizedPullRequest[] =>
  Array.from({ length: n }, (_, i) => ({
    ...listed(issue, { crossRepository: true }),
    number: 1000 + i,
    url: `https://forge.example/pull/${String(1000 + i)}`,
  }));
for (const [issue, name, over] of [
  [936, "the head this run published", { originStale: "own-publish", priorPublish: { prUrl: URL_41 } }],
  [937, "a head no record names", { originStale: true }],
] as [number, string, Partial<Parameters<typeof runPublish>[0]>][]) {
  const r = await runPublish({ issue, openPrs: page(issue, 100), ...over });
  const held = originHead(r.origin, `lean/issue-${String(issue)}`);
  assert(
    /as many as one list holds.*close those nobody needs/.test(r.threw?.message ?? "") &&
      held !== r.head &&
      r.forge.prCreateCalls.length === 0,
    `a full list over ${name}: refused before the push (${r.threw?.message}; pushed ${String(held === r.head)})`,
  );
}
{
  const r = await runPublish({ issue: 938, noPush: true, openPrs: page(938, 100) });
  assert(
    r.outcome?.prUrl === "https://forge.example/pull/77",
    `a full list before the first push: the run opens its own (${r.outcome?.prUrl}; ${r.threw?.message})`,
  );
}
{
  const r = await runPublish({
    issue: 939,
    openPrs: [...page(939, 98), listed(939, {})],
    originStale: "own-publish",
    priorPublish: { prUrl: URL_41 },
  });
  assert(
    r.outcome?.prUrl === URL_41,
    `a list that is not full: the run's own is found behind the others (${r.outcome?.prUrl}; ${r.threw?.message})`,
  );
}

// ── a PR left to a person: a target other than the run's base is named, and the run's own base is not.
const NAMED = /it targets (\w+), and this run's (mainline|base) is (\w+)/;
for (const [name, callerBase, target, callerMerge, blocked, want] of [
  ["a run without a base of its own", undefined, "feature", "never", false, "feature mainline main"],
  ["a run started with that base", "feature", "feature", "never", false, ""],
  ["a run with a base, its PR moved to the mainline", "feature", "main", "never", false, "main base feature"],
  ["the same, an approval missing", "feature", "main", "never", true, "main base feature"],
  ["the same, the merge granted", "feature", "main", "allowed", false, "main base feature"],
  ["the same, granted and an approval missing", "feature", "main", "allowed", true, "main base feature"],
  ["no base, granted and an approval missing", undefined, "feature", "allowed", true, "feature mainline main"],
] as [string, string | undefined, string, "never" | "allowed", boolean, string][]) {
  const rig = await landRig({ forge: "github" });
  rig.forge.patch({
    row: { baseRefName: target, ...(blocked ? { mergeStateStatus: "BLOCKED" } : {}) },
    branchRow: { protected: true, protection: { required_status_checks: { contexts: ["ci"] } } },
    rules: [{ type: "pull_request" }],
  });
  const out = await rig.land({ callerMerge, ...(callerBase === undefined ? {} : { callerBase }) });
  const said = (NAMED.exec(out.reason ?? "") ?? []).slice(1).join(" ");
  assert(
    out.personMerges === true && !rig.forge.read().merged && said === want,
    `${name}: left to a person, ${want === "" ? "nothing is said of the target" : "the target is named"} (${out.reason})`,
  );
}

{
  const rig = await landRig({ forge: "github" });
  const changedPaths = async () => ({ ok: false as const, unreadable: "the fetch was refused" });
  const out = await rig.land({ callerMerge: "allowed", callerBase: "feature", deps: { changedPaths } });
  assert(
    out.personMerges === true &&
      !rig.forge.read().merged &&
      (NAMED.exec(out.reason ?? "") ?? []).slice(1).join(" ") === "main base feature",
    `another target, and paths nobody could read: held, and the target is named (${out.reason})`,
  );
}

const { rmSync } = await import("node:fs");
for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
cleanupRigs();
cleanupRoots();
process.exit(failures());
