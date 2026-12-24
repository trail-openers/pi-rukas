#!/usr/bin/env bun
/**
 * test-lean-direct-fresh-worktree-leaf — the `direct` step over the PRODUCTION deps, on a fresh run.
 *
 * The suite rows in `test-lean-direct-fresh-worktree.ts` drive the step with the fixture's own
 * executor and dispatch, which is what lets them watch argv and count children. That convenience has a
 * cost: below the seam the step asks for a tree, the fixture decides what a tree is. This row pays the
 * cost back. It wires `directDeps` — the function the engine's own handler calls — and replaces ONLY
 * the two things a headless offline run cannot have: the model (`dispatch`, the one call that buys a
 * child) and the project's test runner (`verify`'s command, which the config names). `ensureTree` is the
 * real `ensureSpecifyWorktreeWithProvision`, `exec` is the real `execp` under the isolated git view, and
 * `provisionWorktree` runs against a real scratch repository. So the claim below is about production
 * bytes: a fresh run with no `.worktrees/` entry comes out of the step owning a tree at its own commit.
 */
import { existsSync } from "node:fs";
import { DIRECT_CANDIDATES } from "../src/lean-direct-candidates.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { gitExec, headOf, spawnGit } from "./lib/lean-direct-git.ts";
import { runFreshCase, rowOf } from "./lib/lean-direct-fresh.ts";
import { withEnv } from "./lib/env-scope.ts";

const { assert, failures } = makeAssert();

const ON: Record<string, string | undefined> = {
  PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
  PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
};

const IMPLEMENTED = "export const retry = () => 1;\n";

const c = await withEnv(ON, () =>
  runFreshCase({
    turns: [{ writes: { "src/retry.ts": IMPLEMENTED } }],
    // Nothing replaced below the tree primitive: the leaf row's whole point is that `directDeps` is
    // wired as the handler wires it, with `ensureTree` — real — left in place.
  }),
);

try {
  const direct = rowOf(c, "direct");
  assert(
    direct?.outcome?.kind === "delivered",
    `(leaf) the production deps delivered on a run with no tree (${String(direct?.outcome?.kind)}: ${String(direct?.outcome?.reason)})`,
  );
  assert(existsSync(c.wt), "(leaf) the production provisioning created the directory");
  // The three candidates each ran in their own tree, and the final decision in the tree the step made.
  assert(
    c.cwds.length === DIRECT_CANDIDATES + 1 && c.cwds.at(-1) === c.wt,
    `(leaf) the final child was dispatched INTO the tree the step made (${String(c.cwds.at(-1))})`,
  );
  const at = existsSync(c.wt) ? await headOf(c.wt) : "";
  assert(
    at !== "" && at === direct?.outcome?.directHead,
    `(leaf) the record's delivered head is the tree's real HEAD (${at} vs ${String(direct?.outcome?.directHead)})`,
  );
  assert(at !== c.baseSha, "(leaf) and the tree is above the base, not at it");
  // Production ownership probe: the tree the step created is one this repository registered and this
  // run's branch points at. Read through the fixture's helper, which is the same function `specify`
  // and the step itself call.
  await c.owned(at).then(
    () => assert(true, "(leaf) the production tree passes the production ownership probe"),
    (err: unknown) => assert(false, `(leaf) ownership probe: ${(err as Error).message}`),
  );
  // The commit is on the run's branch in the REAL repository object store, and its parent is the base:
  // the fold the production deps ran made one commit, over the base the provisioning put under it.
  const parent = spawnGit(c.wt, "rev-parse", `${at}^`);
  assert(parent === c.baseSha, `(leaf) the delivered commit's parent is the base (${parent})`);
  const branch = spawnGit(c.wt, "symbolic-ref", "--short", "-q", "HEAD");
  assert(branch === c.branch, `(leaf) the tree is on the run's own branch (${branch})`);
  // The leaf row's executor is the production `execp`, so the git view is the harness's — prove the
  // assertion above is reading the same git the step read, not a fixture's copy.
  const viaExec = await gitExec("git", { argv: ["rev-parse", "HEAD"], cwd: c.wt, timeout: 30_000 });
  assert(
    ((viaExec as { stdout?: string }).stdout ?? "").trim() === at,
    "(leaf) the step's own executor reads the same head",
  );
  console.log(
    "  ✓ (leaf) the production directDeps provision, dispatch and deliver on a fresh run",
  );
} finally {
  c.dispose();
}

console.log(failures() === 0 ? "Leaf direct-worktree checks passed." : "FAILURES");
process.exit(failures());
