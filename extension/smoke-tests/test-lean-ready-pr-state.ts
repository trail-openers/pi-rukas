#!/usr/bin/env bun
/**
 * test-lean-ready-pr-state — a PR the run marked ready is reported ready, and only then: the clean rows
 * (the merge is left to a person) and the mark the forge refuses.
 *
 * The rows drive the production verb, engine, handlers and forge adapter over the fake forge CLIs. What the
 * run says (`prState`, `cap`, the handback comment) is held against what the forge holds. The other rows
 * are in the `-draft`, `-late` and `-log` files beside it, each short enough for the time limit of one file.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { DRAFT_WORDS, direct, seen } from "./lib/lean-ready-pr-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();

// ── the merge is a person's: exit 10, ready, awaiting-human-merge, and a comment that says the same.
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
  const comment = r.forge.comments.at(-1) ?? "";
  assert(
    /direct:delivered publish:ok review:done ci:green land:refused handback:done$/.test(
      r.got.walk,
    ) && !r.forge.draft,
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
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
