#!/usr/bin/env bun
/** test-lean-ready-pr-state-draft — the draft rows of `test-lean-ready-pr-state.ts`, a file of their own for the time limit. */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { DRAFT_WORDS, direct, seen } from "./lib/lean-ready-pr-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();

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
