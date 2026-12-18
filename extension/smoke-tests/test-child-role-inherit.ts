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
 *
 * Two rows spawn REAL children: the verdict re-ask and the developer
 * continuation, the two production sites that call
 * `forgeReadChildEnv(process.env, …)` directly and whose spawned env nobody
 * but the child itself can report. Every other row reads a builder's return
 * value in-process. Both spawn on the shared recording stub
 * (`lib/adversarial-reask-spawn-fixtures.ts`) and assert from its env dump; a
 * stub that never started has no dump, and those rows fail with the spawn's
 * own reason instead of throwing ENOENT — so one dead child cannot silence
 * the rows after it. The verdict re-ask stamps `args.role` under the switch
 * the same way the continuation child does — its stamp rows run under the
 * ambient parent and pin verbatim, switch-off and empty-role arms; the
 * continuation row here stays the switch-OFF arm, where a stamp must not be
 * present. The claim "every builder funnels through
 * `buildChildForgeEnv`" holds for the five builders above; `childEnvFor`
 * (write-fence-contract.ts) is the one builder that does not — it copies and
 * OVERWRITES the name, pinned as the exception below.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnVerdictReaskChild } from "../src/adversarial-verdict-reask-child.ts";
import { buildChildForgeEnv, forgeReadChildEnv, glabCreateEnv } from "../src/child-forge-env.ts";
import { CHILD_ROLE_ENV, ROLE_SWITCH, stampChildRole } from "../src/child-role-env.ts";
import { spawnDeveloperContinuationChild } from "../src/developer-session-continuation.ts";
import { buildChildEnv, buildResumedChildEnv } from "../src/spawn-child-env.ts";
import {
  type ChildForgePlan,
  type ChildPermissionPlan,
  childBaseEnv,
} from "../src/spawn-permission.ts";
import { childEnvFor } from "../src/write-fence-contract.ts";
import { createReaskSpawnStage } from "./lib/adversarial-reask-spawn-fixtures.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

const dir = mkdtempSync(path.join(tmpdir(), "child-role-inherit-"));

/** The role an agent session's parent carries — the poison every row sets. */
const AMBIENT = { [CHILD_ROLE_ENV]: "ops" };

/** The child's role read off a recording — ABSENCE, never `=== undefined`.
 * An `env[k] = undefined` keeps the key and the stub's `printenv` dump
 * serialises it as the literal "undefined", which an equality check would
 * bless; only the `in`/`Object.keys` reading distinguishes "no key" from
 * "a key whose value is nothing". */
function hasRoleKey(env: Record<string, string>): boolean {
  return CHILD_ROLE_ENV in env || Object.keys(env).includes(CHILD_ROLE_ENV);
}

/** Absence, not undefined: the key is gone from the copy AND carries neither
 * an empty nor the "undefined" string an assignment of undefined leaves behind. */
function noRoleKey(env: Record<string, string>, label: string): void {
  assert(
    !(CHILD_ROLE_ENV in env) && !Object.keys(env).includes(CHILD_ROLE_ENV),
    `${label}: PI_ENSEMBLE_ROLE is ABSENT from the child copy (key present: ${String(CHILD_ROLE_ENV in env)}, value ${JSON.stringify(env[CHILD_ROLE_ENV])})`,
  );
  assert(
    env[CHILD_ROLE_ENV] !== "undefined" && env[CHILD_ROLE_ENV] !== "",
    `${label}: no "undefined"-string or empty value stands in for the deleted key`,
  );
}

/** The dispatch path's plan shape — the strip's inputs absent, so no broker
 * dir is allocated and the rows read the copy rule alone. Typed, not cast: an
 * `as never` let the fixture's fields drift from the interface unnoticed. */
const plan: ChildPermissionPlan = {
  subagentGuardEnabled: false,
  trustChild: false,
  forge: { keepsLogin: false },
  ready: Promise.resolve(),
  stopForgeBroker: () => undefined,
};

/** The ops arm's plan: the one shape `keepsForgeLogin` lets keep a login. */
const opsPlan: ChildPermissionPlan = {
  subagentGuardEnabled: false,
  trustChild: false,
  forge: { keepsLogin: true },
  ready: Promise.resolve(),
  stopForgeBroker: () => undefined,
};

/** The three builders that copy and NEVER stamp, over the (role, switch)
 * table — their rows read the copy rule alone, so absence is the verdict. The
 * stampers (`buildChildEnv`, `buildResumedChildEnv`) are table-driven for
 * their no-stamp arms below, where the role is "" and the stamp has nothing
 * to write. `childBaseEnv` takes the forge-plan half rather than the whole
 * plan; the strip's inputs are absent everywhere here. */
const copyBuilders: Array<{ name: string; role: string; build: () => Record<string, string> }> = [
  {
    name: "buildChildForgeEnv",
    role: "explore",
    build: () => buildChildForgeEnv({ ...process.env }, "explore", ""),
  },
  {
    name: "forgeReadChildEnv",
    role: "explore",
    build: () => forgeReadChildEnv(process.env, "explore"),
  },
  {
    name: "childBaseEnv",
    role: "explore",
    build: () => childBaseEnv("explore", { keepsLogin: false } satisfies ChildForgePlan),
  },
];

/** The two stampers' NO-STAMP arms: role "" leaves `childRoleEnvValue`
 * undefined, so neither the parent's name nor an empty value may stand. */
const unstampedBuilders: Array<{ name: string; build: () => Record<string, string> }> = [
  {
    name: "buildChildEnv",
    build: () => buildChildEnv("", plan, undefined, undefined),
  },
  {
    name: "buildResumedChildEnv",
    build: () => buildResumedChildEnv("", path.join(dir, "resumed-empty")),
  },
];

async function run(): Promise<void> {
  // The reattach site's own copy point: `buildChildForgeEnv` is the shared
  // builder the five funnel through, so its row is the delete's unit pin and
  // the others prove the delete survives each composition.
  await withEnv(AMBIENT, async () => {
    assert(
      process.env[CHILD_ROLE_ENV] === "ops",
      "precondition: the test process really carries an ambient PI_ENSEMBLE_ROLE=ops",
    );

    // The table: every copy-only builder and both stampers' no-stamp arms,
    // switch ON and OFF. One loop over (role, switch) pairs covers what the
    // per-builder calls repeated by hand — with the parent's name standing in
    // the SOURCE (process.env carries it for every call), so each row pins
    // that the copied name is deleted rather than overwritten.
    for (const roleSwitch of ["1", "0"] as const) {
      await withEnv({ [ROLE_SWITCH]: roleSwitch }, async () => {
        for (const b of copyBuilders) {
          noRoleKey(b.build(), `${b.name} (switch ${roleSwitch}, role ${b.role})`);
        }
        for (const b of unstampedBuilders) {
          noRoleKey(b.build(), `${b.name} (switch ${roleSwitch}, role "" — no stamp)`);
        }
      });
    }

    // A STAMPED child always carries exactly the role its spawner stamped —
    // never the parent's. `childRoleEnvValue("")` is undefined, so a role-""
    // dispatch is the no-stamp arm: neither the parent's role nor an empty
    // value reaches it. The stamp wins VERBATIM over the inherited name with
    // the switch ON — the fix is delete-then-conditionally-stamp, not a
    // blanket strip.
    await withEnv({ [ROLE_SWITCH]: "1" }, async () => {
      const stamped = buildChildEnv("explore", plan, undefined, undefined);
      assert(
        stamped[CHILD_ROLE_ENV] === "explore",
        `a child stamped for a role carries exactly that role, whatever the parent carried (got ${JSON.stringify(stamped[CHILD_ROLE_ENV])})`,
      );
      const on = buildChildEnv("code-review-specialist", plan, undefined, undefined);
      assert(
        on[CHILD_ROLE_ENV] === "code-review-specialist",
        `a stamped child carries exactly its dispatched role, not the parent's (got ${JSON.stringify(on[CHILD_ROLE_ENV])})`,
      );
    });

    // The switch-off arm: `PI_ENSEMBLE_CHILD_ROLE_ENV=0` is the operator's
    // escape hatch for the whole role-scoped guard set, so a switch-off child
    // carries NO role — not its dispatched one, and never the parent's. The
    // inherited name no longer stands in for the stamp: the delete is
    // unconditional at the shared copy point, so off means no role (the
    // pre-fix shape left "ops" sitting in a switch-off child).
    await withEnv({ [ROLE_SWITCH]: "0" }, async () => {
      noRoleKey(
        buildChildEnv("code-review-specialist", plan, undefined, undefined),
        "buildChildEnv switch off — no stamp, and no inherited role either",
      );
    });

    // `childEnvFor` is the builder that does NOT funnel through the delete: it
    // builds its own copy and OVERWRITES the name. Pinned as the documented
    // exception — role "" leaves an empty value standing there — so the
    // header's five-builder claim stays honest and the row cannot be "fixed"
    // by moving the delete somewhere it does not belong.
    const forged = childEnvFor({ ...process.env, [CHILD_ROLE_ENV]: "gh-admin" }, "");
    assert(
      forged[CHILD_ROLE_ENV] === "",
      `childEnvFor overwrites the name instead of deleting it (documented exception; got ${JSON.stringify(forged[CHILD_ROLE_ENV])})`,
    );

    assert(
      process.env[CHILD_ROLE_ENV] === "ops",
      "the parent keeps its own role: the builders delete from the CHILD COPY, never from process.env (permission-guard.ts falls back to project-manager on an unset parent role)",
    );

    // The ops arm's own builder call: the composition the spawn path ships for
    // ops, proving the stamp survives the inherited-name delete and reaches
    // `keepsForgeLogin` — which keys off the STAMPED role ARGUMENT the spawner
    // passes, never the env name, so the child's credentials follow the dispatch.
    await withEnv({ ...AMBIENT, GH_TOKEN: "operator-login" }, async () => {
      const ops = buildChildEnv("ops", opsPlan, undefined, undefined);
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

    // The delete's POSITION is load-bearing, not just its existence: the
    // strip and the protected-set branches below the copy point judge the
    // CHILD COPY's role. A mutant that moves the delete below those branches —
    // or makes them read the INHERITED name — keeps every absence row above
    // green (each builder is called with an explicit role) and fails this one:
    // with the copy still saying "ops", `keepsForgeLogin` returns true, the
    // strip is skipped so the operator's token survives, and the protected-set
    // branch takes the ops arm and deletes the set the read guard judges.
    const position = forgeReadChildEnv(
      { ...process.env, GH_TOKEN: "operator-login-must-not-travel" },
      "code-review-specialist",
    );
    noRoleKey(position, "the strip below the delete reads the copy's role, not the inherited one");
    assert(
      position.GH_TOKEN === undefined && !("GH_TOKEN" in position),
      "the strip ran for the child's real role: no forge token survived an inherited ops name",
    );
    assert(
      position.PI_ENSEMBLE_FORGE_PROTECTED_PATHS !== undefined &&
        position.PI_ENSEMBLE_FORGE_PROTECTED_PATHS !== "",
      `the non-ops child carries the parent's protected set (got ${JSON.stringify(position.PI_ENSEMBLE_FORGE_PROTECTED_PATHS)})`,
    );

    // The driver's own forge exec keeps everything: `glab mr create` runs in
    // the process that holds the operator's login. The CONTRACT is asserted,
    // not an ambient value: the login survives, the broker pair (the parent's
    // own `forge_read` credential) never travels to a driver exec, and the
    // role name the ambient session carries passes through with the copy —
    // the delete lives in `buildChildForgeEnv`, not in the driver exec.
    const driver = glabCreateEnv({
      ...process.env,
      GH_TOKEN: "operator-login",
      GITLAB_TOKEN: "driver-login",
      PI_ENSEMBLE_FORGE_READ_SOCKET: "/parent/own/broker.sock",
      PI_ENSEMBLE_FORGE_READ_SECRET: "a".repeat(64),
    });
    assert(
      driver.GITLAB_TOKEN === "driver-login" && driver.GH_TOKEN === "operator-login",
      "glabCreateEnv keeps the driver's forge login — it is the un-stripped parent copy",
    );
    assert(
      !("PI_ENSEMBLE_FORGE_READ_SOCKET" in driver) && !("PI_ENSEMBLE_FORGE_READ_SECRET" in driver),
      "glabCreateEnv drops the parent's broker pair — a driver exec is not a helper child",
    );
    assert(
      driver[CHILD_ROLE_ENV] === "ops",
      `glabCreateEnv under the ambient parent keeps even the inherited role name (a parent copy, not a child env) — got ${JSON.stringify(driver[CHILD_ROLE_ENV])}`,
    );
  });

  await productionSitesCarryNoInheritedRole();
  await productionReaskCarriesItsStampedRole();

  rmSync(dir, { recursive: true, force: true });
}

/** A recording stub that never started has no env dump: the row names the
 * spawn's own reason and returns undefined, so one dead child cannot take the
 * rows after it down with an ENOENT throw — the shape this file first
 * presented in review. The caller's `finally` owns stage cleanup. */
function recordedEnv(
  stage: ReturnType<typeof createReaskSpawnStage>,
  spawnOk: boolean,
  spawnDetail: string,
  label: string,
): Record<string, string> | undefined {
  if (!spawnOk) {
    assert(
      false,
      `${label}: the stub child never started (${spawnDetail}) — its env cannot be judged`,
    );
    return undefined;
  }
  const rec = stage.readRecorded();
  if (Object.keys(rec.env).length === 0) {
    assert(false, `${label}: the stub started but recorded no env — the dump is empty`);
    return undefined;
  }
  assert(true, `${label}: the stub child answered and recorded its own env`);
  return rec.env;
}

/** The re-ask child's own stamp rows. The production site stamps `args.role`
 * through the same gated, verbatim rule the continuation child uses, so each
 * production re-ask role is asked for under the ambient ops parent — the role
 * the child carries must be the one the spawner stamped, never the parent's —
 * and the arms that must carry NO role carry none as an ABSENCE. */
async function productionReaskCarriesItsStampedRole(): Promise<void> {
  // One stage per spawn: each stub records its own invocation, and a shared
  // one would let a later row read an earlier child's dump.
  const spawnReask = async (
    label: string,
    role: string,
    env: Record<string, string | undefined>,
  ): Promise<Record<string, string> | undefined> => {
    const stage = createReaskSpawnStage(label);
    try {
      stage.installStubPi({ hang: false, answer: "VERDICT: APPROVED" });
      let out: { ok: boolean; detail: string } = { ok: false, detail: "the ask never ran" };
      await withEnv(env, async () => {
        const r = await spawnVerdictReaskChild({
          transcriptPath: stage.SESSION,
          role,
          cwd: stage.REVIEW_TREE,
          boundMs: 5_000,
          prompt: "reply with the verdict line",
        });
        out = { ok: r.ok, detail: JSON.stringify(r) };
      });
      return recordedEnv(stage, out.ok, out.detail, `(${label}) runReaskChild`);
    } finally {
      stage.dispose();
    }
  };

  // The on arm, red on main: with the switch on and an ambient ops parent, the
  // child the re-ask spawned carries EXACTLY the role it was asked for. On
  // main the site stamped nothing, so under this parent the key was absent —
  // without the ambient role the key is absent there too and the row could
  // not tell a stamp from nothing.
  for (const role of ["code-review-specialist", "adversarial-developer", "explore"]) {
    const rec = await spawnReask(`reask-stamp-${role}`, role, { ...AMBIENT });
    if (rec === undefined) continue;
    assert(
      rec[CHILD_ROLE_ENV] === role,
      `a re-ask child spawned for ${role} under an ambient ops parent carries PI_ENSEMBLE_ROLE exactly ${role} (got ${JSON.stringify(rec[CHILD_ROLE_ENV])})`,
    );
  }

  // The off-arm PIN — green before and after, and it is named as a pin, not a
  // red row: the operator's escape hatch means a switch-off re-ask carries NO
  // role key at all, neither its dispatched role nor the ambient parent's.
  const off = await spawnReask("reask-stamp-off", "code-review-specialist", {
    ...AMBIENT,
    [ROLE_SWITCH]: "0",
  });
  if (off !== undefined) {
    assert(
      !hasRoleKey(off),
      `PIN (switch off): a re-ask child under an ambient ops parent carries no PI_ENSEMBLE_ROLE key at all (present: ${String(CHILD_ROLE_ENV in off)}, value ${JSON.stringify(off[CHILD_ROLE_ENV])})`,
    );
  }

  // An empty or whitespace role is no stamp: the key stays ABSENT rather than
  // standing as "" — the guards read "" as some judged role, absence as none.
  // In-process, on the builder the spawn's env comes from: a blank role can
  // never reach a stub child (no prompt file exists for a role the spawner
  // invented, and the ask refuses before spawning), so the row reads the same
  // delete-then-stamp composition `runReaskChild` performs, under the ambient
  // parent. The spawn rows above pin that the site calls this composition.
  for (const blank of ["", "   "]) {
    const env = forgeReadChildEnv(process.env, blank);
    stampChildRole(env, blank);
    noRoleKey(env, `the re-ask's env composition for a blank role ${JSON.stringify(blank)}`);
  }

  // `stampChildRole`'s own gate, in-process — the helper is the documented
  // shape for the two direct sites, and the header names the half a
  // hand-rolled site drops. The spawn rows read the helper only through a
  // started child; these read both arms of the gate directly, so a site that
  // forgets `childRoleEnvEnabled() &&` fails here without a child in sight.
  await withEnv({ [ROLE_SWITCH]: "0" }, async () => {
    const off: Record<string, string | undefined> = {};
    stampChildRole(off, "explore");
    assert(
      !(CHILD_ROLE_ENV in off),
      `stampChildRole switch off: the key is ABSENT, never stamped (present: ${String(CHILD_ROLE_ENV in off)}, value ${JSON.stringify(off[CHILD_ROLE_ENV])})`,
    );
  });
  await withEnv({ [ROLE_SWITCH]: undefined }, async () => {
    const on: Record<string, string | undefined> = {};
    stampChildRole(on, "explore");
    assert(
      CHILD_ROLE_ENV in on && on[CHILD_ROLE_ENV] === "explore",
      `stampChildRole default (switch unset): the key is stamped exactly "explore" (present: ${String(CHILD_ROLE_ENV in on)}, value ${JSON.stringify(on[CHILD_ROLE_ENV])})`,
    );
  });
}

/** The two production sites that call `forgeReadChildEnv(process.env, …)`
 * directly: the verdict re-ask (which stamps NO role at all) and the developer
 * continuation (whose stamp is gated and can be off). Each spawns the stub, so
 * the assertion reads the env the child really ran with. */
async function productionSitesCarryNoInheritedRole(): Promise<void> {
  // The re-ask child: no stamp site, so before the delete an ambient parent
  // role reached it unopposed — and a parent whose env carried "ops" left the
  // reviewer-role child out of the credential strip entirely.
  // The re-ask child now stamps its dispatched role under the switch; the
  // row's claim — the inherited name is deleted at the shared copy point —
  // is judged on the arm that stamps nothing: the switch off. With it on the
  // child carries exactly its stamped role, pinned by the rows below.
  const reask = createReaskSpawnStage("reask-inherit");
  try {
    reask.installStubPi({ hang: false, answer: "VERDICT: APPROVED" });
    let out: { ok: boolean; detail: string } = { ok: false, detail: "the ask never ran" };
    await withEnv({ ...AMBIENT, [ROLE_SWITCH]: "0" }, async () => {
      const r = await spawnVerdictReaskChild({
        transcriptPath: reask.SESSION,
        role: "code-review-specialist",
        cwd: reask.REVIEW_TREE,
        boundMs: 5_000,
        prompt: "reply with the verdict line",
      });
      out = { ok: r.ok, detail: JSON.stringify(r) };
    });
    const rec = recordedEnv(reask, out.ok, out.detail, "(re-ask) runReaskChild");
    if (rec !== undefined) {
      noRoleKey(rec, "runReaskChild's spawned env under an ambient ops parent");
    }
  } finally {
    reask.dispose();
  }

  // The continuation child: its stamp is `childRoleEnvEnabled() && stamped`,
  // so with the switch off the child carries no role of its own — and before
  // the delete it carried the parent's.
  const cont = createReaskSpawnStage("continuation-inherit");
  try {
    cont.installStubPi({ hang: false, answer: "edited and committed" });
    let out: { ok: boolean; detail: string } = { ok: false, detail: "the ask never ran" };
    await withEnv({ ...AMBIENT, [ROLE_SWITCH]: "0" }, async () => {
      const r = await spawnDeveloperContinuationChild(
        {
          transcriptPath: cont.SESSION,
          role: "developer",
          cwd: cont.REVIEW_TREE,
          writeFence: {
            root: cont.REVIEW_TREE,
            repo: cont.dir,
            scratch: path.join(cont.dir, "scratch"),
          },
          boundMs: 5_000,
          prompt: "continue",
        },
        {},
      );
      out = { ok: r.ok, detail: JSON.stringify(r) };
    });
    const rec = recordedEnv(cont, out.ok, out.detail, "(continuation) runContinuationChild");
    if (rec !== undefined) {
      noRoleKey(
        rec,
        "runContinuationChild's spawned env with the switch off under an ambient parent",
      );
    }
  } finally {
    cont.dispose();
  }
}

await run();
console.log(
  `\nchild role inheritance ${failures() === 0 ? "green" : "RED"} (${String(failures())} failing)`,
);
process.exit(failures());
