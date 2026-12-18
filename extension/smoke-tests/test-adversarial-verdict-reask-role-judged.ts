#!/usr/bin/env bun
/**
 * The verdict re-ask child is judged by the role its spawner stamped.
 *
 * `test-child-role-inherit.ts` reads the stamp off the stub's env dump; the
 * dump cannot show what a guard DOES with it. These rows are the two the
 * resolutions name, through the seams that already judge a normal dispatch's
 * children:
 *
 *   1. the reviewer write guard, loaded the way the child loads it — the
 *      mode-independent companion's own default entry, so the registration
 *      gates (the role and the switch) are the production ones: a stamped
 *      reviewer-role re-ask child gets the hook and one bash write outside
 *      its cwd and its child tmp is refused; a role-less child registers
 *      nothing and the same command passes. The re-ask child writes nothing
 *      (its contract is one prompt and one line), so the confinement costs
 *      it nothing.
 *   2. the `forge_read` registration rule for an explore-role re-ask child,
 *      as registration with an injected broker pair — the shape
 *      `test-child-forge-read-single-owner.ts` uses. The re-ask child itself
 *      receives no pair (`forgeReadChildEnv` deletes both halves when the
 *      caller names no socket), so forge-read stays UNREGISTERED for it
 *      whatever its role; the row pins the role-to-registration rule the
 *      stamp feeds — an explore role plus a pair registers the tool, an
 *      unstamped child never does, and the child-shaped env (the pair
 *      deleted, as the production spawn hands it) never does.
 *
 * The envs are built through the production builder (`forgeReadChildEnv`)
 * with the stamp applied the way `runReaskChild` applies it, so what the
 * companion reads is what the spawned child read — and a mutation of the
 * stamp site is visible here, not only at the stub's dump.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import childGuards from "../src/child-guards.ts";
import { forgeReadChildEnv } from "../src/child-forge-env.ts";
import { CHILD_ROLE_ENV, childRoleEnvEnabled, childRoleEnvValue } from "../src/child-role-env.ts";
import { insideRun, takeCallerMerge } from "../src/lean-caller-merge.ts";
import { CHILD_TMP_ENV } from "../src/write-fence-deletion.ts";
import { makeForgeCollector } from "./lib/forge-read-collector.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { dispatch, makeFakePi } from "./test-child-guards-helpers.ts";

const { assert, failures } = makeAssert();

const root = mkdtempSync(path.join(tmpdir(), "reask-role-judged-"));
const worktree = path.join(root, "wt");
const childTmp = path.join(root, "ct");
const outside = path.join(root, "home", "target.md");
for (const d of [worktree, childTmp]) mkdirSync(d, { recursive: true });

// The env of one role's re-ask child as `runReaskChild` hands it: the
  // production strip, then the stamp under the same gate, and no broker pair —
  // the re-ask spawn names no socket, so `forgeReadChildEnv` deletes both
  // halves. The parent copy carries the ambient role the way a session-shaped
  // parent's does, so the stamp's POSITION after the shared copy point's
  // delete is what this builder proves, not just its value.
  function reaskChildEnv(role: string): Record<string, string | undefined> {
    const parent = { ...process.env, [CHILD_ROLE_ENV]: "ops" };
    const env = forgeReadChildEnv(parent, role) as Record<string, string | undefined>;
    env[CHILD_TMP_ENV] = childTmp;
    const stamped = childRoleEnvValue(role);
    if (childRoleEnvEnabled() && stamped !== undefined) env[CHILD_ROLE_ENV] = stamped;
    return env;
  }

/** The guard-scoped env cleared, so a hook count says only what this row set. */
const PIN_CLEARED = {
  PI_ENSEMBLE_WRITE_ROOT: undefined,
  PI_ENSEMBLE_WRITE_REPO: undefined,
  PI_ENSEMBLE_WRITE_SCRATCH: undefined,
  PI_ENSEMBLE_WRITE_FENCE: undefined,
  PI_ENSEMBLE_FORGE_READ_SOCKET: undefined,
  PI_ENSEMBLE_FORGE_READ_SECRET: undefined,
  PI_ENSEMBLE_FORGE_PROTECTED_PATHS: undefined,
  PI_ENSEMBLE_SUBAGENT_MODE: undefined,
};

// ── 1. The reviewer write guard through the companion, on the stamped role ──
async function loadCompanion(env: Record<string, string | undefined>, cwd: string) {
  const fake = makeFakePi();
  const previousCwd = process.cwd();
  await withEnv({ ...PIN_CLEARED, ...env }, async () => {
    // The companion reads the child's cwd from the process — the tree the
    // spawn gave the child, which `runReaskChild` threads as `args.cwd`.
    process.chdir(cwd);
    try {
      childGuards(fake as unknown as ExtensionAPI);
    } finally {
      process.chdir(previousCwd);
    }
  });
  return fake;
}

{
  const fake = await loadCompanion(reaskChildEnv("adversarial-developer"), worktree);
  const hit = await dispatch(fake, "bash", `touch ${outside}`);
  assert(
    (hit as { block?: boolean } | undefined)?.block === true,
    `a stamped adversarial-developer re-ask child is confined: one bash write outside its cwd and child tmp is refused (got ${JSON.stringify(hit)})`,
  );
  assert(
    ((hit as { reason?: string } | undefined)?.reason ?? "").includes("outside"),
    `the refusal names the rule the child can act on (got ${JSON.stringify((hit as { reason?: string } | undefined)?.reason?.slice(0, 60))})`,
  );
  const inside = await dispatch(fake, "bash", `touch ${path.join(worktree, "ok.md")}`);
  assert(
    inside === undefined,
    `a write INSIDE the re-ask's own tree is not refused (got ${JSON.stringify(inside)})`,
  );
}

{
  // The same companion, the same command, with no role stamped: the guard
  // registers nothing, so the outside write passes — the defect shape, and
  // what the stamp changed.
  const unroled = reaskChildEnv("");
  delete unroled[CHILD_ROLE_ENV];
  const fake = await loadCompanion(unroled, worktree);
  const hit = await dispatch(fake, "bash", `touch ${outside}`);
  assert(
    hit === undefined,
    `a role-less re-ask child registers no reviewer write guard — the same command passes (got ${JSON.stringify(hit)})`,
  );
}

// ── 2. The forge-read registration rule for an explore-role re-ask child ────
async function registeredForgeReads(env: Record<string, string | undefined>): Promise<number> {
  const collector = makeForgeCollector();
  await withEnv({ ...PIN_CLEARED, ...env }, async () => {
    childGuards(collector.pi);
  });
  return collector.tools.filter((t) => t.name === "forge_read").length;
}

{
  // The rule the stamp feeds: a stripped role AND a parent-served pair. With
  // an injected pair (the row's shape, as the single-owner file's rows use —
  // the re-ask spawn itself never passes one), an explore-role child's stamped
  // env registers the tool; the same child without the role never does.
  const PAIR = {
    PI_ENSEMBLE_FORGE_READ_SOCKET: path.join(root, "broker.sock"),
    PI_ENSEMBLE_FORGE_READ_SECRET: "0123456789abcdef".repeat(4),
  };
  assert(
    (await registeredForgeReads({ ...reaskChildEnv("explore"), ...PAIR })) === 1,
    "an explore-role re-ask child's stamped env plus an injected pair registers forge_read (the role-to-registration rule the stamp feeds)",
  );
  const unroled = reaskChildEnv("");
  delete unroled[CHILD_ROLE_ENV];
  assert(
    (await registeredForgeReads({ ...unroled, ...PAIR })) === 0,
    "a role-less child registers no forge_read even with a pair — the role half of the predicate is the stamp's",
  );
  assert(
    (await registeredForgeReads(reaskChildEnv("explore"))) === 0,
    "the re-ask child's own env carries no pair (forgeReadChildEnv deletes both halves), so forge_read stays unregistered for it whatever its role",
  );
}

rmSync(root, { recursive: true, force: true });

// ── 3. The ninth reader: `insideRun` recognises a stamped re-ask child ─────
// `lean-caller-merge.ts` counts a model child by `PI_ENSEMBLE_CHILD_ROLE_ENV`
// among its run marks. Before the stamp a re-ask child carried none, so a
// child that ran `work-lean --merge allowed` was not recognised as inside a
// run and the caller-grant refusal did not fire for it; after the stamp it is
// recognised and the grant is refused — the tightening the PR table names as
// the ninth row.
{
  const argv = ["7", "--merge", "allowed"];
  const unstamped = reaskChildEnv("adversarial-developer");
  delete unstamped[CHILD_ROLE_ENV];
  assert(
    insideRun(unstamped) === false,
    "a re-ask child env with the stamp absent is not recognised as inside a run (the shape main produced: the grant would not have been refused)",
  );
  const stampedEnv = reaskChildEnv("adversarial-developer");
  assert(
    insideRun(stampedEnv) === true,
    `the stamped re-ask child env IS recognised as inside a run (role ${JSON.stringify(stampedEnv[CHILD_ROLE_ENV])})`,
  );
  const refused = takeCallerMerge(argv, "allowed", { ...stampedEnv });
  assert(
    "error" in refused,
    `work-lean --merge allowed is refused for a stamped re-ask child (got ${JSON.stringify(refused)})`,
  );
  const before = { ...unstamped };
  const notRefused = takeCallerMerge(argv, "allowed", before);
  assert(
    "value" in notRefused && notRefused.value === "allowed",
    `the unstamped arm still takes the grant — the refusal is the stamp's doing, not the verb's (got ${JSON.stringify(notRefused)})`,
  );
}

console.log(
  `\nre-ask role judged ${failures() === 0 ? "green" : "RED"} (${String(failures())} failing)`,
);
process.exit(failures());
