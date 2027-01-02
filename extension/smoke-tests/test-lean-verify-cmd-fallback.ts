#!/usr/bin/env bun
/**
 * The committed `.pi/verify-cmd` fallback is a production path, not a test-only
 * dependency injection. These cases drive `ci` with the real git reader and
 * check that the production `ciDeps` reads the command at the requested head.
 */
import { execp } from "../src/exec.ts";
import { directVerifyDeps } from "../src/lean-direct-verify.ts";
import { ciDeps } from "../src/lean/ci-deps.ts";
import { loadWorkConfig } from "../src/lean/config.ts";
import { readyDeps } from "../src/lean/ready.ts";
import { VerifyInfraError } from "../src/lean/verify-types.ts";
import { cleanUp, run } from "./lib/lean-ci-recorder.ts";
import { gate } from "./lib/lean-direct-gate-harness.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const fallback = await run({ verifyCmd: "true", defaultVerifyCmdRead: true });
assert(
  fallback.outcome?.kind === "green",
  `ci reads the committed command at the verified head without injected wiring (${JSON.stringify(fallback.outcome ?? fallback.threw?.message)})`,
);
assert(
  fallback.cmds.includes("true"),
  "the command read from .pi/verify-cmd is the tier that runs",
);

const unreadable = await run({ verifyCmd: "true", verifyCmdFails: true });
assert(
  unreadable.threw instanceof VerifyInfraError &&
    (unreadable.threw.message ?? "").includes("could not read .pi/verify-cmd"),
  `a failed command read is infrastructure, not a missing tier (${String(unreadable.threw?.message ?? unreadable.outcome)})`,
);
assert(unreadable.outcome === undefined, "a failed read produces no missing-tier verdict");

const { dir, cleanup } = tempGitRepo("issue-2803-reader");
try {
  const base = worktreeCommit(dir, {
    ".pi/work.json": JSON.stringify({ version: 1, verify: { test: "true {file}" } }),
    ".pi/verify-cmd": "# base command\nbase-command\n",
  });
  const head = worktreeCommit(dir, { ".pi/verify-cmd": "# head command\nhead-command\n" });
  const deps = ciDeps();
  assert(
    typeof deps.readVerifyCmd === "function",
    "production ciDeps supplies the .pi/verify-cmd reader by default",
  );
  assert(
    (await deps.readVerifyCmd?.(dir, head)) === "head-command",
    "the production reader reads .pi/verify-cmd at the requested head",
  );
  assert(
    (await deps.readVerifyCmd?.(dir, base)) === "base-command",
    "the same reader can read the base commit for ready",
  );
  const direct = directVerifyDeps();
  assert(
    (await direct.readVerifyCmd?.(dir, head)) === "head-command",
    "the direct gate's production deps supply the same reader",
  );
  const ready = readyDeps(false);
  assert(
    (await ready.readVerifyCmd?.(dir, base)) === "base-command",
    "ready's production deps read the fallback at the base",
  );
  const withoutBaseFallback = await loadWorkConfig(execp, dir, head, false);
  assert(
    withoutBaseFallback.verify.full === undefined,
    "step config loading can leave the fallback to the verified-head reader",
  );
} finally {
  cleanup();
}

const direct = await gate(
  {},
  {
    verify: { fast: "lint", full: "" },
    baseFiles: { ".pi/verify-cmd": "full-command\n" },
  },
);
assert(
  direct.runs.includes("full@head") && direct.verify.verdict === "green",
  `the direct gate uses the same committed-command fallback (${direct.runs}; ${direct.verify.reason ?? ""})`,
);

cleanUp();
cleanupRoots();
process.exit(exit);
