import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerReviewBashTimeout } from "../src/review-bash-timeout.ts";
import { makeFakePi } from "./test-child-guards-helpers.ts";
import { withEnv } from "./lib/env-scope.ts";

if (existsSync(new URL("../src/refusal-loop-guard.ts", import.meta.url))) {
  const { wrapGuardRefusals } = await import("../src/refusal-loop-guard.ts");
  const { readRefusalLoopEntries, refusalLoopLogPath } = await import("../src/refusal-loop-log.ts");
  const tmp = mkdtempSync(path.join(os.tmpdir(), "proof-refusal-original-args-"));
  const log = refusalLoopLogPath(tmp, process.pid)!;
  try {
    await withEnv(
      {
        PI_ENSEMBLE_CHILD_TMP: tmp,
        PI_ENSEMBLE_ROLE: "developer",
        PI_ENSEMBLE_DISPATCH_CAPS: "1",
        PI_ENSEMBLE_LOOP_DETECTOR: "1",
        PI_ENSEMBLE_REFUSAL_LOOP: "1",
        PI_ENSEMBLE_DEVELOPER_BASH_TIMEOUT_MS: undefined,
      },
      async () => {
        const fake = makeFakePi();
        const guarded = wrapGuardRefusals(fake as unknown as ExtensionAPI);
        registerReviewBashTimeout(guarded);
        guarded.on("tool_call", async () => ({ block: true, reason: "refused" }));
        for (let timeout = 1000; timeout <= 5000; timeout += 1000) {
          const event = {
            toolName: "bash",
            input: { command: "git config --global user.name proof", timeout },
          };
          for (const handler of fake.handlers.tool_call ?? []) await handler(event, {});
        }
        const entries = readRefusalLoopEntries(log);
        assert(
          entries.length === 5 && entries.every((entry) => entry.count === 1),
          `distinct original arguments were merged after a guard mutated them: ${JSON.stringify(entries)}`,
        );
      },
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

