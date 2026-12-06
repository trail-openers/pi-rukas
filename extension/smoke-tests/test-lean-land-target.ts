#!/usr/bin/env bun
/**
 * lean/land — a PR that targets anything but the mainline is refused. The sibling
 * `test-lean-land-target-*.ts` files hold the other cases, over the same `lib/lean-land-target-rig.ts`.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs } from "./lib/lean-land-review-rig.ts";
import { driveRows, mainline, target } from "./lib/lean-land-target-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

await driveRows(assert, [
  [
    "another branch",
    (f) => target(f, "release"),
    undefined,
    /a person merges this PR: it targets release, and this run's mainline is main/,
  ],
  [
    "main, where the mainline is trunk",
    (f) => target(f, "main"),
    mainline("trunk"),
    /targets main, and this run's mainline is trunk/,
  ],
  ["the mainline in another case", (f) => target(f, "Main"), undefined, /targets Main/],
  ["no target branch", (f) => target(f, null), undefined, /no target branch/],
  ["an empty target branch", (f) => target(f, ""), undefined, /no target branch/],
]);

cleanupRigs();
cleanupRoots();
process.exit(failures());
