#!/usr/bin/env bun
/** A driver dispatch verifies in spec.cwd, never in the parent process cwd. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { clearJobsForTesting } from "../src/async-jobs.ts";
import { dispatchCore } from "../src/dispatch.ts";
import { withEnv } from "./lib/env-scope.ts";
import { agentEndLine, createRpcStubStage } from "./lib/rpc-eof-stub.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const dir = mkdtempSync(path.join(tmpdir(), "required-output-cwd-"));
writeFileSync(path.join(dir, "lines.txt"), "one\ntwo\n");
const stage = createRpcStubStage("required-output-cwd");
try {
  stage.installStub({ stdoutLines: [agentEndLine("Task complete")] });
  const pi = { sendUserMessage: () => {} } as unknown as Parameters<typeof dispatchCore>[0];
  const result = await withEnv({ PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1" }, () =>
    dispatchCore(pi, {
      role: "ops",
      prompt: "work",
      cwd: dir,
      requiredOutputs: [
        { name: "Line count", verify: "line-count", path: "lines.txt", expected: 2 },
      ],
    }),
  );
  assert(
    result.ok && result.requiredOutputCheck?.checks?.[0]?.verification === "verified",
    "a spec.cwd different from process.cwd verifies against its own file",
  );
} finally {
  stage.dispose();
  clearJobsForTesting();
  rmSync(dir, { recursive: true, force: true });
}
process.exit(exit);
