#!/usr/bin/env bun
import assert from "node:assert";
import { rmSync } from "node:fs";
import { execp } from "../src/exec.ts";
import { probeTierAtBase } from "../src/lean/verify-baseline.ts";
import { ROOTS, makeRepo } from "./lib/lean-specify-fixture.ts";

const { repoRoot, baseSha } = makeRepo({
  ".gitignore": ".worktrees/\ngen.txt\n",
  ".pi/worktree-setup": "#!/bin/sh\nsleep 0.05\nprintf generated > gen.txt\n",
  "tier.sh": "#!/bin/sh\nsleep 0.15\nexit 0\n",
});
let hookRan = false;
let elapsed = 0;
let tierTimeout: number | undefined;
let tierRemaining: number | undefined;
const exec = ((cmd: string, opts: Record<string, unknown> = {}) => {
  if (cmd.includes(".pi/worktree-setup")) {
    hookRan = true;
    elapsed = 150;
  }
  if (cmd === "sh tier.sh") {
    tierTimeout = opts.timeout as number | undefined;
    tierRemaining = Math.max(0, 200 - elapsed);
  }
  return execp(cmd, opts as never);
}) as never;

try {
  await probeTierAtBase({
    repoRoot,
    baseSha,
    issue: 2666,
    cmd: "sh tier.sh",
    timeoutMs: 5_000,
    remainingMs: () => Math.max(0, 200 - elapsed),
    exec,
  });
  if (hookRan && tierTimeout !== undefined)
    assert(
      tierTimeout <= (tierRemaining ?? 0),
      `the tier kept the stale 5000 ms bound with only ${String(tierRemaining)} ms left (got ${String(tierTimeout)})`,
    );
} finally {
  for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
}
