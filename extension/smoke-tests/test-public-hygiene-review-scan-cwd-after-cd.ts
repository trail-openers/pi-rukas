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
const work = path.join("/tmp", "review-scan-cwd-after-cd");
const command = `cd one && git -C two ${PUSH} origin main && git status`;
const probes: Array<string | undefined> = [];
const exec = (async (_cmd: string, opts?: { argv?: string[]; cwd?: string }) => {
  const argv = opts?.argv ?? [];
  if (argv[0] === "rev-parse" && argv[1] === "--show-toplevel") probes.push(opts?.cwd);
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
  readDenylist: () => ({ state: "ok", entries: [] }),
  remoteUrl: async () => "not a repository url",
});
await handler?.({ toolName: "bash", input: { command } }, { cwd: work });
assert(
  probes.length > 0 && probes.every((cwd) => cwd === path.join(work, "one", "two")),
  "the push after cd must be scanned in its own -C directory",
);
