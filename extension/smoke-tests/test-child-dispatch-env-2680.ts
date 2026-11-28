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
 * Three mutants, each observed RED on the named rows and then restored:
 *   m1 filter removed (every key merged)             -> "PI_ENSEMBLE_ROLE keeps the guard's value" and
 *                                                       every other "keeps the guard's value" row
 *   m2 allowlist also names PI_ENSEMBLE_LEAN_X       -> "an unknown lean-family key is dropped"
 *   m3 merge placed after the temp env (with the filter opened for the temp spellings, the shape a
 *       weakened prefix rule gives)                  -> "TMPDIR keeps the guard's value"
 */
import assert from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CHILD_ROLE_ENV, ROLE_SWITCH } from "../src/child-role-env.ts";
import { FORGE_READ_SECRET_ENV, FORGE_READ_SOCKET_ENV } from "../src/child-forge-read-activation.ts";
import { BLOCKED_SINGLE_CLAIM_ENV } from "../src/lean-blocked-single-claim-switch.ts";
import { CHILD_TMP_ENV } from "../src/write-fence-deletion.ts";

const { buildChildEnv, allowedDispatchEnv, DISPATCH_ENV_NAMES } = await import(
  "../src/spawn-child-env.ts"
);
const { withEnv } = await import("./lib/env-scope.ts");

const scratch = mkdtempSync(path.join(tmpdir(), "dispatch-env-"));

/** One dispatch's fence: the three names the write fence reads are real dirs here. */
const fence = { root: "/wt", repo: "/repo", scratch: "/repo/tmp/issue-1" };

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
  // The pair the parent's broker really served: the strip writes it from the PLAN, and the same two
  // names are set in the surrounding env via `withEnv` so the rows read the guard's own value back.

  // The base envs the guard stack alone produces. Each row below compares a dispatched env against
  // the base built by the SAME call, so the trust and strict shapes are built separately.
  const baseTrust = await withEnv(
    {
      [FORGE_READ_SOCKET_ENV]: parentSocket,
      [FORGE_READ_SECRET_ENV]: parentSecret,
    },
    () => buildChildEnv("adversarial-developer", trustPlan, fence, childTmpBase, false),
  );
  const baseStrict = buildChildEnv("adversarial-developer", strictPlan, fence, childTmp);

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
    { name: "TMPDIR", via: "strict", value: childTmp, hostile: "/shared/tmp" },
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
  const dispatchedStrict = buildChildEnv(
    "adversarial-developer",
    strictPlan,
    fence,
    childTmp,
    false,
    hostile,
  );
  const dispatchedTrust = await withEnv(
    { [FORGE_READ_SOCKET_ENV]: parentSocket, [FORGE_READ_SECRET_ENV]: parentSecret },
    () => buildChildEnv("adversarial-developer", trustPlan, fence, childTmpBase, false, hostile),
  );
  const counterNoRole = await withEnv({ [ROLE_SWITCH]: "0" }, () =>
    buildChildEnv("adversarial-developer", strictPlan, fence, childTmp, false),
  );
  const counterNoTrust = await withEnv(
    { [FORGE_READ_SOCKET_ENV]: parentSocket, [FORGE_READ_SECRET_ENV]: parentSecret },
    () => buildChildEnv("adversarial-developer", inertPlan, fence, childTmpBase, false),
  );
  const discriminating = new Set<string>([CHILD_ROLE_ENV, "PI_ENSEMBLE_TRUST_MODE"]);
  for (const row of guarded) {
    const observed = row.via === "strict" ? dispatchedStrict : dispatchedTrust;
    const mustStayAbsent = discriminating.has(row.name);
    const counter = mustStayAbsent
      ? row.name === CHILD_ROLE_ENV
        ? counterNoRole
        : counterNoTrust
      : baseOf(row.via);
    check(
      counter[row.name] === (mustStayAbsent ? undefined : row.value),
      `precondition: ${row.name} is ${mustStayAbsent ? "absent where the guard is switched off and written where it is on" : `written by the guard (got ${JSON.stringify(counter[row.name])})`}`,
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
  assert.equal(allowedDispatchEnv(undefined), undefined, "no additions stay inert at the call site");
}

try {
  await main();
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

console.log(exit === 0 ? "child dispatch env containment: OK" : "child dispatch env: FAILED");
process.exit(exit);
