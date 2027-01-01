#!/usr/bin/env bun
/**
 * lean: a whole run keeps to its own pull request when the forge lists another one on the same branch first.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { direct, seen } from "./lib/lean-ready-pr-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();

// ── a whole run over the forge's own command line, with another PR listed first on the same branch.
const OTHER = { number: 41, isCrossRepository: true, isDraft: false };
const NEVER = { PI_ENSEMBLE_LEAN_MERGE: "never" };
for (const [name, patch, env, autoMerge] of [
  ["no merge granted", {}, NEVER, false],
  ["no merge granted, an approval missing", { mergeStateStatus: "BLOCKED" }, NEVER, false],
  ["the merge granted", {}, {}, true],
] as [string, Record<string, unknown>, Record<string, string>, boolean][]) {
  const r = await direct({
    autoMerge,
    env,
    patch: {
      others: [{ ...OTHER }],
      row: patch,
      branchRow: { protected: true, protection: { required_status_checks: { contexts: ["ci"] } } },
      rules: [{ type: "pull_request" }],
    },
  });
  const touched = r.forge.calls.filter((c) => c[1] === "pr" && c[3] === "41");
  assert(
    String(r.got.issue.prUrl).endsWith("/pull/42") && touched.length === 0,
    `a whole run, ${name}: every step is about the run's own PR (${String(r.got.issue.prUrl)}; ${JSON.stringify(touched)}; ${seen(r)})`,
  );
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
