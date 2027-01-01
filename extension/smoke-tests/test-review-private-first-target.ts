#!/usr/bin/env bun
import assert from "node:assert/strict";
import path from "node:path";
import { pushGitCwd } from "../src/public-hygiene-cwd.ts";
import { inspectCommand } from "../src/public-hygiene-guard.ts";
import type { ExecFn } from "../src/worktree.ts";

const PUSH = ["pu", "sh"].join("");
const root = path.join("/tmp", "review-private-first-target");
const command = `git ${PUSH} origin main && cd two && gh pr create --body SECRET`;
const exec: ExecFn = async (_cmd, opts) => {
  const argv = opts?.argv ?? [];
  const cwd = opts?.cwd;
  if (argv[0] === "remote" && argv[1] === "get-url") {
    if (cwd === root) return { stdout: "https://github.com/private/root.git" };
    if (cwd === path.join(root, "two")) return { stdout: "https://github.com/public/two.git" };
    return { stdout: "not a repository url" };
  }
  if (argv[0] === "remote") return { stdout: "origin\n" };
  return { stdout: "" };
};
const result = await inspectCommand(
  command,
  pushGitCwd(root, command),
  exec,
  () => ({ state: "ok", entries: [{ line: 1, kind: "literal", test: (text: string) => text.includes("SECRET") }] }),
  {
    toolCwd: root,
    pushVerb: PUSH,
    visibility: async (target) => target.owner === "private",
  },
);
assert.notEqual(result, undefined, "a private first push must not excuse a later public publish");
