import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fullFact } from "../src/merge-check/full.ts";
import { closeScratchTree, makeMergedTree } from "../src/merge-check/merge.ts";
import type { Fact, MergedTree } from "../src/merge-check/types.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";

gitTestEnv();
const env = gitTestEnv();
function git(repo: string, args: string[]): void {
  execFileSync("git", ["-C", repo, ...args], { env, stdio: "ignore" });
}
function commit(repo: string): void {
  git(repo, ["add", "-A"]);
  git(repo, [
    "-c",
    "user.name=fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "change",
  ]);
}
async function fixture(
  headFile?: string,
  full?: string,
  checkScript = false,
): Promise<{ repo: string; tree: MergedTree }> {
  const repo = trackedTempDir("merge-check-full-test-");
  git(repo, ["init", "-q", "-b", "main"]);
  writeFileSync(path.join(repo, "base.txt"), "base\n");
  if (checkScript) writeFileSync(path.join(repo, "check.sh"), 'touch "$2"\ntest -d "$1"\n');
  if (full !== undefined) {
    mkdirSync(path.join(repo, ".pi"), { recursive: true });
    writeFileSync(
      path.join(repo, ".pi", "work.json"),
      `${JSON.stringify({ version: 1, verify: { full } })}\n`,
    );
  }
  commit(repo);
  git(repo, ["checkout", "-q", "-b", "feature"]);
  if (headFile !== undefined) {
    const at = path.join(repo, headFile);
    mkdirSync(path.dirname(at), { recursive: true });
    writeFileSync(at, "change\n");
  }
  commit(repo);
  const merged = await makeMergedTree({
    repoRoot: repo,
    base: "main",
    head: "feature",
    ticket: "",
  });
  assert(merged.tree !== undefined, "full-check fixture merges");
  if (merged.tree === undefined) throw new Error("full-check fixture did not merge");
  return { repo, tree: merged.tree };
}
async function run(command: string, headFile?: string): Promise<Fact> {
  const { repo, tree } = await fixture(headFile);
  try {
    return await fullFact(
      { repoRoot: repo, base: "main", head: "feature", ticket: "", checkCommand: command },
      tree,
    );
  } finally {
    closeScratchTree(tree);
  }
}
async function configuredRun(
  command: string,
  headFile?: string,
  checkScript = false,
): Promise<Fact> {
  const { repo, tree } = await fixture(headFile, command, checkScript);
  try {
    return await fullFact({ repoRoot: repo, base: "main", head: "feature", ticket: "" }, tree);
  } finally {
    closeScratchTree(tree);
  }
}
function attempts(fact: Fact): unknown[] {
  return (fact.detail?.attempts as unknown[] | undefined) ?? [];
}

const green = await run("true");
assert(green.state === "ok" && attempts(green).length === 1, "a green full check runs once");
const mark = path.join(trackedTempDir("merge-check-full-retry-"), "mark");
const retry = await run(`if test -f ${mark}; then exit 0; else touch ${mark}; exit 1; fi`);
assert(retry.state === "ok" && attempts(retry).length === 2, "a red full check is retried once");
const stale = await run("if test -f .retry; then exit 0; else touch .retry; exit 1; fi");
assert(stale.state !== "ok", "what the first run left in its tree does not make the retry pass");
const regression = await run("test ! -f regression.txt", "regression.txt");
assert(
  regression.state === "failed" && attempts(regression).length === 3,
  "merged red with base green is failed",
);
const oldRed = await run("exit 7");
assert(
  oldRed.state === "unavailable" && oldRed.why === "main is red already",
  "same red on base is unavailable",
);
assert(attempts(oldRed).length === 3, "same-red attribution runs merged twice and base once");
const changed = await run(
  "if test -f regression.txt; then exit 2; else exit 3; fi",
  "regression.txt",
);
assert(changed.state === "failed", "different base and merged exits are a regression");
const placeholder = await configuredRun(
  `sh -c 'touch "$2"; test ! -f "$1/regression.txt"' _ {dir} {report}`,
  "regression.txt",
);
assert(
  placeholder.state === "failed" && attempts(placeholder).length === 3,
  "verify.full renders both {dir} and {report} for merged and base runs",
);
const output = regression.detail?.output as string | undefined;
assert(
  output?.includes("[merged 1]") && output?.includes("[base 1]"),
  "full fact retains complete attempt output",
);

{
  const oldTmp = process.env.TMPDIR;
  const parent = trackedTempDir("merge-check-full-space-");
  const scratch = path.join(parent, "scratch with spaces");
  mkdirSync(scratch, { recursive: true });
  process.env.TMPDIR = scratch;
  try {
    const spaced = await configuredRun("sh check.sh {dir} {report}", undefined, true);
    assert(
      spaced.state === "ok",
      `both placeholders survive a scratch path containing spaces (${spaced.why})`,
    );
  } finally {
    if (oldTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = oldTmp;
  }
}
process.exit(exit);
