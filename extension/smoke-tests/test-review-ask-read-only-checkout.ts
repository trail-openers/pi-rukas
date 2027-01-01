#!/usr/bin/env bun
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveToolPermission } from "../src/permission-guard.ts";
import { registerDestructiveGitGuard } from "../src/permission-subagent-guard.ts";
import { registerDeletionGuard } from "../src/write-fence-deletion.ts";
import { registerReviewerWriteGuard } from "../src/write-fence-reviewer.ts";

const root = mkdtempSync(path.join(os.tmpdir(), "review-ask-checkout-"));
const repo = path.join(root, "checkout");
const childTmp = path.join(root, "session", "child");
mkdirSync(childTmp, { recursive: true });
execFileSync("git", ["init", "-q", repo]);
execFileSync("git", ["-c", "user.name=Review", "-c", "user.email=review@example.invalid", "commit", "--allow-empty", "-q", "-m", "init"], { cwd: repo });
try {
  const handlers: Array<(event: { toolName: string; input: unknown }) => Promise<{ block?: boolean } | undefined>> = [];
  const pi = {
    on: (event: string, handler: (event: { toolName: string; input: unknown }) => Promise<{ block?: boolean } | undefined>) => {
      if (event === "tool_call") handlers.push(handler);
    },
    getAllTools: () => [],
  } as never;
  const env = {
    PI_ENSEMBLE_ROLE: "explore",
    PI_ENSEMBLE_REVIEWER_UNISOLATED: "1",
    PI_ENSEMBLE_CHILD_TMP: childTmp,
  } as never;
  registerDestructiveGitGuard(pi);
  registerDeletionGuard(pi, { env, cwd: repo });
  registerReviewerWriteGuard(pi, { env, cwd: repo });
  const command = "oo git checkout -b review-branch";
  const agents = JSON.parse(readFileSync(path.resolve("agents.json"), "utf8"));
  assert.equal(resolveToolPermission("bash", "explore", {}, {}, agents.agent, command), "allow");
  const results = await Promise.all(
    handlers.map((handler) => handler({ toolName: "bash", input: { command } })),
  );
  if (!results.some((result) => result?.block === true)) {
    execFileSync("bash", ["-c", command], { cwd: repo });
  }
  assert.throws(
    () => execFileSync("git", ["rev-parse", "--verify", "refs/heads/review-branch"], { cwd: repo }),
    "ask must not create a branch or move HEAD outside the session directory",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
