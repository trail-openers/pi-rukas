#!/usr/bin/env bun
/**
 * A project command does not inherit the operator's `safe.directory` entries (lean's project command
 * environment, `lean-project-env.ts`). Those entries are the operator's trust decisions about their own
 * repositories; a project's test suite has no business with them. Asked through git itself, with the env
 * a project command gets, the operator's entries must not answer.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { projectCommandEnv } from "../src/lean-project-env.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const root = mkdtempSync(path.join(tmpdir(), "project-env-safe-directory-"));
const home = path.join(root, "home");
mkdirSync(home);
writeFileSync(
  path.join(home, ".gitconfig"),
  "[user]\n\tname = Fake Operator\n\temail = fake@example.invalid\n" +
    "[safe]\n\tdirectory = /srv/operator-one\n\tdirectory = /srv/operator-two\n",
);
const base: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: home,
  GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
};

const env = projectCommandEnv(base);
const asked = spawnSync("git", ["config", "--get-all", "safe.directory"], {
  env,
  cwd: root,
  encoding: "utf8",
});
assert(
  asked.stdout.trim() === "",
  `the operator's safe.directory entries do not reach a project command (${JSON.stringify(asked.stdout)})`,
);

rmSync(root, { recursive: true, force: true });
if (failures() > 0) {
  console.log("FAIL test-project-env-safe-directory");
  process.exit(1);
}
console.log("PASS test-project-env-safe-directory");
