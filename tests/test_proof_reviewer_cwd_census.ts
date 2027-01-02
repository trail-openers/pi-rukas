import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

const result = spawnSync(
  process.execPath,
  ["test", "./extension/smoke-tests/test-dispatch-cwd-audit.ts"],
  { encoding: "utf8", timeout: 120_000 },
);
assert.equal(
  result.status,
  0,
  `dispatch cwd census must remain green\n${result.stdout ?? ""}\n${result.stderr ?? ""}`,
);
console.log("dispatch cwd census passed");
