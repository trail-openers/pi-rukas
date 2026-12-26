#!/usr/bin/env bun
/** Rename identity for the two git path readers used by independent attempts. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { changedSet } from "../src/lean/build-git.ts";
import { editedTestFiles } from "../src/lean/verify-roster-edited.ts";
import { gitExec, spawnGit } from "./lib/lean-direct-git.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const sandbox = mkdtempSync(path.join(tmpdir(), "lean-attempts-git-"));
try {
  const repo = path.join(sandbox, "repo");
  mkdirSync(path.join(repo, "tests"), { recursive: true });
  spawnGit(repo, "init", "-q");
  writeFileSync(path.join(repo, "tests/old.test.sh"), "#!/bin/sh\nexit 1\n");
  spawnGit(repo, "add", ".");
  spawnGit(repo, "commit", "-qm", "base");
  const base = spawnGit(repo, "rev-parse", "HEAD");
  spawnGit(repo, "mv", "tests/old.test.sh", "tests/new.test.sh");
  writeFileSync(path.join(repo, "tests/new.test.sh"), "#!/bin/sh\nexit 0\n");
  const exec: Parameters<typeof changedSet>[0] = async (cmd, opts) =>
    (await gitExec(cmd, opts)) as never;
  const changed = await changedSet(exec, repo, base);
  assert(
    changed.includes("tests/old.test.sh") && changed.includes("tests/new.test.sh"),
    `a staged rename remains a deletion and an addition (${changed.join()})`,
  );
  spawnGit(repo, "add", "-A");
  spawnGit(repo, "commit", "-qm", "rename and weaken");
  const edited = await editedTestFiles(exec, repo, base, ["tests/old.test.sh"]);
  assert(
    edited?.join() === "tests/old.test.sh",
    `the edited pre-existing test reader sees the deletion side (${String(edited)})`,
  );
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}

if (failures() !== 0) process.exit(1);
console.log("\nAll lean-direct-attempts git checks passed.");
