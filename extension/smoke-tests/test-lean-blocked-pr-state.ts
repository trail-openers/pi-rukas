#!/usr/bin/env bun
/**
 * test-lean-blocked-pr-state — a certified run whose PR waits only for what a person gives, such as an
 * approval, ends `awaiting-human-merge` over a PR reported ready, and nothing ever merges a BLOCKED PR.
 *
 * The rows drive the production verb, engine, handlers and forge adapter over the fake forge CLIs. Which
 * missing evidence keeps BLOCKED a red is in `test-lean-ci-blocked.ts`; here one such row shows the ending.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { OTHER, direct, seen } from "./lib/lean-ready-pr-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();

const requires = (...contexts: string[]) => ({
  branchRow: {
    protected: true,
    protection: { enabled: true, required_status_checks: { contexts } },
  },
  rules: [{ type: "pull_request" }],
});
const BLOCKED = { mergeStateStatus: "BLOCKED" };
const NEVER = { PI_ENSEMBLE_LEAN_MERGE: "never" };
const merges = (r: Awaited<ReturnType<typeof direct>>): number =>
  r.forge.calls.filter((c) => c[1] === "pr" && c[2] === "merge").length;

// ── every check passed and the forge still blocks: a person's, with the merge granted or not.
for (const [name, env] of [
  ["PI_ENSEMBLE_LEAN_MERGE=never", NEVER],
  ["the merge granted", {}],
] as [string, Record<string, string>][]) {
  const r = await direct({ autoMerge: true, env, patch: { row: BLOCKED, ...requires("ci") } });
  const failure = r.got.issue.failure as { kind?: string; message?: string } | undefined;
  const words = /the forge still asks for something.*BLOCKED/;
  assert(
    /ci:green land:refused handback:done$/.test(r.got.walk) &&
      r.got.code === 10 &&
      r.got.issue.prState === "ready" &&
      r.got.issue.cap === "awaiting-human-merge" &&
      !r.forge.draft,
    `${name}: exit 10, prState ready, cap awaiting-human-merge (${seen(r)})`,
  );
  assert(merges(r) === 0 && !r.forge.merged, `${name}: no merge was asked of the forge`);
  assert(
    failure?.kind !== "verify" &&
      words.test(failure?.message ?? "") &&
      words.test(r.forge.comments.at(-1) ?? ""),
    `${name}: the result and the comment say what is left (${JSON.stringify(failure)})`,
  );
}

// ── a required check that never reported: still the run's failure.
{
  const r = await direct({ env: NEVER, patch: { row: BLOCKED, ...requires("ci", "scan") } });
  assert(
    /ci:red handback:done$/.test(r.got.walk) &&
      r.got.issue.cap === undefined &&
      /required checks not reported: scan/.test(r.forge.comments.at(-1) ?? ""),
    `a missing required check: ci red, no cap, and it is named (${seen(r)})`,
  );
}

// ── a base conflict keeps the finished work's restart path in the outcome.
{
  const base = "d".repeat(40);
  const r = await direct({
    patch: {
      row: { mergeable: "CONFLICTING" },
      baseHead: base,
      checks: [],
    },
  });
  const reason = r.got.run.result?.reason ?? "";
  assert(
    /ci:red handback:done$/.test(r.got.walk) &&
      reason.includes("conflicts with its base") &&
      reason.includes(base) &&
      /restart.*new base.*without manual intervention/.test(reason),
    `a base conflict: the terminal outcome names the base and restart (${reason})`,
  );
  const failure = r.got.issue.failure as { message?: string } | undefined;
  assert(
    (failure?.message ?? "").includes(base) &&
      /restart.*new base.*without manual intervention/.test(failure?.message ?? "") &&
      (r.forge.comments.at(-1) ?? "").includes(base),
    `a base conflict: the host outcome and handback carry the restart path (${JSON.stringify(r.got.issue)})`,
  );
}

// ── BLOCKED first seen by `land`, where the PR is no longer what `ci` judged.
for (const [name, late, why] of [
  ["a check running again", { ...BLOCKED, bucket: "pending" }, /still pending.*ci/],
  ["a moved head", { ...BLOCKED, headRefOid: OTHER }, /is not the verified head/],
] as [string, Record<string, unknown>, RegExp][]) {
  const r = await direct({ autoMerge: true, patch: { late, ...requires("ci") } });
  assert(
    /ci:green land:refused handback:done$/.test(r.got.walk) &&
      r.got.issue.prState === "draft" &&
      r.got.issue.cap === undefined &&
      merges(r) === 0 &&
      why.test(r.forge.comments.at(-1) ?? ""),
    `${name} at land: no cap and no merge (${seen(r)})`,
  );
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
