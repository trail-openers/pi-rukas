#!/usr/bin/env bun
/** The switch-off and inert arms retain the captured pre-change executor calls. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { loadWorkConfig } from "../src/lean/config.ts";
import { withEnv } from "./lib/env-scope.ts";
import { ON_NOW, ON_SPEC_BODY, runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { gitExec } from "./lib/lean-direct-git.ts";
import { SOURCE_WRITE } from "./lib/lean-direct-rows.ts";

const GOLDEN_BASE_COMMIT = "5ed1f1e90dc39916a58e716d0cba171bdf88a2b9";
const fixture = JSON.parse(
  readFileSync(
    path.join(import.meta.dirname, "fixtures/lean-state/verify-deadline-bound-off.json"),
    "utf8",
  ),
) as { baseCommit: string; calls: Record<string, unknown>[] };
assert.equal(fixture.baseCommit, GOLDEN_BASE_COMMIT);

async function capture(switchValue: string, caps: string): Promise<Record<string, unknown>[]> {
  const calls: Record<string, unknown>[] = [];
  const exec = (cmd: string, opts: Record<string, unknown> = {}) => {
    if (opts.killGroup === true)
      calls.push({
        cmd,
        ...(opts.argv === undefined ? {} : { argv: opts.argv }),
        timeout: opts.timeout,
        maxBuffer: opts.maxBuffer,
        killGroup: opts.killGroup,
      });
    return gitExec(cmd, opts);
  };
  await withEnv(
    {
      PI_ENSEMBLE_CYCLE_DEADLINE: String(ON_NOW + 4_200_000),
      PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "480000",
      PI_ENSEMBLE_DISPATCH_CAPS: caps,
      PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
      PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: "0",
      PI_ENSEMBLE_LEAN_VERIFY_DEADLINE_BOUND: switchValue,
    },
    async () => {
      const ran = await runDirectCase({
        turns: [{ writes: SOURCE_WRITE }],
        directFirst: true,
        now: () => ON_NOW,
        telemetryGate: { verify: { fast: "true" } },
        telemetry: {
          exec: exec as never,
          loadConfig: (root, base) => loadWorkConfig(gitExec, root, base, false),
          fetchIssueBody: async () => ON_SPEC_BODY,
        },
      });
      await ran.repository.dispose();
    },
  );
  return calls;
}

assert.deepEqual(
  await capture("0", "1"),
  fixture.calls,
  "switch 0 is the captured pre-change arm, key for key",
);
assert.deepEqual(
  await capture("1", "0"),
  fixture.calls,
  "caps-off is inert and passes the old timeout, not a newly derived one",
);
console.log("✓ test-lean-verify-deadline-off-arm");
