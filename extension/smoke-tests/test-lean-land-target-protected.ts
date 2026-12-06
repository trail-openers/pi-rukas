#!/usr/bin/env bun
/**
 * lean/land — the project's own protected paths, in any case.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { type Forge, land } from "./lib/lean-land-target-rig.ts";

const { assert, failures } = makeAssert();

// ── the project's own protected paths, in any case ──────────────────────────
const protects = (glob: string) => JSON.stringify({ version: 1, lean: { protectedPaths: [glob] }, verify: { full: "true" } });
for (const forge of ["github", "gitlab"] as Forge[])
  for (const [glob, file, lands] of [
    ["secrets/**", "Secrets/a.txt", false],
    ["Theme/", "theme/a.css", false],
    ["LICENSE*", "license.md", false],
    ["notes/İ?.md", "notes/İİ.md", false],
    ["secrets/**", "secret/a.txt", true],
  ] as [string, string, boolean][]) {
    const got = await land(forge, { workJson: protects(glob), change: { [file]: "x\n" } });
    assert(
      lands ? /does not land/.test(got.why) : /a person merges a change to/.test(got.why),
      `${forge}, ${glob} and ${file}: ${lands ? "grant passes, held by the direct route" : "held"} (${got.why})`,
    );
  }

cleanupRigs();
cleanupRoots();
process.exit(failures());
