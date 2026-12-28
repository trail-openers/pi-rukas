import { execFileSync } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runMergeCheck } from "../src/merge-check/check.ts";
import {
  closeScratchTree,
  makeMergedTree,
  openScratchTree,
} from "../src/merge-check/merge.ts";
import type { Fact, FactName } from "../src/merge-check/types.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";

gitTestEnv();
const env = gitTestEnv();
const scratchRoot = trackedTempDir("merge-check-cleanup-root-");
const repo = trackedTempDir("merge-check-cleanup-repo-");
process.env.TMPDIR = scratchRoot;
function git(cwd: string, args: string[]): void {
  execFileSync("git", ["-C", cwd, ...args], { env, stdio: "ignore" });
}
function commit(message: string): void {
  git(repo, ["add", "-A"]);
  git(repo, [
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-q",
    "-m",
    message,
  ]);
}
function put(file: string, text: string): void {
  writeFileSync(path.join(repo, file), text);
}
function fact(name: FactName, state: Fact["state"] = "ok"): Fact {
  return { name, state, why: `${name} ${state}`, seconds: 0 };
}
const run = async (name: FactName): Promise<Fact> => fact(name);
const input = {
  repoRoot: repo,
  base: "main",
  head: "feature",
  ticket: "",
  ci: "green" as const,
  checkCommand: "true",
};
function empty(label: string): void {
  const leftovers = readdirSync(scratchRoot).filter((name) => name.startsWith("merge-check-"));
  assert(
    leftovers.length === 0,
    `${label}: every scratch directory was removed (${JSON.stringify(leftovers)})`,
  );
}

git(repo, ["init", "-q", "-b", "main"]);
put("base.txt", "base\n");
commit("base");
git(repo, ["checkout", "-q", "-b", "feature"]);
put("feature.txt", "feature\n");
commit("feature");

await runMergeCheck(input, { run: (i) => run("run"), review: (i) => run("review") });
empty("success");

await runMergeCheck(input, {
  run: (i) => run("run"),
  review: (i) => run("review"),
  personFact: async () => fact("person", "failed"),
});
empty("early failure");

await runMergeCheck(input, {
  run: (i) => run("run"),
  review: (i) => run("review"),
  personFact: async () => {
    throw new Error("person threw");
  },
});
empty("early throw");

await runMergeCheck(input, {
  run: async () => {
    throw new Error("run threw");
  },
  review: (i) => run("review"),
});
empty("later throw");

await runMergeCheck(
  { ...input, checkCommand: "exit 7" },
  { run: (i) => run("run"), review: (i) => run("review") },
);
empty("base attribution");

const evidenceFile = path.join(repo, "evidence-file");
writeFileSync(evidenceFile, "not a directory\n");
let threw = false;
try {
  await runMergeCheck(
    { ...input, evidenceDir: evidenceFile },
    { run: (i) => run("run"), review: (i) => run("review") },
  );
} catch {
  threw = true;
}
assert(threw, "an evidence write failure is thrown");
empty("throw during finish");

const merged = await makeMergedTree(input);
assert(merged.tree !== undefined, "cleanup fixture merges");
if (merged.tree !== undefined) {
  let openThrew = false;
  try {
    await openScratchTree(merged.tree, "bad-ref", "does-not-exist", repo);
  } catch {
    openThrew = true;
  } finally {
    closeScratchTree(merged.tree);
  }
  assert(openThrew, "an invalid scratch ref is refused");
}
empty("scratch open failure");

git(repo, ["checkout", "-q", "feature"]);
put("conflict.txt", "feature\n");
commit("feature conflict");
git(repo, ["checkout", "-q", "main"]);
put("conflict.txt", "main\n");
commit("main conflict");
const conflict = await makeMergedTree(input);
assert(conflict.fact.state === "failed" && conflict.tree === undefined, "conflict is refused");
empty("merge failure");

process.exit(exit);
