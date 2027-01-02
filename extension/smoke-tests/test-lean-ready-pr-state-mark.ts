#!/usr/bin/env bun
/**
 * test-lean-ready-pr-state-mark — the clean row on GitLab, and the ready mark the forge refuses: rows of
 * `test-lean-ready-pr-state.ts`, a file of their own for more room under the time limit (that file
 * read at most 22 s on CI after #3254; this keeps a busy runner further from 30 s).
 */
import { renderPiSpec } from "../src/lean/spec.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanRow, direct, files, LAND, seen } from "./lib/lean-ready-pr-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";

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

// A criterion may quote the status words without becoming a status claim itself.
{
  const rig = await unpreparedRig({
    files: files(false),
    body: renderPiSpec({
      problem: "the work",
      size: "S",
      criteria: [
        {
          id: "AC1",
          text: "the ready body contains no draft or 'not verified' wording",
          verify: "test",
        },
      ],
    }),
  });
  await rig.verb(["7", "--json"], LAND);
  assert(
    rig.forge.read().draft === false,
    "a criterion quoting draft wording must not refuse the certified ready transition",
  );
}

// A red or unrun CI verdict must reconcile the ready body as well as the draft state.
{
  const configured = files(false);
  const work = JSON.parse(configured[".pi/work.json"] ?? "{}");
  delete work.verify.full;
  const rig = await unpreparedRig({
    files: { ...configured, ".pi/work.json": JSON.stringify(work) },
  });
  const got = await rig.verb(["7", "--json"], LAND);
  const forged = rig.forge.read();
  const body = forged.prBody ?? "";
  assert(got.walk.includes("ci:red"), `the fixture must reach a red CI verdict: ${got.walk}`);
  assert(
    forged.draft === true &&
      body.includes("not verified (draft)") &&
      body.includes("- draft:") &&
      !body.includes("head: verified"),
    `a ready PR whose CI cannot run is drafted with a draft body: ${body}; walk=${got.walk}`,
  );
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
