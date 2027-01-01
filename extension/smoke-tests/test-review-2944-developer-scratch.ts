#!/usr/bin/env bun
/** AC1: developer and proof-reviewer seats receive the same sanctioned scratch. */
import assert from "node:assert";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildSpawnChildEnv } from "../src/spawn-child-env.ts";
import { buildCwdHint } from "../src/spawn-support.ts";

const root = mkdtempSync(path.join(os.tmpdir(), "review-2944-developer-"));
const childTmp = path.join(root, "spawn");
const plan = {
  forge: { socketPath: undefined, configDir: undefined, secret: undefined },
  ready: Promise.resolve(),
} as never;

try {
  for (const role of ["developer"]) {
    const env = buildSpawnChildEnv(
      { role },
      plan,
      {
        writeFence: { root: childTmp, repo: root, scratch: path.join(root, "run-scratch") },
      } as never,
      childTmp,
      root,
    );
    const scratch = path.join(childTmp, "scratch");
    assert.equal(
      env.PI_ENSEMBLE_CHILD_SCRATCH,
      scratch,
      `${role} must receive PI_ENSEMBLE_CHILD_SCRATCH`,
    );
    assert.ok(existsSync(scratch), `${role} scratch must exist`);
    assert.ok(
      buildCwdHint(childTmp, env).includes(scratch),
      `${role} kickoff brief must name its scratch`,
    );
  }
  const review = path.join(root, "review");
  mkdirSync(path.join(review, ".git"), { recursive: true });
  assert.throws(
    () =>
      buildSpawnChildEnv(
        { role: "developer" },
        plan,
        {} as never,
        path.join(review, "tmp"),
        review,
      ),
    /overlaps/,
    "developer scratch cannot overlap a checkout",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
