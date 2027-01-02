#!/usr/bin/env bun
/** A refused direct report preserves work without delivering a commit. */
import { execp } from "../src/exec.ts";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { SOURCE_WRITE } from "./lib/lean-direct-rows.ts";

let failures = 0;
function check(condition: boolean, message: string): void {
  console.log(`${condition ? "✓" : "✗"} ${message}`);
  if (!condition) failures++;
}

const run = await runDirectCase({
  requiredOutputs: ["Gate table"],
  turns: [
    {
      writes: SOURCE_WRITE,
      text: "Task complete\n\n## Other\ncontent",
    },
  ],
});
try {
  const steps = run.stateFile.steps as Array<{ state: string; outcome?: Record<string, unknown> }>;
  const direct = steps.find((step) => step.state === "direct")?.outcome;
  check(direct?.kind === "fell-through", "a missing declared label refuses the direct step");
  check(
    JSON.stringify(direct?.missingRequiredOutputs) === JSON.stringify(["Gate table"]),
    "the durable outcome names the missing label",
  );
  const status = await execp("git", { argv: ["status", "--porcelain"], cwd: run.wt });
  check(status.stdout.trim() === "", "the refused visit leaves a clean base tree");
  check(run.head === run.stateFile.baseSha, "the refused visit does not deliver a new head");
  const saved = await execp("git", {
    argv: ["cat-file", "-e", "refs/pi-rukas/lean-keep/lean-2677:src/retry.ts"],
    cwd: run.repoRoot,
  }).then(() => true).catch(() => false);
  check(saved, "the child's unfinished work survives on the private lean ref");
} finally {
  run.repository.dispose();
}

process.exit(failures === 0 ? 0 : 1);
