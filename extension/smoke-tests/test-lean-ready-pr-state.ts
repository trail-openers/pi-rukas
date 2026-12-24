#!/usr/bin/env bun
/**
 * test-lean-ready-pr-state — a PR the run marked ready is reported ready, and only then: the clean rows
 * (the merge is left to a person) and the draft rows (the forge will not say, or answers for another head).
 *
 * The rows drive the production verb, engine, handlers and forge adapter over the fake forge CLIs. What the
 * run says (`prState`, `cap`, the handback comment) is held against what the forge holds. The rows where
 * land refuses at the last moment, the mark the forge refuses, the saved-log rows and the adopted head are
 * in `test-lean-ready-pr-state-log.ts`.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import type { FakeForgeState } from "./lib/lean-land-fake-forge.ts";
import { DRAFT_WORDS, OTHER, direct, seen } from "./lib/lean-ready-pr-rig.ts";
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

// ── a forge that will not say, or answers for another head, never yields ready; the run goes on.
for (const [name, patch] of [
  ["a read-back that fails", { viewFails: true }],
  ["no draft state in the read-back", { row: { isDraft: null } }],
  ["a read-back for a different head", { row: { headRefOid: "b".repeat(40) } }],
  ["a PR that still reads as a draft", { row: { isDraft: true } }],
] as [string, Record<string, unknown>][]) {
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

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
