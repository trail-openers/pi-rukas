#!/usr/bin/env bun
/**
 * When the environment cannot list the git headers it would send, a project command is refused with a
 * named error rather than run with no resets (`lean-project-env.ts`). A discovery that cannot answer is
 * not "no headers": the command would run unguarded. A readable config and an empty one still build.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { projectCommandEnv } from "../src/lean-project-env.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const root = mkdtempSync(path.join(tmpdir(), "project-env-fails-closed-"));
const ok = path.join(root, "ok.gitconfig");
const malformed = path.join(root, "malformed.gitconfig");
const empty = path.join(root, "empty.gitconfig");
writeFileSync(ok, '[http "https://example.invalid/"]\n\textraheader = X-Ok: FAKE\n');
writeFileSync(malformed, "[http\n\textraheader = broken\n");
writeFileSync(empty, "");

function isProjectEnvError(err: unknown): boolean {
  return err instanceof Error && err.name === "ProjectEnvError";
}

function refusedBy(base: NodeJS.ProcessEnv): unknown {
  try {
    projectCommandEnv(base);
    return undefined;
  } catch (err) {
    return err;
  }
}

const noGit = refusedBy({ PATH: path.join(root, "no-such-bin") });
assert(
  isProjectEnvError(noGit),
  `a missing git refuses the project command with ProjectEnvError (${String(noGit)})`,
);
const bad = refusedBy({ PATH: process.env.PATH, GIT_CONFIG_GLOBAL: malformed });
assert(
  isProjectEnvError(bad) && /git could not list/.test(String(bad)),
  `a config git cannot read refuses the project command, naming the reason (${String(bad)})`,
);
assert(refusedBy({ PATH: process.env.PATH, GIT_CONFIG_GLOBAL: ok }) === undefined, "a readable config builds");
assert(refusedBy({ PATH: process.env.PATH, GIT_CONFIG_GLOBAL: empty }) === undefined, "an empty config builds");

rmSync(root, { recursive: true, force: true });
if (failures() > 0) {
  console.log("FAIL test-project-env-discovery-fails-closed");
  process.exit(1);
}
console.log("PASS test-project-env-discovery-fails-closed");
