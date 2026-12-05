#!/usr/bin/env bun
/**
 * lean/land — which branch is the mainline a PR may merge into: a fork's own, one with a slash, a
 * renamed one, and one nobody can name.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";
import { type Forge, land, mainline, target, driveRows } from "./lib/lean-land-target-rig.ts";

const { assert, failures } = makeAssert();

await driveRows(assert, [
  ["the mainline, same repository", () => ({}), undefined, undefined],
  ["a fork that merges into itself, default branch trunk", (f) => target(f, "trunk"), mainline("trunk"), undefined],
  ["a mainline with a slash in its name", (f) => target(f, "release/2"), mainline("release/2"), undefined],
  // The path read fetches the mainline by name, so a name origin no longer has refuses there.
  ["a renamed default branch this clone still calls old", (f) => target(f, "main"), mainline("old", true), /couldn't find remote ref old/],
  ["a renamed default branch, origin/HEAD set again", (f) => target(f, "new"), mainline("new"), undefined],
]);

// ── a mainline nobody can name ──────────────────────────────────────────────
for (const forge of ["github", "gitlab"] as Forge[]) {
  const got = await land(forge, {}, (rig) => {
    rig.handlers.ci = async () => {
      git(rig.repoRoot, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
      return { kind: "green", reason: "scripted" };
    };
  });
  assert(!got.f.merged && /cannot resolve the mainline/.test(got.why), `${forge}: an unreadable mainline refuses (${got.why})`);
}

cleanupRigs();
cleanupRoots();
process.exit(failures());
