#!/usr/bin/env bun
/** The committed full-tier fallback is a regular blob, never a symlink target. */
import { rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { inCallerVerify } from "../src/lean-caller-verify.ts";
import { loadWorkConfig } from "../src/lean/config.ts";
import { verifyCmdAtHead } from "../src/lean/verify-cmd.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";

const { assert, failures } = makeAssert();

{
  const { dir, cleanup } = tempGitRepo("verify-cmd-link");
  try {
    const base = worktreeCommit(dir, { ".pi/verify-cmd": "false\n" });
    rmSync(path.join(dir, ".pi", "verify-cmd"));
    symlinkSync("$(touch /tmp/lean-pwn)", path.join(dir, ".pi", "verify-cmd"));
    const head = worktreeCommit(dir, {});
    assert(
      (await verifyCmdAtHead(execp, dir, head)) === undefined,
      "a symlink is not a command blob at the verified head",
    );
    assert(
      (await verifyCmdAtHead(execp, dir, base)) === "false",
      "the regular blob at the base still reads normally",
    );
    const cfg = await loadWorkConfig(execp, dir, head);
    assert(cfg.verify.full === undefined, "the config loader does not adopt a symlink target");
  } finally {
    cleanup();
  }
}

{
  const { dir, cleanup } = tempGitRepo("verify-cmd-caller-scope");
  try {
    const base = worktreeCommit(dir, {
      ".pi/work.json": JSON.stringify({ version: 1, verify: { test: "pytest {file}" } }),
      ".pi/verify-cmd": "base-command\n",
    });
    const cfg = await inCallerVerify(
      { repoRoot: dir, baseSha: base, caller: { full: "caller-command" } },
      () => loadWorkConfig(execp, dir, base, false),
    );
    assert(
      cfg.verify.full === undefined,
      "an active caller scope does not turn the base fallback into a configured full tier",
    );
  } finally {
    cleanup();
  }
}

process.exit(failures());
