#!/usr/bin/env bun
/**
 * #2680 — a per-dispatch env addition may only ever name a knob the dispatch site is allowed to stamp.
 *
 * `buildChildEnv` merges `SpawnOptions.env` AFTER the guard stack has written its own entries: the role
 * stamp, the permission markers, the write-fence triple, the child temp root and the forge-read pair.
 * Merged unrestricted, one dispatch's option would rewrite the rules the child is judged by — a
 * `PI_ENSEMBLE_ROLE` of `ops` in the child's own env is a child no role-scoped guard recognises. The
 * merge admits the names in `DISPATCH_ENV_NAMES` and nothing else, and a dropped key is traced once,
 * by name.
 *
 * Every guarded name is PRESENT in the base env before it is compared: a row that compares two absent
 * keys passes on a merge that overwrote nothing, so each row first asserts its key exists.
 *
 * The test is HERMETIC. `buildChildEnv` copies `process.env`, and the switches that decide what the guard
 * stack writes are read off it: the role stamp switch (`child-role-env.ts`), the trust and sandbox markers
 * and the strict opt-in (`permission-guard.ts`, `work-cycle-trust.ts`), the two reviewer-isolation switches
 * (`reviewer-scratch-home.ts`), the codemode worker cap, the vipune project, the forge-config roots and the
 * temp spellings. Run inside a pi-rukas child or a trust-mode session, the ambient values of those names
 * would decide the shape of the base env the rows are judged against, and the counter-base rows would go
 * red on a correct builder. So every build below runs inside `buildHermetically`, which deletes every
 * parent-side input the stack reads, over a scratch tree whose root is named absolutely. The row subjects
 * are pinned by the PLANS the test builds, never by the
 * host's mode: `isParentInTrustMode()` is only reached through `planChildPermissions`, and the two shapes
 * this test compares are written directly onto the plan objects.
 *
 * Four mutants, each observed RED on the named rows and then restored:
 *   m1 filter removed (every key merged)             -> "PI_ENSEMBLE_ROLE keeps the guard's value" and
 *                                                       every other "keeps the guard's value" row
 *   m2 allowlist also names PI_ENSEMBLE_LEAN_X       -> "an unknown lean-family key is dropped"
 *   m3 merge placed after the temp env (with the filter opened for the temp spellings, the shape a
 *       weakened prefix rule gives)                  -> "TMPDIR keeps the guard's value"
 *   m4 allowlist also names TMP and TEMP             -> "TMP keeps the guard's value", "TEMP keeps the
 *                                                       guard's value", and "the allowlist holds exactly
 *                                                       the one knob today"
 */
import assert from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import {
  FORGE_READ_SECRET_ENV,
  FORGE_READ_SOCKET_ENV,
} from "../src/child-forge-read-activation.ts";
import {
  FORGE_PROTECTED_HOMES_ENV,
  FORGE_PROTECTED_PATHS_ENV,
} from "../src/child-forge-read-roots.ts";
import { CHILD_ROLE_ENV, ROLE_SWITCH } from "../src/child-role-env.ts";
import { BLOCKED_SINGLE_CLAIM_ENV } from "../src/lean-blocked-single-claim-switch.ts";
import { SCRATCH_HOME_SWITCH, WRITE_GUARD_SWITCH } from "../src/reviewer-scratch-home.ts";
import { UNISOLATED_CHILD_ENV } from "../src/reviewer-tree.ts";
import { CHILD_TMP_ENV } from "../src/write-fence-deletion.ts";

const { buildChildEnv, allowedDispatchEnv, DISPATCH_ENV_NAMES } = await import(
  "../src/spawn-child-env.ts"
);
const { withEnv } = await import("./lib/env-scope.ts");

/** The root the scratch tree is made in: absolute, so a hostile ambient `TMPDIR` cannot move it. */
const SCRATCH_ROOT = "/tmp";
const scratch = mkdtempSync(path.join(SCRATCH_ROOT, "dispatch-env-"));

/**
 * Every parent-side input the guard stack reads, pinned absent for one build.
 *
 * The list is the stack's own reads, group by group: the markers a child is meant to LEARN from its
 * parent (`PI_ENSEMBLE_ROLE`, the two permission markers, the forge-read pair) and the switches that
 * change what the stack writes (`ROLE_SWITCH`, the two #2352 switches, the codemode and vipune knobs,
 * the strict/sandbox/trust markers, the two forge config roots, the two protected-set channels, the
 * temp spellings, and the git location variables the scrub removes anyway). The values this test
 * asserts are all plan- or argument-derived, so deleting a name can never make a row pass that would
 * otherwise fail: the pin costs no discriminating power, and it is what lets the file be run from
 * inside a pi-rukas child or a trust-mode session at all.
 */
const HERMETIC_ENV: Record<string, string | undefined> = {
  PI_ENSEMBLE_DEBUG: undefined,
  [CHILD_ROLE_ENV]: undefined,
  [ROLE_SWITCH]: undefined,
  PI_ENSEMBLE_TRUST_MODE: undefined,
  PI_ENSEMBLE_SANDBOX_MODE: undefined,
  PI_ENSEMBLE_STRICT_PERMISSIONS: undefined,
  PI_ENSEMBLE_SUBAGENT_MODE: undefined,
  PI_ENSEMBLE_PERM_SOCKET: undefined,
  PI_ENSEMBLE_DISABLE_SUBAGENT_GUARD: undefined,
  [FORGE_READ_SOCKET_ENV]: undefined,
  [FORGE_READ_SECRET_ENV]: undefined,
  [FORGE_PROTECTED_PATHS_ENV]: undefined,
  [FORGE_PROTECTED_HOMES_ENV]: undefined,
  GH_CONFIG_DIR: undefined,
  GLAB_CONFIG_DIR: undefined,
  PI_ENSEMBLE_CHILD_TMP: undefined,
  [UNISOLATED_CHILD_ENV]: undefined,
  [SCRATCH_HOME_SWITCH]: undefined,
  [WRITE_GUARD_SWITCH]: undefined,
  PI_ENSEMBLE_CHILD_CODEMODE: undefined,
  PI_ENSEMBLE_CHILD_CODEMODE_MAX_WORKERS: undefined,
  VIPUNE_PROJECT: undefined,
  TMPDIR: undefined,
  TMP: undefined,
  TEMP: undefined,
  GIT_DIR: undefined,
  GIT_WORK_TREE: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_COMMON_DIR: undefined,
  GIT_CONFIG_GLOBAL: undefined,
  GIT_CONFIG_SYSTEM: undefined,
  GIT_EDITOR: undefined,
  GIT_SEQUENCE_EDITOR: undefined,
  GIT_TERMINAL_PROMPT: undefined,
  GIT_PAGER: undefined,
};

/**
 * The same pin plus the role stamp's switch written `0`: the one build that observes an un-stamped child.
 * Derived from `HERMETIC_ENV` so the two can never drift apart on a name.
 */
const HERMETIC_WITHOUT_ROLE_STAMP: Record<string, string | undefined> = {
  ...HERMETIC_ENV,
  [ROLE_SWITCH]: "0",
};

/** One `buildChildEnv` call, isolated from whatever mode the surrounding session runs in. */
function buildHermetically(
  role: string,
  plan: TestPlan,
  fence?: { root: string; repo: string; scratch: string },
  childTmp?: string,
  failOpen?: boolean,
  dispatchEnv?: Record<string, string>,
): Promise<Record<string, string>> {
  return withEnv(HERMETIC_ENV, () =>
    Promise.resolve(buildChildEnv(role, plan, fence, childTmp, failOpen, dispatchEnv)),
  );
}

/** One dispatch's fence: the three names the write fence reads are real dirs here. */
const fence = { root: "/wt", repo: "/repo", scratch: "/repo/tmp/issue-1" };

/** The role every build dispatches: a read-only helper, never `ops`. */
const ROLE = "adversarial-developer";

/**
 * The plan of one helper child. `strict` selects the permission shape: the strict plan writes the subagent
 * marker and the permission socket, the trust plan writes the trust marker instead (see
 * `applyChildPermissionEnv`). Either way the guard stack writes the role stamp and the forge-read pair.
 */
function planFor(opts: {
  strict: boolean;
  permSocketPath?: string;
  socketPath?: string;
  secret?: string;
}) {
  return {
    subagentGuardEnabled: opts.strict,
    trustChild: !opts.strict,
    permSocketPath: opts.permSocketPath,
    forge: { keepsLogin: false, socketPath: opts.socketPath, configDir: "/c", secret: opts.secret },
    ready: Promise.resolve(),
    stopForgeBroker: (): void => {},
  };
}

/** A plan as the spawn path hands the builder: the extra members are the caller's to fill in. */
type TestPlan = ReturnType<typeof planFor> & {
  subagentGuardEnabled: boolean;
  trustChild: boolean;
};

/**
 * The counter-base for the role stamp: the SAME plan, with the stamp's own switch written `0`.
 *
 * Two names, one `withEnv` scope. The switch is a parent-side input that `HERMETIC_ENV` deletes so the
 * base rows never inherit an operator's `PI_ENSEMBLE_CHILD_ROLE_ENV=0`, and this row writes it back for
 * exactly one build. The role marker goes in the SAME scope rather than a nested `withEnv`: the inner
 * scope restores what it saved on the way out, and inside a pi-rukas child that saved value is the
 * ambient `PI_ENSEMBLE_ROLE` — putting the parent's marker back over the outer pin is exactly the leak
 * this row must not carry.
 */
function buildWithoutRoleStamp(
  role: string,
  plan: TestPlan,
  fence?: { root: string; repo: string; scratch: string },
  childTmp?: string,
): Promise<Record<string, string>> {
  return withEnv(HERMETIC_WITHOUT_ROLE_STAMP, () =>
    Promise.resolve(buildChildEnv(role, plan, fence, childTmp)),
  );
}

let exit = 0;
function check(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** A key the guard stack wrote in the BASE env, and the value it wrote there. */
type GuardedRow = { name: string; via?: string; value: string; hostile: string };

async function main(): Promise<void> {
  const childTmp = path.join(scratch, "child-tmp");
  const childTmpBase = path.join(scratch, "child-tmp-base");
  const parentSocket = "/parent/socket";
  const parentSecret = "parent-secret";

  // A trust child, so PI_ENSEMBLE_TRUST_MODE is written as well as the strict markers.
  const trustPlan = planFor({ strict: false, socketPath: parentSocket, secret: parentSecret });
  // Neither strict nor trusted, so `applyChildPermissionEnv` writes NEITHER permission marker: this is
  // the counter-plan that makes the trust row tell an overwrite apart from an absent key.
  const inertPlan: TestPlan = planFor({
    strict: false,
    socketPath: parentSocket,
    secret: parentSecret,
  });
  inertPlan.subagentGuardEnabled = false;
  inertPlan.trustChild = false;
  // A row only discriminates if the value it protects came from the guard and not from the absence of a
  // write: for the two names a mutation can simply stop writing (the role stamp, the trust marker) the
  // row is also judged against a counter-base built by the SAME builder, the SAME fence and the SAME
  // temp dir, with that one guard write turned off. An emptied filter or a merge moved after the guard
  // stack then reddens the row; a row that compared two absent keys would not.
  const strictPlan = planFor({
    strict: true,
    permSocketPath: "/perm/socket",
    socketPath: parentSocket,
    secret: parentSecret,
  });
  // The pair the parent's broker really served travels on the PLAN, so the rows read the guard's own
  // value back without the surrounding env naming it at all.

  // The base envs the guard stack alone produces. Each row below compares a dispatched env against
  // the base built by the SAME call, so the trust and strict shapes are built separately.
  const baseTrust = await buildHermetically(
    "adversarial-developer",
    trustPlan,
    fence,
    childTmpBase,
    false,
  );
  const baseStrict = await buildHermetically("adversarial-developer", strictPlan, fence, childTmp);

  const guarded: GuardedRow[] = [
    { name: CHILD_ROLE_ENV, value: "adversarial-developer", hostile: "ops" },
    { name: "PI_ENSEMBLE_SUBAGENT_MODE", via: "strict", value: "1", hostile: "0" },
    { name: "PI_ENSEMBLE_PERM_SOCKET", via: "strict", value: "/perm/socket", hostile: "/attacker" },
    { name: "PI_ENSEMBLE_TRUST_MODE", via: "trust", value: "1", hostile: "0" },
    { name: "PI_ENSEMBLE_WRITE_ROOT", value: fence.root, hostile: "/elsewhere" },
    { name: "PI_ENSEMBLE_WRITE_REPO", value: fence.repo, hostile: "/elsewhere" },
    { name: "PI_ENSEMBLE_WRITE_SCRATCH", value: fence.scratch, hostile: "/elsewhere" },
    { name: CHILD_TMP_ENV, via: "strict", value: childTmp, hostile: "/shared/tmp" },
    { name: FORGE_READ_SOCKET_ENV, value: parentSocket, hostile: "/attacker/socket" },
    { name: FORGE_READ_SECRET_ENV, value: parentSecret, hostile: "hunter2" },
    // The temp family in all THREE spellings `childTempEnv` writes: a filter opened for `TMPDIR` alone
    // would still let a dispatched `TMP`/`TEMP` point the child's tools at a shared root.
    { name: "TMPDIR", via: "strict", value: childTmp, hostile: "/shared/tmp" },
    { name: "TMP", via: "strict", value: childTmp, hostile: "/shared/tmp" },
    { name: "TEMP", via: "strict", value: childTmp, hostile: "/shared/tmp" },
  ];

  console.log("── every guarded name is present in the base env ──");
  const baseOf = (via?: string) =>
    via === "strict" ? baseStrict : via === "trust" ? baseTrust : baseTrust;
  for (const row of guarded) {
    const base = baseOf(row.via);
    check(
      base[row.name] !== undefined,
      `base env carries ${row.name} (got ${JSON.stringify(base[row.name])})`,
    );
    check(
      base[row.name] === row.value,
      `base ${row.name} is the guard's own value (got ${JSON.stringify(base[row.name])})`,
    );
  }

  // The dispatch's hostile additions: every guarded name, one key of each shape the filter must refuse.
  const hostile: Record<string, string> = {};
  for (const row of guarded) hostile[row.name] = row.hostile;
  hostile[BLOCKED_SINGLE_CLAIM_ENV] = "1";
  hostile.PI_ENSEMBLE_LEAN_X = "1";
  hostile[BLOCKED_SINGLE_CLAIM_ENV.toLowerCase()] = "1";
  hostile.SOME_UNPREFIXED_KEY = "1";

  console.log("── the dispatch cannot rewrite a guard's value ──");
  // A row only discriminates if the value it protects came from the guard and not from the absence of a
  // write: for the two names a mutation can simply stop writing (the role stamp, the trust marker) the
  // row is also judged against a counter-base built by the SAME builder, the SAME fence and the SAME
  // temp dir, with that one guard write turned off. An emptied filter or a reordered stack then reddens
  // the row; a row that compared two absent keys would not.
  const dispatchedStrict = await buildHermetically(
    "adversarial-developer",
    strictPlan,
    fence,
    childTmp,
    false,
    hostile,
  );
  const dispatchedTrust = await buildHermetically(
    "adversarial-developer",
    trustPlan,
    fence,
    childTmpBase,
    false,
    hostile,
  );
  const counterNoRole = await buildWithoutRoleStamp(
    "adversarial-developer",
    strictPlan,
    fence,
    childTmp,
  );
  const counterNoTrust = await buildHermetically(
    "adversarial-developer",
    inertPlan,
    fence,
    childTmpBase,
    false,
  );
  const discriminating = new Set<string>([CHILD_ROLE_ENV, "PI_ENSEMBLE_TRUST_MODE"]);
  // The temp family needs a third shape of counter-base. The temp root is written LAST of the guard
  // stack, so a dispatched `TMP`/`TEMP` is overwritten by the guard whether or not the filter refused it
  // and an "observed keeps the value" row cannot tell a refusal from an overwrite. What makes those rows
  // say something is the build with NO per-spawn temp dir at all: nothing writes the temp family there,
  // so the ONLY way a hostile value can appear is the filter admitting the name.
  const noTempRoot = new Set(["TMPDIR", "TMP", "TEMP"]);
  const counterNoTemp = await buildHermetically("adversarial-developer", strictPlan, fence);
  for (const row of guarded) {
    const observed = row.via === "strict" ? dispatchedStrict : dispatchedTrust;
    const mustStayAbsent = discriminating.has(row.name);
    const counter = mustStayAbsent
      ? row.name === CHILD_ROLE_ENV
        ? counterNoRole
        : counterNoTrust
      : noTempRoot.has(row.name)
        ? counterNoTemp
        : baseOf(row.via);
    const expected = mustStayAbsent || noTempRoot.has(row.name) ? undefined : row.value;
    check(
      counter[row.name] === expected,
      `precondition: ${row.name} is ${
        mustStayAbsent
          ? "absent where the guard is switched off and written where it is on"
          : noTempRoot.has(row.name)
            ? `absent where no per-spawn temp dir was handed the builder (got ${JSON.stringify(counter[row.name])}, the dispatch alone must not supply it)`
            : `written by the guard (got ${JSON.stringify(counter[row.name])})`
      }`,
    );
    check(
      observed[row.name] === row.value,
      `${row.name} keeps the guard's value (got ${JSON.stringify(observed[row.name])})`,
    );
  }

  console.log("── the unknown keys are dropped and the one allowed name merges ──");
  check(
    dispatchedStrict[BLOCKED_SINGLE_CLAIM_ENV] === "1",
    `the allowed name ${BLOCKED_SINGLE_CLAIM_ENV} reaches the child`,
  );
  check(
    dispatchedStrict.PI_ENSEMBLE_LEAN_X === undefined,
    `an unknown lean-family key is dropped (got ${JSON.stringify(
      dispatchedStrict.PI_ENSEMBLE_LEAN_X,
    )})`,
  );
  check(
    dispatchedStrict[BLOCKED_SINGLE_CLAIM_ENV.toLowerCase()] === undefined,
    "a lower case spelling of the allowed name is dropped (the match is exact)",
  );
  check(
    dispatchedStrict.SOME_UNPREFIXED_KEY === undefined,
    "a key with no pi-rukas prefix is dropped",
  );
  check(
    DISPATCH_ENV_NAMES.includes(BLOCKED_SINGLE_CLAIM_ENV),
    "the allowlist names the one per-dispatch knob",
  );
  check(DISPATCH_ENV_NAMES.length === 1, "the allowlist holds exactly the one knob today");

  console.log("── the filter answers on its own ──");
  assert.deepEqual(
    allowedDispatchEnv(hostile),
    { [BLOCKED_SINGLE_CLAIM_ENV]: "1" },
    "the filter keeps only the allowed name",
  );
  assert.equal(allowedDispatchEnv({ PATH: "/x" }), undefined, "a dropped-only set adds nothing");
  assert.equal(
    allowedDispatchEnv(undefined),
    undefined,
    "no additions stay inert at the call site",
  );
}

try {
  await main();
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

console.log(exit === 0 ? "child dispatch env containment: OK" : "child dispatch env: FAILED");
process.exit(exit);
