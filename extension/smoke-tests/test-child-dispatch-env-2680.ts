#!/usr/bin/env bun
/**
 * #2680 — a per-dispatch env addition may only ever be a lean knob.
 *
 * `buildChildEnv` merges `SpawnOptions.env` AFTER the guard stack has written its own entries: the role
 * stamp, the permission markers, the write-fence triple and the forge-read pair. Merged unrestricted, one
 * dispatch's option would rewrite the rules the child is judged by — a `PI_ENSEMBLE_ROLE` of `ops` in the
 * child's own env is a child no role-scoped guard recognises. The merge now admits only `PI_ENSEMBLE_LEAN_`
 * keys and refuses every name the guard stack itself writes, and a dropped key is traced by name.
 *
 * The mutant is the filter removed: with a bare merge every "kept the guard's value" row here reddens.
 */
import assert from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CHILD_ROLE_ENV } from "../src/child-role-env.ts";
import { FORGE_READ_SECRET_ENV, FORGE_READ_SOCKET_ENV } from "../src/child-forge-read-activation.ts";
import { CHILD_TMP_ENV } from "../src/write-fence-deletion.ts";

const { buildChildEnv, allowedDispatchEnv } = await import("../src/spawn-child-env.ts");

const childTmp = mkdtempSync(path.join(tmpdir(), "dispatch-env-"));
const fence = { root: "/wt", repo: "/repo", scratch: "/repo/tmp/issue-1" };
const plan = {
  subagentGuardEnabled: true,
  trustChild: false,
  forge: { keepsLogin: false, socketPath: "/s", configDir: "/c", secret: "sec" },
  ready: Promise.resolve(),
  stopForgeBroker: (): void => {},
} as never;

/** What the guard stack alone writes, so each row compares against the value the guard chose. */
const base = buildChildEnv("adversarial-developer", plan, fence, childTmp);

const CLAIM = "PI_ENSEMBLE_LEAN_BLOCKED_SINGLE_CLAIM";
const hostile = {
  [CLAIM]: "1",
  [CHILD_ROLE_ENV]: "ops",
  PI_ENSEMBLE_TRUST_MODE: "1",
  PI_ENSEMBLE_WRITE_ROOT: "/elsewhere",
  [CHILD_TMP_ENV]: "/shared/tmp",
  [FORGE_READ_SOCKET_ENV]: "/attacker/socket",
  [FORGE_READ_SECRET_ENV]: "hunter2",
  PATH: "/attacker/bin:/usr/bin",
};

const child = buildChildEnv("adversarial-developer", plan, fence, childTmp, false, hostile);

console.log("── only the lean knob is merged ──");
assert.equal(child[CLAIM], "1", "the dispatch's own claim stamp reaches the child");
assert.equal(
  child[CHILD_ROLE_ENV],
  base[CHILD_ROLE_ENV],
  `the role stamp keeps the guard's value (got ${JSON.stringify(child[CHILD_ROLE_ENV])})`,
);
assert.equal(
  child.PI_ENSEMBLE_TRUST_MODE,
  base.PI_ENSEMBLE_TRUST_MODE,
  "the permission marker keeps the guard's value",
);
assert.equal(
  child.PI_ENSEMBLE_WRITE_ROOT,
  fence.root,
  `the write fence's root keeps the dispatch's fence (got ${JSON.stringify(
    child.PI_ENSEMBLE_WRITE_ROOT,
  )})`,
);
assert.equal(child[CHILD_TMP_ENV], childTmp, "the per-spawn temp root keeps the spawn's dir");
assert.equal(
  child[FORGE_READ_SOCKET_ENV],
  base[FORGE_READ_SOCKET_ENV],
  "the forge-read socket keeps the parent's bind",
);
assert.equal(
  child[FORGE_READ_SECRET_ENV],
  base[FORGE_READ_SECRET_ENV],
  "the forge-read secret keeps the parent's secret",
);
assert.equal(child.PATH, base.PATH, "an inherited PATH is not rewritten by one dispatch");

console.log("── the filter answers on its own ──");
assert.deepEqual(allowedDispatchEnv(hostile), { [CLAIM]: "1" }, "the filter keeps only the knob");
assert.equal(allowedDispatchEnv({ PATH: "/x" }), undefined, "a dropped-only set adds nothing");
assert.equal(allowedDispatchEnv(undefined), undefined, "no additions stay inert at the call site");

rmSync(childTmp, { recursive: true, force: true });
console.log("child dispatch env containment: OK");
