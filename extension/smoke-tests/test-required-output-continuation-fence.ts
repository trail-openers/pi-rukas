#!/usr/bin/env bun
/** A required-output continuation preserves an ambient write fence. */
import { rmSync } from "node:fs";
import { spawnDeveloperContinuationChild } from "../src/developer-session-continuation.ts";
import { withEnv } from "./lib/env-scope.ts";
import { agentEnd, child, disposables, scratch } from "./lib/lean-continuation-child.ts";

let failures = 0;
function check(condition: boolean, message: string): void {
  console.log(`${condition ? "✓" : "✗"} ${message}`);
  if (!condition) failures++;
}

try {
  const session = scratch("required-output-session.json");
  const fake = child([agentEnd({ text: "continued" })]);
  const ambient = {
    PI_ENSEMBLE_WRITE_ROOT: "/ambient/root",
    PI_ENSEMBLE_WRITE_REPO: "/ambient/repo",
    PI_ENSEMBLE_WRITE_SCRATCH: "/ambient/scratch",
  };
  const outcome = await withEnv(ambient, () =>
    spawnDeveloperContinuationChild(
      {
        transcriptPath: session,
        role: "developer",
        cwd: "/ambient/root",
        boundMs: 1_000,
        prompt: "finish the report",
      },
      { spawn: fake.spawn },
    ),
  );
  check(outcome.ok === true, "the fake continuation answers");
  check(
    fake.seen().env.PI_ENSEMBLE_WRITE_ROOT === ambient.PI_ENSEMBLE_WRITE_ROOT &&
      fake.seen().env.PI_ENSEMBLE_WRITE_REPO === ambient.PI_ENSEMBLE_WRITE_REPO &&
      fake.seen().env.PI_ENSEMBLE_WRITE_SCRATCH === ambient.PI_ENSEMBLE_WRITE_SCRATCH,
    "an omitted explicit fence retains the ambient fence",
  );
} finally {
  for (const dir of disposables.splice(0)) rmSync(dir, { recursive: true, force: true });
}

process.exit(failures === 0 ? 0 : 1);
