#!/usr/bin/env bun
/**
 * A refusal no scratch dir can take is marked under the child's working directory, which may sit in a
 * lean run's worktree. Git must not list that marker: it was committed into a change, and one written
 * later stopped the publish of a green change (#3454).
 */
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { appendWriteFenceRefusal, unscratchedDir } from "../src/write-fence-log.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const repo = mkdtempSync(path.join(tmpdir(), "write-fence-marker-"));
try {
  const git = (...argv: string[]) => execFileSync("git", argv, { cwd: repo, encoding: "utf8" });
  git("init", "-q");
  const cwd = path.join(repo, "package");
  mkdirSync(cwd);
  appendWriteFenceRefusal(undefined, { tool: "write", path: "x", reason: "r", at: 1 }, cwd);
  const marked = readdirSync(unscratchedDir(cwd)).filter((n) => n.startsWith("write-fence-"));
  assert(marked.length === 1, "the refusal is still marked");
  assert(
    git("status", "--porcelain", "--untracked-files=all") === "",
    "git lists nothing, from a package directory of a project that ignores nothing",
  );

  const planted = path.join(repo, "planted");
  const outside = path.join(repo, "outside.txt");
  writeFileSync(outside, "kept");
  mkdirSync(unscratchedDir(planted), { recursive: true });
  symlinkSync(outside, path.join(unscratchedDir(planted), ".gitignore"));
  appendWriteFenceRefusal(undefined, { tool: "write", path: "x", reason: "r", at: 1 }, planted);
  assert(readFileSync(outside, "utf8") === "kept", "a planted link is not written through");
  assert(
    readdirSync(unscratchedDir(planted)).some((n) => n.startsWith("write-fence-")),
    "and the refusal is marked all the same",
  );
} finally {
  rmSync(repo, { recursive: true, force: true });
}
console.log(failures() === 0 ? "✓ test-write-fence-marker-ignored" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);
