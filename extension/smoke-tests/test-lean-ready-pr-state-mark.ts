#!/usr/bin/env bun
/**
 * test-lean-ready-pr-state-mark — the clean row on GitLab, and the ready mark the forge refuses: rows of
 * `test-lean-ready-pr-state.ts`, a file of their own for more room under the time limit (that file
 * read at most 22 s on CI after #3254; this keeps a busy runner further from 30 s).
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanRow, direct, seen } from "./lib/lean-ready-pr-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();

// ── the merge is a person's on GitLab too.
await cleanRow(assert, "autoMerge false, on GitLab", { forge: "gitlab" }, "autoMerge: false");

// ── a mark the forge refuses is a named refusal at `review`, and nothing goes on to `ci`.
{
  const r = await direct({ patch: { draftFails: true } });
  const said = r.got.run.steps.find((s) => s.state === "review")?.outcome;
  assert(
    /could not mark the certified direct head's PR ready/.test(
      said?.message ?? said?.reason ?? "",
    ) &&
      !r.got.walk.includes("ci:") &&
      r.got.issue.prState === "draft",
    `a failed mark: refused by name before ci, draft (${seen(r)}; ${JSON.stringify(said)})`,
  );
  assert(
    (r.forge.prBody ?? "").includes("not verified (draft)") &&
      (r.forge.prBody ?? "").includes("- draft:"),
    `a failed mark leaves the draft body intact (${r.forge.prBody ?? ""})`,
  );
}

// A ready response lost after the forge applied the transition must not restore the old draft body.
{
  const r = await direct({ patch: { readyFailsAfter: true } });
  const body = r.forge.prBody ?? "";
  assert(
    r.forge.draft === false && body.includes("verified `") && !/\bdraft\b|not verified/i.test(body),
    `a ready transition with a lost response keeps the refreshed body (${r.forge.draft}; ${body})`,
  );
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
