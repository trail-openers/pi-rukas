#!/usr/bin/env bun
/** A private publish in one chain segment must not exempt a later public one. */

import path from "node:path";
import { pushGitCwd } from "../src/public-hygiene-cwd.ts";
import { inspectCommand } from "../src/public-hygiene-guard.ts";
import { resetVisibilityCacheForTests } from "../src/public-hygiene-visibility.ts";
import type { ExecFn } from "../src/worktree.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const term = "private-chain-marker";
const work = path.join(process.cwd(), "proof-chain-visibility");
const command = `cd private && gh pr create --body clean && cd ../public && gh pr create --body ${term}`;
const exec = (async (_command: string, options?: { argv?: string[]; cwd?: string }) => {
  const cwd = options?.cwd ?? "";
  const repo = cwd.endsWith("private") ? "private" : "public";
  return { stdout: `https://github.com/acme/${repo}.git\n` };
}) as ExecFn;
const decision = await inspectCommand(
  command,
  pushGitCwd(work, command),
  exec,
  () => ({
    state: "ok",
    entries: [{ line: 1, kind: "literal", test: (text: string) => text.includes(term) }],
  }),
  {
    toolCwd: work,
    visibility: async (target) => target.repo === "private",
  },
);
assert(
  decision?.verdict.kind === "denylist",
  "a private first publish must not exempt a later public publish from the denylist scan",
);

// An unknown earlier target must not let a later private answer hide its text.
{
  resetVisibilityCacheForTests();
  let urlReads = 0;
  const exec = (async (_command: string, options?: { argv?: string[] }) => {
    const argv = options?.argv ?? [];
    if (argv[0] === "remote" && argv.length === 1) return { stdout: "origin\n" };
    if (argv[0] === "remote" && argv[1] === "get-url") {
      urlReads++;
      return {
        stdout:
          urlReads === 1
            ? "not a repository URL\n"
            : "https://github.com/acme/private.git\n",
      };
    }
    return { stdout: "" };
  }) as ExecFn;
  const unknownFirst = `gh pr create --body ${term} && cd private && gh pr create --body clean`;
  const decision = await inspectCommand(
    unknownFirst,
    pushGitCwd(work, unknownFirst),
    exec,
    () => ({
      state: "ok",
      entries: [{ line: 1, kind: "literal", test: (text: string) => text.includes(term) }],
    }),
    { toolCwd: work, visibility: async () => true },
  );
  assert(
    decision?.verdict.kind === "denylist",
    "an unknown earlier publish must not be exempted by a later private target",
  );
}

process.exit(exit);
