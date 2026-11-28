#!/usr/bin/env bun
/**
 * #2680 — the claim stamp reaches the REAL build child, not just the fixture's recorder.
 *
 * `test-lean-blocked-single-claim-stamp.ts` records `env` at the fixture's injected `deps.dispatch`, one
 * layer ABOVE the production leaf, so it cannot see a key dropped between that seam and the child. Here the
 * production seam is what runs: `buildDeps(true).dispatch`, the real `spawnSpecialist`, and a real child
 * process — a `/bin/sh` stub standing in for the `pi` binary that dumps its OWN environment (the leaf seam
 * `test-child-tmpdir-2241.ts` uses). No model, no token, no network.
 *
 * Why the value has to come from the dispatch and not the host: a child's env is the parent's copy plus the
 * dispatch's own additions, so a host that exported the knob would satisfy the row without the seam ever
 * carrying it. Each case therefore UNSETS the knob in the dispatching process (`undefined` deletes it for
 * the duration, and the child's copy is built from that environment) and hands the value only through the
 * seam. The row then has exactly one supplier.
 *
 * Two mutants were run against this file and each went red: deleting the `env:` forwarding in
 * `buildDeps().dispatch` reddens (1) and (2) while the fixture-side stamp test stayed green, and hardcoding
 * `"1"` at the seam reddens (2).
 */

// Must stay first: points the role prompts at a test-owned dir before src/roles.ts
// resolves them at module load (#1579, same helper as test-child-tmpdir-2241.ts).
import "./lib/cancel-prompts.ts";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BLOCKED_SINGLE_CLAIM_ENV } from "../src/lean-blocked-single-claim-switch.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";

const { assert, failures } = makeAssert();

// The leaf reaches `assertLiveSpawnAllowed` before the spawn: no `pi` binary ever runs here, so the
// guard's own documented switch is set for this file rather than a real binary being permitted.
process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = "1";
process.env.PI_ENSEMBLE_QUIET_STATUS = "1";

const scratch = mkdtempSync(join(tmpdir(), "lean-claim-leaf-"));

/** The stub `pi`: dumps its own environment, then ends (the dispatch treats the exit as the child's end). */
const stub = join(scratch, "pi-stub.sh");
writeFileSync(
  stub,
  ['#!/bin/sh', '[ "$1" = "--version" ] && { echo 0.0.0; exit 0; }', 'env >> "$LEAF_ENV_FILE"', ""].join(
    "\n",
  ),
);
chmodSync(stub, 0o755);

/**
 * One production dispatch through the real seam; the environment the child actually ran with.
 *
 * `env` is what the dispatch's own site hands the seam (`build-dispatch.ts` stamps the claim reading). The
 * knob is deleted from the DISPATCHING process for the duration, so the child can only have received it
 * from the seam.
 */
async function childEnvOf(tag: string, env?: Readonly<Record<string, string>>): Promise<string> {
  const envFile = join(scratch, `${tag}.env`);
  rmSync(envFile, { force: true });
  const { buildDeps } = await import("../src/lean/build.ts");
  const args = ["--no-skills", "--extension", "blocked-reporter.ts"];
  await withEnv({ LEAF_ENV_FILE: envFile, PI_ENSEMBLE_PI_BIN: stub }, async () =>
    withEnv({ [BLOCKED_SINGLE_CLAIM_ENV]: undefined }, async () =>
      buildDeps(true).dispatch(
        { role: "developer", prompt: "implement the frozen tests", cwd: scratch },
        env === undefined ? { extraArgs: args } : { extraArgs: args, env },
      ),
    ),
  );
  return existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
}

/** One `NAME=value` line of the child's dump. */
function line(dump: string, name: string): string | undefined {
  return dump.match(new RegExp(`^${name}=(.*)$`, "m"))?.[1];
}

{
  const dump = await childEnvOf("on", { [BLOCKED_SINGLE_CLAIM_ENV]: "1" });
  assert(/^GIT_EDITOR=true$/m.test(dump), "(1) a real child ran and recorded its own env");
  assert(
    line(dump, BLOCKED_SINGLE_CLAIM_ENV) === "1",
    `(1) the child's env carries the on-arm claim stamp the seam was handed (got ${JSON.stringify(
      line(dump, BLOCKED_SINGLE_CLAIM_ENV),
    )})`,
  );
  assert(
    line(dump, "TMPDIR") !== undefined &&
      line(dump, "TMPDIR") === line(dump, "PI_ENSEMBLE_CHILD_TMP"),
    "(1) and the per-dispatch additions left the child's own temp root intact",
  );
}

{
  const dump = await childEnvOf("off", { [BLOCKED_SINGLE_CLAIM_ENV]: "0" });
  assert(
    line(dump, BLOCKED_SINGLE_CLAIM_ENV) === "0",
    `(2) a dispatch that stamped "0" hands the child "0" (got ${JSON.stringify(
      line(dump, BLOCKED_SINGLE_CLAIM_ENV),
    )})`,
  );
}

{
  // The same child shape with no additions at all: the spawn's own rules (the role stamp, the per-child
  // temp root) survive a dispatch that stamped nothing.
  const dump = await childEnvOf("bare");
  assert(
    /^GIT_EDITOR=true$/m.test(dump) && line(dump, "PI_ENSEMBLE_ROLE") === "developer",
    `(3) a dispatch with no additions still spawns a stamped developer child (got ${JSON.stringify(
      line(dump, "PI_ENSEMBLE_ROLE"),
    )})`,
  );
  assert(
    line(dump, "PI_ENSEMBLE_CHILD_TMP") !== undefined,
    `(3) and the child still got its own temp root (got ${JSON.stringify(
      line(dump, "PI_ENSEMBLE_CHILD_TMP"),
    )})`,
  );
  assert(
    line(dump, BLOCKED_SINGLE_CLAIM_ENV) === undefined,
    `(3) and the key is absent when nobody stamped it (got ${JSON.stringify(
      line(dump, BLOCKED_SINGLE_CLAIM_ENV),
    )})`,
  );
}

rmSync(scratch, { recursive: true, force: true });
if (failures() > 0) process.exitCode = 1;
else console.log("lean build claim env leaf: OK");
