#!/usr/bin/env bun
/** Missing-check and base-conflict endings, split for the per-file time ceiling. */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { direct, seen } from "./lib/lean-ready-pr-rig.ts";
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

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
