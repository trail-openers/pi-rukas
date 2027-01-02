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
import { readySetup } from "../src/lean/ready-setup.ts";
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

const callerHead = await run({
  workJson: { version: 1, verify: { test: "true {file}" } },
  verifyCmd: "head-command",
  defaultVerifyCmdRead: true,
  productionConfig: true,
  callerVerify: { full: "caller-command" },
});
assert(
  callerHead.outcome?.kind === "green" &&
    callerHead.cmds.includes("head-command") &&
    !callerHead.cmds.includes("caller-command"),
  `an active caller scope cannot replace the verified-head fallback (${callerHead.cmds.join(", ")})`,
);

const callerBase = await run({
  workJson: { version: 1, verify: { test: "true {file}" } },
  baseVerifyCmd: "base-command",
  verifyCmd: "head-command",
  defaultVerifyCmdRead: true,
  productionConfig: true,
  callerVerify: { full: "caller-command" },
});
assert(
  callerBase.outcome?.kind === "green" && callerBase.cmds.includes("head-command"),
  `a caller scope still uses the head command when the base also has a fallback (${callerBase.cmds.join(", ")})`,
);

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

{
  const { dir, cleanup } = tempGitRepo("issue-2803-tree");
  try {
    const base = worktreeCommit(dir, { ".pi/verify-cmd/keep": "x\n" });
    const deps = ciDeps();
    assert(
      (await deps.readVerifyCmd?.(dir, base)) === undefined,
      "a directory at .pi/verify-cmd is absent, never a tree listing command",
    );
    const setup = await readySetup(
      async () => ({
        version: 1 as const,
        autoMerge: false,
        budgets: {},
        verify: { test: "pytest {file}" },
      }),
      true,
      {},
      () => deps.readVerifyCmd?.(dir, base) ?? Promise.resolve(undefined),
    );
    assert(
      "rule" in setup && /no full verify tier/.test(setup.rule),
      `ready rejects a non-blob fallback as a missing tier (${JSON.stringify(setup)})`,
    );
  } finally {
    cleanup();
  }
}

{
  const { dir, cleanup } = tempGitRepo("issue-2803-gitlink");
  try {
    const base = worktreeCommit(dir, { README: "x\n" });
    await execp("git", {
      argv: ["update-index", "--add", "--cacheinfo", `160000,${base},.pi/verify-cmd`],
      cwd: dir,
    });
    await execp("git", { argv: ["commit", "-q", "-m", "gitlink"], cwd: dir });
    const head = (await execp("git", { argv: ["rev-parse", "HEAD"], cwd: dir })).stdout.trim();
    assert(
      (await ciDeps().readVerifyCmd?.(dir, head)) === undefined,
      "a gitlink at .pi/verify-cmd is absent, never a commit command",
    );
  } finally {
    cleanup();
  }
}

const changedCi = await run({
  verifyCmd: "head-tier",
  baseVerifyCmd: "base-tier",
  defaultVerifyCmdRead: true,
  tierExit: 1,
  tierStdout: "FAIL src/math.test.ts > adds two numbers\n",
  baseTierOutput: "FAIL src/math.test.ts > adds two numbers\n",
});
assert(
  changedCi.outcome?.kind === "green" && changedCi.cmds.includes("base-tier"),
  `ci excuses a red head over the BASE fallback command, not the head command (${JSON.stringify(changedCi.outcome ?? changedCi.threw?.message)}; ${changedCi.cmds.join(", ")})`,
);

const changedDirect = await gate(
  { "full@head": { code: 1, out: "FAILED head\n" } },
  {
    verify: { fast: "lint", full: "" },
    baseFiles: { ".pi/verify-cmd": "base-command\n" },
    fallbackCommands: { base: "base-command", head: "head-command" },
  },
);
assert(
  changedDirect.commands.includes("head-command") &&
    changedDirect.commands.includes("base-command"),
  `the direct gate probes the base fallback command (${changedDirect.commands.join(", ")})`,
);

const callerDirect = await gate(
  {},
  {
    verify: { fast: "lint", full: "" },
    fallbackCommands: { base: "", head: "head-command" },
    callerVerify: { full: "caller-command" },
  },
);
assert(
  callerDirect.commands.includes("head-command") &&
    !callerDirect.commands.includes("caller-command"),
  `the direct gate also prefers the head fallback in a caller scope (${callerDirect.commands.join(", ")})`,
);

cleanUp();
cleanupRoots();
process.exit(exit);
