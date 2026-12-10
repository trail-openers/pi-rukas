#!/usr/bin/env bun
/**
 * The plan fixture's two roots must stay two different things.
 *
 * `REPO` (plan-cache-fixture.ts) is the project root every plan test names, and the
 * real (unstubbed) git-state lookup resolves it with
 * `git -C <repoRoot> rev-parse --path-format=absolute --git-common-dir`. Make it a
 * temp directory and that lookup answers nothing: the canary in
 * test-plan-investigation-cache.ts goes red and, worse, a future change could make
 * it silently green by stubbing the lookup away. So this pins the precondition
 * itself — the checkout is a checkout — beside the consumers that need it.
 *
 * `FILING_ROOT` is the opposite: it must NEVER be a checkout, because a filing
 * writes its kept spec under `<repoRoot>/.pi/work-state/plan-dropped/plan-kept/`
 * and a checkout root leaves that tree untracked in the developer's working tree.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { FILING_ROOT, REPO } from "./plan-cache-fixture.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const git = (args: string[], cwd: string): string | undefined => {
  try {
    // stderr is piped, never inherited: a probe that is EXPECTED to fail (the temp
    // root is not a repo) must not print `fatal: not a git repository` into the
    // suite's output. stdio "ignore" would also silence stdout, which is the answer.
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  } catch {
    return undefined;
  }
};

const commonDir = git(["rev-parse", "--path-format=absolute", "--git-common-dir"], REPO);
assert(
  !!commonDir && existsSync(commonDir),
  `REPO is a git checkout — the real git-state lookup resolves it (${String(commonDir)})`,
);
assert(
  git(["rev-parse", "HEAD"], REPO) !== undefined,
  "REPO has a HEAD, so a plan run there has an origin SHA to key its cache on",
);

const filingRoot = await FILING_ROOT;
assert(
  path.isAbsolute(filingRoot) && filingRoot !== REPO,
  `FILING_ROOT is a separate absolute path (${filingRoot})`,
);
assert(
  git(["rev-parse", "--path-format=absolute", "--git-common-dir"], filingRoot) === undefined,
  "FILING_ROOT is not a checkout, so a filing's .pi/ artefacts cannot land in the working tree",
);

process.exit(exit);
