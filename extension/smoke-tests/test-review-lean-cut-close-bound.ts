#!/usr/bin/env bun
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runLean } from "../src/lean/engine.ts";

const dir = mkdtempSync(path.join(tmpdir(), "lean-cut-close-bound-"));
const controller = new AbortController();
const running = runLean({
  repoRoot: dir,
  issue: 1,
  seed: { version: "test", baseSha: "0".repeat(40), branch: "feature/issue-1" },
  now: () => 1,
  signal: controller.signal,
  stepKillGraceMs: 20,
  handlers: {
    ready: async () => ({ kind: "ok" }),
    direct: async (ctx) => {
      ctx.registerProgressClose?.(() => new Promise<void>(() => undefined), {
        drainHandler: true,
      });
      await new Promise<never>(() => undefined);
      return { kind: "fell-through", reason: "cut" };
    },
  },
});

await Bun.sleep(10);
controller.abort();
const outcome = await Promise.race([
  running.then(
    (result) => ({ result }),
    (error) => ({ error }),
  ),
  Bun.sleep(300).then(() => ({ timeout: true as const })),
]);
if ("timeout" in outcome) {
  rmSync(dir, { recursive: true, force: true });
  console.error("AssertionError: a cut direct run did not settle within the kill grace");
  process.exit(1);
}
assert.equal("error" in outcome, false, "the cut run should not throw");
assert.equal(outcome.result?.state, "handed-back");
rmSync(dir, { recursive: true, force: true });
