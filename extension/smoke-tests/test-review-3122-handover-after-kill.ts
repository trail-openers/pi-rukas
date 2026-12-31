#!/usr/bin/env bun
import assert from "node:assert/strict";
import { runDirectAttempt } from "../src/lean-direct-step.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import { parsePiSpec, renderPiSpec } from "../src/lean/spec.ts";
import type { PiSpec } from "../src/lean/spec.ts";
import type { DispatchResult } from "../src/types.ts";

const BASE = "1".repeat(40);
const controller = new AbortController();
const afterAbort: string[] = [];
let dispatches = 0;
const answer = {
  role: "developer",
  ok: true,
  text: "done",
  toolUses: [],
  stopReason: "end_turn",
} as DispatchResult;

const exec: DirectStepDeps["exec"] = async (_cmd, opts) => {
  const argv = opts?.argv ?? [];
  const key = argv.join(" ");
  if (controller.signal.aborted) afterAbort.push(key);
  if (argv.includes("write-tree")) controller.abort();
  if (argv.includes("rev-parse") && argv.includes("HEAD"))
    return { stdout: BASE, stderr: "" };
  if (argv.includes("merge-base")) return { stdout: "", stderr: "" };
  if (argv.includes("add") && argv.includes("-A")) return { stdout: "", stderr: "" };
  if (argv.includes("write-tree")) return { stdout: "2".repeat(40), stderr: "" };
  if (argv.includes("commit-tree")) return { stdout: "3".repeat(40), stderr: "" };
  return { stdout: "", stderr: "" };
};

const deps: DirectStepDeps = {
  exec,
  ensureTree: async () => {
    throw new Error("not used");
  },
  configure: async () => ({ verify: {} }),
  arm: () => ({ opts: {}, fired: () => undefined }),
  dispatch: async () => {
    dispatches++;
    return answer;
  },
  buildAttempts: 0,
  maxBuildAttempts: 10,
};

const parsed = parsePiSpec(
  renderPiSpec({
    problem: "review cancellation",
    size: "S",
    criteria: [{ id: "AC1", text: "stop after kill", verify: "test" }],
  } as PiSpec),
);
assert(parsed.ok);

const verdict = await runDirectAttempt(
  {
    repoRoot: "/tmp",
    issue: 3122,
    exec,
    now: () => 0,
    signal: controller.signal,
    run: { branch: "lean-3122", baseSha: BASE, deadlineMs: undefined, notConfigured: true },
  },
  deps,
  "/tmp/lean-3122-review",
  BASE,
  parsed.spec,
);

assert.equal(dispatches, 1, "the kill must happen after the first child and before the finisher");
assert.equal(
  afterAbort.length,
  0,
  `AC1: handover kept saving after the kill: ${afterAbort.join(" | ")}`,
);
assert.equal(verdict.kind, "fell-through");
console.log("ok");
