import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createVerbHost } from "../src/headless/host.ts";
import { type MergeCheckSeams, runMergeCheckVerb } from "../src/headless/merge-check.ts";
import type { VerbContext, VerbOutcome } from "../src/headless/verb.ts";
import type { FactRunner } from "../src/merge-check/check.ts";
import type { Fact, FactName } from "../src/merge-check/types.ts";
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
    "-m",
    "change",
  ]);
}
function fixture(hold = false, withDeps = false): string {
  const repo = trackedTempDir("merge-check-verb-test-");
  git(repo, ["init", "-q", "-b", "main"]);
  if (withDeps) {
    writeFileSync(path.join(repo, "package.json"), '{"name":"fixture","version":"1.0.0"}\n');
    writeFileSync(path.join(repo, ".gitignore"), "node_modules/\n");
    mkdirSync(path.join(repo, "node_modules", "fixture-dep"), { recursive: true });
    writeFileSync(path.join(repo, "node_modules", "fixture-dep", "index.js"), "module.exports = 1;\n");
  }
  writeFileSync(path.join(repo, "base.txt"), "base\n");
  commit(repo);
  git(repo, ["checkout", "-q", "-b", "feature"]);
  const file = hold ? ".pi/work.json" : "feature.txt";
  const at = path.join(repo, file);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, hold ? '{"version":1}\n' : "feature\n");
  commit(repo);
  return repo;
}
function fact(name: FactName, state: Fact["state"] = "ok"): Fact {
  return {
    name,
    state,
    why: `${name} ${state}`,
    seconds: 0,
    detail: {
      output: `${name} full output`,
      attempts: [{ tree: "merged", attempt: 1, output: `${name} attempt output` }],
    },
  };
}
function runner(name: FactName, state: Fact["state"] = "ok", seen?: string[]): FactRunner {
  return async (_input, tree) => {
    seen?.push(tree.scratchRepo);
    return fact(name, state);
  };
}
function context(repo: string): VerbContext {
  return { repoRoot: repo, host: createVerbHost(() => undefined) };
}
async function verb(
  repo: string,
  seams: MergeCheckSeams = {},
  extra: string[] = [],
): Promise<VerbOutcome> {
  return await runMergeCheckVerb(
    ["--base", "main", "--head", "feature", "--ci", "green", "--check", "true", ...extra],
    context(repo),
    seams,
  );
}

const clean = fixture();
const seen: string[] = [];
const evidence = trackedTempDir("merge-check-evidence-test-");
const pass = await verb(
  clean,
  {
    run: runner("run", "ok", seen),
    review: runner("review", "ok", seen),
  },
  ["--evidence", evidence],
);
assert(pass.exitCode === 0 && pass.doc?.verdict === "pass", "verb passes with all facts green");
assert(seen.length === 2 && seen[0] !== seen[1], "run and review receive separate scratch trees");
assert(
  readFileSync(path.join(evidence, "result.json"), "utf8").includes('"verdict": "pass"'),
  "result.json is written",
);
const printed = JSON.stringify(pass.doc);
const resultJson = readFileSync(path.join(evidence, "result.json"), "utf8");
assert(
  !printed.includes("full output") &&
    !printed.includes("attempt output") &&
    !resultJson.includes('"output"'),
  "the printed document and result.json omit raw output",
);
for (const name of ["merge", "person", "ci", "full", "run", "review"] as const) {
  const json = readFileSync(path.join(evidence, `${name}.json`), "utf8");
  assert(!json.includes('"output"'), `${name}.json omits output and attempt output`);
}
assert(
  readFileSync(path.join(evidence, "run.log"), "utf8").includes("run full output") &&
    readFileSync(path.join(evidence, "run.log"), "utf8").includes("run attempt output"),
  "fact and attempt output are written in full to the log",
);

const provisionedRepo = fixture(false, true);
writeFileSync(path.join(provisionedRepo, "regression.txt"), "regression\n");
commit(provisionedRepo);
const provisioned = await verb(
  provisionedRepo,
  { run: runner("run"), review: runner("review") },
  [
    "--check",
    "test -f node_modules/fixture-dep/index.js && test ! -f regression.txt",
  ],
);
const provisionedFull = (provisioned.doc?.facts as Fact[] | undefined)?.find(
  (fact) => fact.name === "full",
);
assert(
  provisioned.exitCode === 10 && provisionedFull?.state === "failed",
  "later and base full-check trees are provisioned from the input repository",
);
assert(
  (provisionedFull?.detail?.attempts as { tree?: string }[] | undefined)?.some(
    (attempt) => attempt.tree === "base",
  ) === true,
  "the red merged check reaches a provisioned base tree",
);

const held = await verb(fixture(true), { run: runner("run"), review: runner("review") });
assert(held.exitCode === 20 && held.doc?.verdict === "hold", "a person hold exits 20");
const red = await verb(clean, {}, ["--ci", "red"]);
assert(
  red.exitCode === 10 &&
    (red.doc?.facts as Fact[]).find((f) => f.name === "ci")?.state === "failed",
  "caller red CI is a failed fact",
);
const pending = await verb(clean, {}, ["--ci", "pending"]);
assert(
  pending.exitCode === 10 &&
    (pending.doc?.facts as Fact[]).find((f) => f.name === "ci")?.state === "unavailable",
  "pending CI is unavailable",
);

const failures: [FactName, MergeCheckSeams][] = [
  ["merge", { makeMergedTree: async () => ({ fact: fact("merge", "failed") }) }],
  ["person", { personFact: async () => fact("person", "failed") }],
  ["ci", { ciFact: async () => fact("ci", "failed") }],
  ["full", { fullFact: async () => fact("full", "failed") }],
  ["run", { run: runner("run", "failed"), review: runner("review") }],
  ["review", { run: runner("run"), review: runner("review", "failed") }],
];
for (const [name, seams] of failures) {
  const out = await verb(clean, { run: runner("run"), review: runner("review"), ...seams });
  const facts = out.doc?.facts as Fact[] | undefined;
  assert(out.exitCode === 10 && out.doc?.verdict === "no", `${name} failure exits 10`);
  assert(facts?.find((f) => f.name === name)?.state === "failed", `${name} failure is retained`);
}
const bad = await runMergeCheckVerb(["--base", "main"], context(clean));
assert(bad.exitCode === 40, "missing head is a bad-argument refusal");
const unknown = await runMergeCheckVerb(["--unknown"], context(clean));
assert(unknown.exitCode === 40, "unknown flags are refused");
const crashed = await verb(clean, {
  check: async () => {
    throw new Error("boom");
  },
});
assert(crashed.exitCode === 30, "an unexpected verb failure exits 30");
process.exit(exit);
