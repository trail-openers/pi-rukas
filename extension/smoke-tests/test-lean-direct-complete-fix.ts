/**
 * smoke-tests/test-lean-direct-complete-fix — the direct seat's complete-fix brief and its off arm.
 *
 * Bench data (pi-ab-bench campaign-6 panel, c12–c38) showed the lean builder ships less source than
 * plain pi on the tasks it loses, and the direct seat stops after one to five minutes without a test
 * of its own. Both briefs opened with "make the smallest change", and the direct seat was told not to
 * write a test file. With `PI_ENSEMBLE_LEAN_DIRECT_COMPLETE_FIX` on (the default), the direct brief
 * asks for a complete fix and lets the seat write and run its own tests. The fold still reverts every
 * test file, so the delivered head stays source only. Off (`"0"`), the brief is byte for byte the
 * release before it, read against a golden captured from that release.
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { directPrompt } from "../src/lean-direct-prompt.ts";
import { withEnv } from "./lib/env-scope.ts";

const SPEC = {
  problem: "The widget drops the last item.",
  criteria: [{ id: "AC1", text: "All items are kept.", verify: "test" as const }],
  size: "S" as const,
};

function both(): string {
  let out = "";
  for (const runner of [undefined, "pytest {file}"]) {
    out += directPrompt({
      issue: 7,
      spec: SPEC,
      worktree: "/w/lean-7",
      testRunner: runner,
      issueBody: "The widget drops the last item.",
    });
    out += "\n=====\n";
  }
  return out;
}

const GOLDEN = readFileSync(
  join(import.meta.dir, "fixtures/lean-direct/direct-prompt-off-arm.txt"),
  "utf8",
);

// (1) Off arm: the brief is the previous release's, byte for byte.
await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_COMPLETE_FIX: "0" }, async () => {
  assert.strictEqual(both(), GOLDEN, "the off arm must reproduce the previous release's brief");
});

// (2) On arm, by the variable's absence (the shipped default): a complete fix, self-tests allowed.
for (const value of [undefined, "", "1"]) {
  await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_COMPLETE_FIX: value }, async () => {
    const text = both();
    assert.ok(!/smallest change/i.test(text), `no "smallest change" with the switch ${value}`);
    assert.ok(!text.includes("Do not add or edit any test file"), "self-tests are allowed");
    assert.ok(/complete fix/i.test(text), "the brief asks for a complete fix");
    assert.ok(/write and run tests of your own/i.test(text), "the seat is told to self-test");
    assert.ok(/reverted/i.test(text), "the seat is told its test files are not shipped");
    assert.ok(
      text.includes("Change nothing the issue does not ask for"),
      "the no-scope-creep clause stays",
    );
    assert.ok(!text.includes("EXISTING tests, never to add new ones"), "the runner allows own tests");
  });
}

console.log("✓ test-lean-direct-complete-fix");
