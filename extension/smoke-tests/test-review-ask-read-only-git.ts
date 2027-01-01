#!/usr/bin/env bun
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveToolPermission } from "../src/permission-guard.ts";
import { registerReviewerWriteGuard } from "../src/write-fence-reviewer.ts";

const root = mkdtempSync(path.join(os.tmpdir(), "review-ask-read-only-git-"));
const repo = path.join(root, "checkout");
const childTmp = path.join(root, "session", "child");
mkdirSync(childTmp, { recursive: true });
execFileSync("git", ["init", "-q", repo]);
execFileSync("git", ["-c", "user.name=Review", "-c", "user.email=review@example.invalid", "commit", "--allow-empty", "-q", "-m", "init"], { cwd: repo });
try {
  const handlers: Array<(event: { toolName: string; input: unknown }) => Promise<{ block?: boolean } | undefined>> = [];
  registerReviewerWriteGuard(
    {
      on: (event: string, handler: (event: { toolName: string; input: unknown }) => Promise<{ block?: boolean } | undefined>) => {
        if (event === "tool_call") handlers.push(handler);
      },
      getAllTools: () => [],
    } as never,
    {
      env: {
        PI_ENSEMBLE_ROLE: "explore",
        PI_ENSEMBLE_REVIEWER_UNISOLATED: "1",
        PI_ENSEMBLE_CHILD_TMP: childTmp,
      } as never,
      cwd: repo,
    },
  );
  const command = "oo git --no-pager branch review-branch";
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
    `ask must refuse a git branch write hidden behind a global option: ${command}`,
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
