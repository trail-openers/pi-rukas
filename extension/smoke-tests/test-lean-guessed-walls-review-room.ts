#!/usr/bin/env bun
/**
 * lean #2760 — a slow suite near the deadline leaves the proof review its room: the gate is cut first,
 * and the review runs (not "review incomplete … reserve"), so the head ships reviewed. A file of its own,
 * because the gate's half of the room is 20 s of real time.
 */
import { slowGateRun } from "./lib/lean-direct-gate-share-fixture.ts";
import { PROJECT_SUITE } from "./lib/lean-direct-rows.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    failed = 1;
  }
}

// ── (H1c) #2760: a slow suite near the deadline still lets the proof review run ──
// 40 s of room above the review's own stop line, the clock anchored after the repo is built. The suite
// sleeps far past that. A gate that may run to the review's stop line takes all of it and the proof
// review opens inside its reserve; a gate that keeps the review its share is cut first, publish
// pushes, and the one proof reviewer is dispatched.
{
  const r = await slowGateRun({
    verify: { ...PROJECT_SUITE, fast: "sleep 120; ./run-all.sh" },
    room: 40_000,
  });
  assert(
    r.direct?.kind === "delivered" && r.direct.directVerify?.verdict === "unknown",
    `(H1c) the direct head was delivered with its gate cut (got ${JSON.stringify(r.direct?.directVerify)})`,
  );
  assert(
    r.publish !== undefined && r.publish.kind !== "error",
    `(H1c) publish ran (got ${JSON.stringify(r.publish ?? null).slice(0, 200)})`,
  );
  const said = `${r.review?.reason ?? ""} ${r.review?.message ?? ""}`;
  assert(
    r.review?.kind === "done" && !/review incomplete|reserve/.test(said),
    `(H1c) the proof review ran, not stopped inside its reserve (got ${r.review?.kind}: ${said.slice(0, 300)})`,
  );
  assert(r.reviewers === 1, `(H1c) the one proof reviewer was dispatched (${String(r.reviewers)})`);
  assert(
    r.delivered !== "" &&
      /^direct proof review at /.test(r.review?.reason ?? "") &&
      (r.review?.reason ?? "").includes(r.delivered.slice(0, 12)),
    `(H1c) the head that shipped is the head the review judged (${r.delivered.slice(0, 12)})`,
  );
}

cleanupRoots();
process.exit(failed);
