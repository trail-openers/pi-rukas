#!/usr/bin/env bun
/**
 * lean/land — a run merges only a head its own review completed on (#2795).
 *
 * Every row is a real run over the production handlers and a fake forge (`lib/lean-land-review-rig.ts`),
 * with `autoMerge: true`, a green verify and a green CI: the review is the one thing that differs, and
 * "did it merge" is read off the forge. The siblings `test-lean-land-needs-review-*.ts` hold the other
 * cases.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs, landRig, walk } from "./lib/lean-land-review-rig.ts";
import { BRANCH, blockingFinding, cleanupRoots, git } from "./lib/lean-review-fixtures.ts";
import { type Forge, type Review, clean, fixed } from "./lib/lean-land-needs-review-rig.ts";

const { assert, failures } = makeAssert();

// ── the landings a real review reaches, on both forges ─────────────────────
const rows: [string, Review][] = [
  ["complete", clean],
  ["complete after a fix wave", fixed([])],
  ["complete with a below-bar row left", fixed([blockingFinding({ severity: "LOW" })])],
];
for (const forge of ["github", "gitlab"] as Forge[])
  for (const [name, review] of rows) {
    const label = `${forge}, ${name}`;
    const rig = await landRig({ forge, review });
    const r = await rig.drive();
    const f = rig.forge.read();
    assert(
      f.merged && r.state === "landed" && r.code === 0,
      `${label}: still lands (${r.state} ${r.run.result?.reason} ${walk(r.run)})`,
    );
    assert(
      f.mergedAt === git(rig.origin, "rev-parse", `refs/heads/${BRANCH}`) && !f.draft,
      `${label}: pinned to the reviewed head (${f.mergedAt})`,
    );
  }

cleanupRigs();
cleanupRoots();
process.exit(failures());
