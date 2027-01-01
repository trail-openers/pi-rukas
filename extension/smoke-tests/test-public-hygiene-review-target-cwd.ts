#!/usr/bin/env bun
import assert from "node:assert/strict";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  registerPublicHygieneGuard,
  resetPublicHygieneRegistrationForTests,
} from "../src/public-hygiene-guard.ts";
import type { ExecFn } from "../src/worktree.ts";

const PUSH = ["pu", "sh"].join("");
const work = path.join("/tmp", "review-target-cwd");
const command = `git -C one ${PUSH} origin main && gh pr create --body SECRET`;
let remoteReads = 0;
const exec = (async (_cmd: string, opts?: { argv?: string[]; cwd?: string }) => {
  const argv = opts?.argv ?? [];
  if (argv[0] === "remote" && argv[1] === "get-url") {
    remoteReads++;
    if (remoteReads > 1) {
      if (opts?.cwd === path.join(work, "one")) {
        return { stdout: "https://github.com/private/repo.git" };
      }
      if (opts?.cwd === work) return { stdout: "https://github.com/public/repo.git" };
    }
    return { stdout: "not a repository url" };
  }
  return { stdout: "" };
}) as ExecFn;
let handler: ((event: unknown, ctx: unknown) => unknown) | undefined;
const pi = {
  on(event: string, fn: (event: unknown, ctx: unknown) => unknown) {
    if (event === "tool_call") handler = fn;
  },
} as unknown as ExtensionAPI;
resetPublicHygieneRegistrationForTests();
registerPublicHygieneGuard(pi, {
  execFn: exec,
  readDenylist: () => ({
    state: "ok",
    entries: [{ line: 1, kind: "literal", test: (text: string) => text.includes("SECRET") }],
  }),
  visibility: async (target) => target.owner === "private",
});
const result = await handler?.({ toolName: "bash", input: { command } }, { cwd: work });
assert(result?.block === true, "the later public gh publish must still be checked");
