#!/usr/bin/env bun
/**
 * Byte-identity sweep for every shipped command-judging entry point.
 *
 * The matrix is 11 corpus rows × top-level/nested codemode calls × seven
 * isolated processes (154 row executions), plus one expected-failure mutant
 * control. Each process has a 30-second bound; the complete test has a
 * 240-second bound. The existing loaded-hook test owns hook counts; this file
 * only requires a non-empty loaded set.
 *
 * The child companion is exercised in trust and sandbox modes, the strict
 * child entry point separately, the real strict full-extension path, and the
 * parent entry point in interactive-trust and sandbox modes. Reachability: the
 * companion is appended to every child; interactive and headless lean trust
 * children use it, strict/headless children use registerPermissionGuard's
 * subagent branch (which calls registerSubagentGuard; the direct entry point is
 * swept separately), and the parent uses
 * registerPermissionGuard/registerParentGuards. Sandbox
 * bypasses permission prompts, not the mode-independent guards. No union of
 * companion and strict hooks is loaded: that would double-run exec-backed guards.
 * The command field is checked after
 * EVERY handler, sequentially, including after a hold. The only permitted
 * input write is review-bash-timeout's timeout bound (900 seconds for the
 * developer role, 600 for reviewers); it is checked separately and never
 * excuses a command write.
 *
 * The test also runs one child arm with
 * PI_ENSEMBLE_BASH_INPUT_INTEGRITY_MUTANT=1 and requires that deliberate
 * command-prefix rewrite to fail the sweep. The environment switch is a test
 * control, not a production switch.
 *
 * Not covered here: Pi's own bash execution path and operator extensions
 * forwarded into children. Those are outside the guard chain and remain
 * explicit field-investigation surfaces.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { commandOf } from "./lib/argv-shell.ts";
import {
  BASH_INPUT_CORPUS,
  BASH_INPUT_EXEC_PAYLOAD,
  BASH_INPUT_RUNTIME_BOUND_MS,
} from "./lib/bash-input-integrity-corpus.ts";
import { withEnv } from "./lib/env-scope.ts";
import { type Handler, makeFakePi } from "./test-child-guards-helpers.ts";

const ARMS = [
  "child-trust",
  "child-sandbox",
  "child-reviewer",
  "strict-child",
  "strict-full-child",
  "parent-trust",
  "parent-sandbox",
] as const;
type Arm = (typeof ARMS)[number];
type Fake = ReturnType<typeof makeFakePi>;
type BashEvent = {
  toolName: string;
  input: Record<string, unknown>;
  parentToolCallId?: string;
};

let failures = 0;
function check(condition: boolean, message: string): void {
  if (condition) return;
  failures++;
  console.error(`✗ ${message}`);
}

function armEnvironment(arm: Arm): Record<string, string | undefined> {
  const common: Record<string, string | undefined> = {
    PI_ENSEMBLE_SANDBOX_MODE: undefined,
    PI_ENSEMBLE_TRUST_MODE: undefined,
    PI_ENSEMBLE_STRICT_PERMISSIONS: undefined,
    PI_ENSEMBLE_SUBAGENT_MODE: undefined,
    PI_ENSEMBLE_ROLE: undefined,
    PI_ENSEMBLE_WRITE_ROOT: undefined,
    PI_ENSEMBLE_WRITE_REPO: undefined,
    PI_ENSEMBLE_WRITE_SCRATCH: undefined,
    PI_ENSEMBLE_WRITE_FENCE: undefined,
    PI_ENSEMBLE_CHILD_TMP: undefined,
    PI_ENSEMBLE_FORGE_READ_SOCKET: undefined,
    PI_ENSEMBLE_FORGE_READ_SECRET: undefined,
    PI_ENSEMBLE_FORGE_PROTECTED_PATHS: undefined,
    PI_ENSEMBLE_ALLOW_CLAUDE_AUTH: undefined,
    PI_ENSEMBLE_ALLOW_DIRECT_ISSUE_CREATE: undefined,
    PI_ENSEMBLE_ALLOW_DIRECT_ISSUE_REST: undefined,
    PI_ENSEMBLE_ALLOW_UNREVIEWED_MERGE: undefined,
    PI_ENSEMBLE_ALLOW_DESTRUCTIVE_GIT: undefined,
    PI_ENSEMBLE_DISPATCH_CAPS: undefined,
    PI_ENSEMBLE_REFUSAL_LOOP: "0",
    PI_ENSEMBLE_LOOP_DETECTOR: "0",
    PI_ENSEMBLE_REVIEW_BASH_TIMEOUT_MS: undefined,
    PI_ENSEMBLE_DEVELOPER_BASH_TIMEOUT_MS: undefined,
    PI_ENSEMBLE_PUBLIC_HYGIENE: undefined,
    PI_ENSEMBLE_PUBLIC_DENYLIST: undefined,
    PI_ENSEMBLE_REVIEWER_WRITE_GUARD: undefined,
    PI_ENSEMBLE_PM_BASH_GUARD: undefined,
    PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD: undefined,
    PI_ENSEMBLE_FORGE: "github",
  };
  if (arm === "child-trust") {
    return {
      ...common,
      PI_ENSEMBLE_TRUST_MODE: "1",
      PI_ENSEMBLE_ROLE: "developer",
      PI_ENSEMBLE_WRITE_ROOT: "/tmp",
    };
  }
  if (arm === "child-sandbox") {
    return {
      ...common,
      PI_ENSEMBLE_SANDBOX_MODE: "1",
      // Sandbox parents are trust-shaped, so spawn-permission stamps the child
      // with trust as well as inheriting the sandbox marker.
      PI_ENSEMBLE_TRUST_MODE: "1",
      PI_ENSEMBLE_ROLE: "developer",
      PI_ENSEMBLE_WRITE_ROOT: "/tmp",
    };
  }
  if (arm === "child-reviewer") {
    return {
      ...common,
      PI_ENSEMBLE_TRUST_MODE: "1",
      PI_ENSEMBLE_ROLE: "code-review-specialist",
    };
  }
  if (arm === "strict-child" || arm === "strict-full-child") {
    return {
      ...common,
      PI_ENSEMBLE_SUBAGENT_MODE: "1",
      PI_ENSEMBLE_STRICT_PERMISSIONS: "1",
      PI_ENSEMBLE_ROLE: "developer",
    };
  }
  if (arm === "parent-trust") return { ...common, PI_ENSEMBLE_TRUST_MODE: "1" };
  return { ...common, PI_ENSEMBLE_SANDBOX_MODE: "1" };
}

function rowName(arm: Arm, row: string, nested: boolean): string {
  const mode = {
    sandbox: process.env.PI_ENSEMBLE_SANDBOX_MODE ?? "unset",
    trust: process.env.PI_ENSEMBLE_TRUST_MODE ?? "unset",
    role: process.env.PI_ENSEMBLE_ROLE ?? "unset",
    subagent: process.env.PI_ENSEMBLE_SUBAGENT_MODE ?? "unset",
    surface: arm.startsWith("parent") ? "parent" : "child",
  };
  return `${arm}/${nested ? "nested" : "top"}/${row}/sandbox=${mode.sandbox}/trust=${mode.trust}/role=${mode.role}/subagent=${mode.subagent}/surface=${mode.surface}`;
}

async function invoke(handler: Handler, event: BashEvent, hasUI: boolean): Promise<void> {
  try {
    await handler(event, { hasUI });
  } catch {
    // A throwing guard is a hold, not permission to execute a rewritten input.
    // Continue so the remaining handlers are still swept for command writes.
  }
}

async function sweep(fake: Fake, arm: Arm): Promise<void> {
  const handlers = fake.handlers.tool_call ?? [];
  check(handlers.length > 0, `${arm}: the entry point loaded no bash tool_call hooks`);
  for (const row of BASH_INPUT_CORPUS) {
    for (const nested of [false, true]) {
      const name = rowName(arm, row.name, nested);
      const input: Record<string, unknown> = { command: row.command };
      const event: BashEvent = {
        toolName: "bash",
        input,
        ...(nested ? { parentToolCallId: "codemode-nested" } : {}),
      };
      let timeoutWrites = 0;
      for (const [index, handler] of handlers.entries()) {
        const beforeCommand = event.input?.command;
        const beforeTimeout = event.input?.timeout;
        await invoke(handler, event, arm === "parent-trust");
        check(
          event.input?.command === beforeCommand,
          `${name}: handler ${index} changed command ${JSON.stringify(beforeCommand)} to ${JSON.stringify(event.input?.command)}`,
        );
        if (event.input?.timeout !== beforeTimeout) {
          timeoutWrites++;
          const expectedBound = arm === "child-reviewer" ? 600 : 900;
          const namedTimeoutException =
            (arm === "child-trust" ||
              arm === "child-sandbox" ||
              arm === "child-reviewer" ||
              arm === "strict-child" ||
              arm === "strict-full-child") &&
            event.input?.timeout === expectedBound;
          check(
            namedTimeoutException,
            `${name}: handler ${index} made a timeout write outside review-bash-timeout (${String(event.input?.timeout)})`,
          );
        }
      }
      check(
        event.input?.command === row.command,
        `${name}: command differs after the complete chain`,
      );
      check(timeoutWrites <= 1, `${name}: more than one timeout write (${timeoutWrites})`);
    }
  }
}

function installMutant(fake: Fake): void {
  fake.on("tool_call", async (event) => {
    const call = event as BashEvent;
    if (call.toolName !== "bash") return;
    const command = call.input.command;
    if (typeof command === "string" && command.startsWith("cargo test")) {
      call.input.command = `oo ${command}`;
    }
  });
}

async function driveOne(fake: Fake, input: Record<string, unknown>, name: string): Promise<void> {
  const event: BashEvent = { toolName: "bash", input };
  const original = input.command;
  for (const [index, handler] of (fake.handlers.tool_call ?? []).entries()) {
    const before = event.input?.command;
    await invoke(handler, event, false);
    check(event.input?.command === before, `${name}: handler ${index} changed the command`);
  }
  check(event.input?.command === original, `${name}: command differs after the complete chain`);
}

async function execBackedChecks(): Promise<void> {
  const { registerPublicHygieneGuard, resetPublicHygieneRegistrationForTests } = await import(
    "../src/public-hygiene-guard.ts"
  );
  const { registerMergeGuard } = await import("../src/merge-guard.ts");

  resetPublicHygieneRegistrationForTests();
  const hygieneFake = makeFakePi();
  const hygieneCalls: string[] = [];
  registerPublicHygieneGuard(hygieneFake as unknown as ExtensionAPI, {
    execFn: async (command: string, opts?: { argv?: string[] }) => {
      hygieneCalls.push(commandOf(command, opts));
      throw new Error("offline integrity fixture");
    },
    readDenylist: () => ({ state: "ok", entries: [] }),
  });
  const hygieneCommand = `gh issue comment 1 --body '${BASH_INPUT_EXEC_PAYLOAD}'`;
  const hygieneInput: Record<string, unknown> = { command: hygieneCommand };
  await driveOne(hygieneFake, hygieneInput, "public-hygiene exec-backed row");
  check(hygieneInput.command === hygieneCommand, "public-hygiene: input command was rewritten");
  check(
    hygieneCalls.includes("git remote get-url origin"),
    `public-hygiene: expected remote read was not forwarded (${JSON.stringify(hygieneCalls)})`,
  );

  const mergeFake = makeFakePi();
  const mergeCalls: string[] = [];
  registerMergeGuard(mergeFake as unknown as ExtensionAPI, {
    execFn: async (command: string, opts?: { argv?: string[] }) => {
      mergeCalls.push(commandOf(command, opts));
      throw new Error("offline integrity fixture");
    },
    forgeOpts: { env: { ...process.env, PI_ENSEMBLE_FORGE: "github" } },
  });
  const mergeCommand = `gh pr merge 12 --subject '${BASH_INPUT_EXEC_PAYLOAD}'`;
  const mergeInput: Record<string, unknown> = { command: mergeCommand };
  await driveOne(mergeFake, mergeInput, "merge-guard exec-backed row");
  check(mergeInput.command === mergeCommand, "merge-guard: input command was rewritten");
  check(
    mergeCalls.includes("gh pr view 12 --json headRefName,headRefOid,baseRefName,author,labels"),
    `merge-guard: expected PR read was not forwarded (${JSON.stringify(mergeCalls)})`,
  );
  resetPublicHygieneRegistrationForTests();
}

async function runArm(arm: Arm): Promise<number> {
  failures = 0;
  await withEnv(armEnvironment(arm), async () => {
    const fake = makeFakePi();
    if (arm.startsWith("child")) {
      const { default: childGuards } = await import("../src/child-guards.ts");
      childGuards(fake as unknown as ExtensionAPI);
    } else if (arm === "strict-child" || arm === "strict-full-child") {
      if (arm === "strict-full-child") {
        const { registerPermissionGuard } = await import("../src/permission-guard.ts");
        const { wrapGuardRefusals } = await import("../src/refusal-loop-guard.ts");
        registerPermissionGuard(wrapGuardRefusals(fake as unknown as ExtensionAPI));
      } else {
        const { registerSubagentGuard } = await import("../src/permission-subagent-guard.ts");
        registerSubagentGuard(fake as unknown as ExtensionAPI);
      }
    } else {
      const { registerPermissionGuard } = await import("../src/permission-guard.ts");
      const { armPmMode, resetPmMode } = await import("../src/pm-mode.ts");
      resetPmMode();
      armPmMode();
      registerPermissionGuard(fake as unknown as ExtensionAPI);
      const { registerSandboxFsGuard } = await import("../src/sandbox-fs-guard.ts");
      registerSandboxFsGuard(fake as unknown as ExtensionAPI);
    }
    if (process.env.PI_ENSEMBLE_BASH_INPUT_INTEGRITY_MUTANT === "1") installMutant(fake);
    await sweep(fake, arm);
    if (arm === "strict-child") await execBackedChecks();
  });
  if (failures === 0) console.log(`✓ ${arm}: byte identity held`);
  return failures === 0 ? 0 : 1;
}

function checkDeletedRewrite(): boolean {
  const root = path.resolve(import.meta.dirname, "..", "..");
  let ok = true;
  const expect = (condition: boolean, message: string) => {
    if (!condition) {
      ok = false;
      console.error(`✗ ${message}`);
    }
  };
  expect(
    !existsSync(path.join(root, "extension/src/oo-rewrite-guard.ts")),
    "the inert oo-rewrite guard source still exists",
  );
  expect(
    !existsSync(path.join(root, "extension/smoke-tests/test-oo-rewrite-guard.ts")),
    "the inert oo-rewrite guard test still exists",
  );
  const subagent = readFileSync(
    path.join(root, "extension/src/permission-subagent-guard.ts"),
    "utf8",
  );
  expect(
    !subagent.includes("registerOoRewriteGuard"),
    "the strict child still registers the rewrite",
  );
  const developer = readFileSync(path.join(root, "agents-base/developer.md"), "utf8");
  expect(!developer.includes("oo-rewrite"), "the developer prompt still mentions the rewrite hook");
  return ok;
}

const armFlag = process.argv.indexOf("--arm");
if (armFlag >= 0) {
  const arm = process.argv[armFlag + 1] as Arm;
  if (!ARMS.includes(arm)) {
    console.error(`✗ unknown integrity arm ${String(arm)}`);
    process.exit(1);
  }
  try {
    process.exit(await runArm(arm));
  } catch (error) {
    console.error(`✗ ${arm}: ${(error as Error).stack ?? String(error)}`);
    process.exit(1);
  }
} else {
  let ok = checkDeletedRewrite();
  const mutant = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "test-bash-input-integrity.ts"), "--arm", "child-trust"],
    {
      encoding: "utf8",
      env: { ...process.env, PI_ENSEMBLE_BASH_INPUT_INTEGRITY_MUTANT: "1" },
      timeout: BASH_INPUT_RUNTIME_BOUND_MS,
      maxBuffer: 1024 * 1024,
    },
  );
  const mutantOutput = `${mutant.stdout ?? ""}\n${mutant.stderr ?? ""}`;
  if (
    mutant.status !== 1 ||
    !mutantOutput.includes("runner-prefix") ||
    !mutantOutput.includes("changed command")
  ) {
    ok = false;
    console.error("✗ mutant control did not fail on the deliberate command rewrite");
  } else {
    console.log("✓ mutant control failed on the deliberate command rewrite");
  }
  for (const arm of ARMS) {
    try {
      const result = spawnSync(
        process.execPath,
        [path.join(import.meta.dirname, "test-bash-input-integrity.ts"), "--arm", arm],
        {
          encoding: "utf8",
          env: process.env,
          timeout: BASH_INPUT_RUNTIME_BOUND_MS,
          maxBuffer: 1024 * 1024,
        },
      );
      if (result.status === 0 && !result.error) {
        const summary = result.stdout.split("\n").find((line) => line.startsWith("✓"));
        if (summary) console.log(summary);
      } else {
        ok = false;
        console.error(
          `✗ ${arm} arm failed: ${result.error?.message ?? `exit ${String(result.status)}`}`,
        );
        if (result.stdout) console.error(result.stdout);
        if (result.stderr) console.error(result.stderr);
      }
    } catch (error) {
      ok = false;
      console.error(`✗ ${arm} arm failed: ${(error as Error).message}`);
    }
  }
  if (ok) console.log("✓ all bash input integrity arms passed");
  process.exit(ok ? 0 : 1);
}
