#!/usr/bin/env bun
/** The late-BLOCKED rows, split from `test-lean-blocked-pr-state.ts` for the per-file time ceiling. */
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
const merges = (r: Awaited<ReturnType<typeof direct>>): number =>
  r.forge.calls.filter((c) => c[1] === "pr" && c[2] === "merge").length;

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
