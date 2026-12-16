#!/usr/bin/env bun
/**
 * A child carries exactly the role its spawner stamps — never the parent's.
 *
 * The builders that make a spawned helper's env (`buildChildForgeEnv`,
 * `forgeReadChildEnv`, `childBaseEnv`, `buildChildEnv`, `buildResumedChildEnv`,
 * and the two direct `forgeReadChildEnv(process.env, …)` sites in the re-ask
 * and continuation children) copy the whole parent env. Before the inherited
 * name was deleted at that shared copy point, a parent session that carries
 * `PI_ENSEMBLE_ROLE` — the normal state inside a dispatch — handed that role
 * to any child the stamp switch left unstamped: a switch-off child, a role-""
 * child, a role-less re-ask. Every role-scoped child-side guard (the write
 * fence's read-only rule, the deletion guard's `ops` carve-out, the reviewer
 * write guard, the forge-read guard and activation, the bash bound, the push
 * ban) then judged the child by a role nobody dispatched.
 *
 * The rows read ABSENCE (`in` / `Object.keys`), never `=== undefined`: an
 * `env[k] = undefined` keeps the key and serialises as the literal string
 * "undefined" at the reattach copy, which an equality check would bless.
 *
 * The ambient rows set the parent role with `withEnv` — this file asserts the
 * behaviour from inside a session-shaped process, which is where the defect
 * lived and where CI (no session env) could never see it.
 */

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnVerdictReaskChild } from "../src/adversarial-verdict-reask-child.ts";
import { buildChildForgeEnv, forgeReadChildEnv, glabCreateEnv } from "../src/child-forge-env.ts";
import { CHILD_ROLE_ENV, ROLE_SWITCH } from "../src/child-role-env.ts";
import { spawnDeveloperContinuationChild } from "../src/developer-session-continuation.ts";
import { _resetPiBinaryCache } from "../src/pi-binary-resolve.ts";
import { buildChildEnv, buildResumedChildEnv } from "../src/spawn-child-env.ts";
import { childBaseEnv } from "../src/spawn-permission.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

const dir = mkdtempSync(path.join(tmpdir(), "child-role-inherit-"));

/** The role an agent session's parent carries — the poison every row sets. */
const AMBIENT = { [CHILD_ROLE_ENV]: "ops" };

/** Absence, not undefined: the key is gone from the copy AND carries neither
 * an empty nor the "undefined" string an assignment of undefined leaves behind. */
function noRoleKey(env: Record<string, string>, label: string): void {
  assert(
    !(CHILD_ROLE_ENV in env),
    `${label}: PI_ENSEMBLE_ROLE is ABSENT from the child copy (key present: ${String(CHILD_ROLE_ENV in env)}, value ${JSON.stringify(env[CHILD_ROLE_ENV])})`,
  );
  assert(
    !Object.keys(env).includes(CHILD_ROLE_ENV),
    `${label}: the name is not in Object.keys of the child copy`,
  );
  assert(
    env[CHILD_ROLE_ENV] !== "undefined" && env[CHILD_ROLE_ENV] !== "",
    `${label}: no "undefined"-string or empty value stands in for the deleted key`,
  );
}

/** The dispatch path's plan shape — the strip's inputs absent, so no broker
 * dir is allocated and the rows read the copy rule alone. */
const plan = {
  forge: { socketPath: undefined, configDir: undefined, secret: undefined },
  ready: Promise.resolve(),
} as never;

async function run(): Promise<void> {
  // The reattach site's own copy point: `buildChildForgeEnv` is the shared
  // builder every one of the five funnel through, so its row is the delete's
  // unit pin and the others prove the delete survives each composition.
  await withEnv(AMBIENT, async () => {
    assert(
      process.env[CHILD_ROLE_ENV] === "ops",
      "precondition: the test process really carries an ambient PI_ENSEMBLE_ROLE=ops",
    );

    noRoleKey(buildChildForgeEnv({ ...process.env }, "explore", ""), "buildChildForgeEnv");
    noRoleKey(forgeReadChildEnv(process.env, "explore"), "forgeReadChildEnv(explore)");
    noRoleKey(childBaseEnv("explore", { keepsLogin: false }), "childBaseEnv(explore)");
    // A STAMPED child always carries exactly the role its spawner stamped —
    // never the parent's. `childRoleEnvValue("")` is undefined, so a role-""
    // dispatch is the no-stamp arm: neither the parent's role nor an empty
    // value reaches it. The switch is pinned ON here because this block owns
    // only the ambient role; the switch-off pair is its own block below.
    await withEnv({ [ROLE_SWITCH]: "1" }, async () => {
      const stamped = buildChildEnv("explore", plan, undefined, undefined) as Record<
        string,
        string
      >;
      assert(
        stamped[CHILD_ROLE_ENV] === "explore",
        `a child stamped for a role carries exactly that role, whatever the parent carried (got ${JSON.stringify(stamped[CHILD_ROLE_ENV])})`,
      );
      noRoleKey(
        buildChildEnv("", plan, undefined, undefined) as Record<string, string>,
        'buildChildEnv("") — no stamp, so not even the parent\'s role',
      );
      noRoleKey(
        buildResumedChildEnv("", path.join(dir, "resumed-tmp")) as Record<string, string>,
        'buildResumedChildEnv("")',
      );
    });
    assert(
      process.env[CHILD_ROLE_ENV] === "ops",
      "the parent keeps its own role: the builders delete from the CHILD COPY, never from process.env (permission-guard.ts falls back to project-manager on an unset parent role)",
    );

    // The switch-off arm, under the ambient parent role: `PI_ENSEMBLE_CHILD_ROLE_ENV=0`
    // is the operator's escape hatch for the whole role-scoped guard set, so
    // a switch-off child carries NO role — not its dispatched one, and never
    // the parent's. The inherited name no longer stands in for the stamp: the
    // delete is unconditional at the shared copy point, so off means no role
    // (the pre-fix shape left "ops" sitting in a switch-off child).
    await withEnv({ [ROLE_SWITCH]: "0" }, async () => {
      noRoleKey(
        buildChildEnv("code-review-specialist", plan, undefined, undefined) as Record<
          string,
          string
        >,
        "buildChildEnv switch off — no stamp, and no inherited role either",
      );
      noRoleKey(
        buildChildEnv("", plan, undefined, undefined) as Record<string, string>,
        'buildChildEnv("") switch off — no stamp, no inherited role',
      );
    });

    // The stamp wins verbatim over the inherited name with the switch ON (in
    // the ambient block above): the fix is delete-then-conditionally-stamp,
    // not a blanket strip.
    const on = buildChildEnv("code-review-specialist", plan, undefined, undefined) as Record<
      string,
      string
    >;
    assert(
      on[CHILD_ROLE_ENV] === "code-review-specialist",
      `a stamped child carries exactly its dispatched role, not the parent's (got ${JSON.stringify(on[CHILD_ROLE_ENV])})`,
    );

  // An ops parent whose env carries the login: the de-escalation arm reads
  // the composition the spawn path ships (`buildChildEnv` for ops), so the row
  // proves the ops stamp survives the inherited-name delete and reaches
  // `keepsForgeLogin` — which keys off the STAMPED role ARGUMENT the spawner
  // passes, never the env name, so the child's credentials follow the dispatch.
  await withEnv({ ...AMBIENT, GH_TOKEN: "operator-login" }, async () => {
    const ops = buildChildEnv(
      "ops",
      { forge: { keepsLogin: true }, ready: Promise.resolve() } as never,
      undefined,
      undefined,
    ) as Record<string, string>;
    assert(
      ops[CHILD_ROLE_ENV] === "ops" && ops.GH_TOKEN === "operator-login",
      `an ops child under an ambient parent keeps its stamped role and its forge login — keepsForgeLogin sees the stamped ops (role ${JSON.stringify(ops[CHILD_ROLE_ENV])}, token ${JSON.stringify(ops.GH_TOKEN)})`,
    );
  });

    // The escalation direction: a non-ops child under an ambient OPS parent is
    // stripped like any helper — the inherited "ops" must not buy it a login.
    const stripped = forgeReadChildEnv(
      { ...process.env, GH_TOKEN: "operator-login-must-not-travel" },
      "explore",
    );
    noRoleKey(stripped, "forgeReadChildEnv(explore) under an ambient ops parent");
    assert(
      stripped.GH_TOKEN === undefined && !("GH_TOKEN" in stripped),
      "the non-ops child kept no credential through an inherited ops role",
    );

    // The driver's own forge exec keeps everything, ambient role included:
    // `glab mr create` runs in the process that holds the operator's login.
    const driver = glabCreateEnv({
      ...process.env,
      GH_TOKEN: "operator-login",
      GITLAB_TOKEN: "driver-login",
    });
    assert(
      driver[CHILD_ROLE_ENV] === "ops" &&
        driver.GITLAB_TOKEN === "driver-login" &&
        driver.GH_TOKEN === "operator-login",
      "glabCreateEnv stays the un-stripped parent copy — role and credentials included",
    );
  });

  await productionSitesCarryNoInheritedRole();

  rmSync(dir, { recursive: true, force: true });
}

/** A stub `pi` that records its own env the way the re-ask spawn suites read
 * it — the child's real `process.env`, so a builder that never ran cannot
 * satisfy a row. */
function installRecordingStubPi(binDir: string, stdoutLines: string[]): { bin: string; envFile: string } {
  const bin = path.join(binDir, "pi-stub.sh");
  const envFile = path.join(binDir, "env.txt");
  const script = [
    "#!/bin/sh",
    `printenv > ${JSON.stringify(envFile)};`,
    ...stdoutLines.map((l) => `printf '%s\\n' ${JSON.stringify(l)};`),
  ].join("\n");
  writeFileSync(bin, script, { mode: 0o755 });
  chmodSync(bin, 0o755);
  return { bin, envFile };
}

function readEnvDump(envFile: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of readFileSync(envFile, "utf8").split("\n")) {
    const eq = line.indexOf("=");
    if (eq > 0) env[line.slice(0, eq)] = line.slice(eq + 1);
  }
  return env;
}

/** The two production sites that call `forgeReadChildEnv(process.env, …)`
 * directly: the verdict re-ask (which stamps NO role at all) and the developer
 * continuation (whose stamp is gated and can be off). Each spawns the stub, so
 * the assertion reads the env the child really ran with. */
async function productionSitesCarryNoInheritedRole(): Promise<void> {
  const agentEnd = (text: string): string =>
    JSON.stringify({
      type: "agent_end",
      messages: [{ role: "assistant", content: [{ type: "text", text }] }],
    });

  const session = path.join(dir, "session.json");
  writeFileSync(session, '{"type":"session"}\n');
  const tree = path.join(dir, "tree");
  mkdirSync(tree, { recursive: true });

  // The re-ask child: no stamp site, so before the delete an ambient parent
  // role reached it unopposed — and a parent whose env carried "ops" left the
  // reviewer-role child out of the credential strip entirely.
  const reask = installRecordingStubPi(dir, [agentEnd("VERDICT: APPROVED")]);
  await withEnv({ ...AMBIENT, PI_ENSEMBLE_PI_BIN: reask.bin }, async () => {
    const out = await spawnVerdictReaskChild({
      transcriptPath: session,
      role: "code-review-specialist",
      cwd: tree,
      boundMs: 5_000,
      prompt: "reply with the verdict line",
    });
    assert(out.ok === true, `(re-ask) the stub child answered (${JSON.stringify(out)})`);
    const rec = readEnvDump(reask.envFile);
    noRoleKey(rec, "runReaskChild's spawned env under an ambient ops parent");
  });
  _resetPiBinaryCache();

  // The continuation child: its stamp is `childRoleEnvEnabled() && stamped`,
  // so with the switch off the child carries no role of its own — and before
  // the delete it carried the parent's.
  const cont = installRecordingStubPi(dir, [agentEnd("edited and committed")]);
  await withEnv(
    {
      ...AMBIENT,
      [ROLE_SWITCH]: "0",
      PI_ENSEMBLE_PI_BIN: cont.bin,
      PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1",
    },
    async () => {
      const out = await spawnDeveloperContinuationChild(
        {
          transcriptPath: session,
          role: "developer",
          cwd: tree,
          writeFence: { root: tree, repo: dir, scratch: path.join(dir, "scratch") },
          boundMs: 5_000,
          prompt: "continue",
        },
        {},
      );
      assert(out.ok === true, `(continuation) the stub child answered (${JSON.stringify(out)})`);
      const rec = readEnvDump(cont.envFile);
      noRoleKey(rec, "runContinuationChild's spawned env with the switch off under an ambient parent");
    },
  );
  _resetPiBinaryCache();
}

await run();
console.log(`\nchild role inheritance ${failures() === 0 ? "green" : "RED"} (${String(failures())} failing)`);
process.exit(failures());
