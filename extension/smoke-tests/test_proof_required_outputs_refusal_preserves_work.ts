#!/usr/bin/env bun
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { ON_ISSUE, runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { SOURCE_WRITE } from "./lib/lean-direct-rows.ts";

const run = await runDirectCase({
  requiredOutputs: ["Gate table"],
  turns: [
    {
      writes: SOURCE_WRITE,
      text: "Task complete: required outputs delivered.\n## Other table\nnot the declared item",
    },
  ],
});
try {
  const hasBlob = async (rev: string): Promise<boolean> =>
    execp("git", { argv: ["cat-file", "-e", `${rev}:src/retry.ts`], cwd: run.repoRoot })
      .then(() => true)
      .catch(() => false);
  assert(
    existsSync(path.join(run.wt, "src/retry.ts")) ||
      (await hasBlob("HEAD")) ||
      (await hasBlob(`refs/pi-rukas/lean-keep/lean-${ON_ISSUE}`)),
    "refusing a report must not erase the child's unfinished work",
  );
} finally {
  run.repository.dispose();
}
