import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { withEnv } from "../extension/smoke-tests/lib/env-scope.ts";

const root = mkdtempSync(path.join(os.tmpdir(), "child-scratch-process-root-"));
const originalCwd = process.cwd();
try {
  const records = path.join(root, "records");
  const slots = path.join(root, "slots");
  const agent = path.join(root, "agent");
  const home = path.join(root, "home");
  const tree = path.join(root, "tree");
  for (const dir of [records, slots, agent, home, tree]) mkdirSync(dir, { recursive: true });
  const stub = path.join(root, "pi-stub.sh");
  writeFileSync(
    stub,
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo 0.0.0; exit 0; fi
IFS= read -r line
printf '%s' "$line" > "$RECORD_DIR/prompt"
printf '%s\\n' '{"type":"agent_end","messages":[{"role":"assistant","content":[{"type":"text","text":"ok"}]}]}'
`,
    { mode: 0o755 },
  );
  process.chdir("/");
  await withEnv(
    {
      PI_ENSEMBLE_PI_BIN: stub,
      PI_ENSEMBLE_ALLOW_LIVE_SPAWN: "1",
      PI_ENSEMBLE_HOST_SPAWN_DIR: slots,
      PI_ENSEMBLE_REVIEWER_ISOLATION: "0",
      PI_AGENT_DIR: agent,
      HOME: home,
      TMPDIR: root,
      RECORD_DIR: records,
    },
    async () => {
      const { spawnSpecialist } = await import("../extension/src/spawn.ts");
      let result;
      try {
        result = await spawnSpecialist(
          { role: "code-review-specialist", prompt: "review", cwd: tree },
          { processGroup: true, timeoutMs: 2_000, sessionRepoRoot: tree },
        );
      } catch (err) {
        assert.fail(`the harness root cwd must not overlap a safe child tree: ${String(err)}`);
      }
      assert.equal(result.ok, true, "the safe child tree must finish");
    },
  );
} finally {
  process.chdir(originalCwd);
  rmSync(root, { recursive: true, force: true });
}
