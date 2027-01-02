#!/usr/bin/env bun
/**
 * lean/tier-minutes — `verify.tierMinutes` bounds each run of the project's own checks.
 *
 * What is read is the timeout the executor is GIVEN: a test that waited for a tier to be killed
 * would take the smallest bound the setting allows, a minute, and say no more.
 */
import { type ExecOpts, execp } from "../src/exec.ts";
import { loadWorkConfig } from "../src/lean/config.ts";
import {
  VERIFY_PROCESS_TIMEOUT_MS,
  verifyProcessTimeoutMs,
} from "../src/lean/tier-minutes.ts";
import { fullFact } from "../src/merge-check/full.ts";
import type { MergedTree } from "../src/merge-check/types.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeRepo } from "./lib/lean-config-fixture.ts";
import { ON_SPEC_BODY, runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { gitExec } from "./lib/lean-direct-git.ts";
import { PROJECT_SUITE, SOURCE_WRITE, suiteFilesOf } from "./lib/lean-direct-rows.ts";

const MINUTE = 60_000;
type Options = ExecOpts;
const SUITE = { ...PROJECT_SUITE, full: "sh ./run-all.sh" };

// ── the field ──────────────────────────────────────────────────────────────
const load = async (tierMinutes: unknown): Promise<string> => {
  const file = JSON.stringify({ version: 1, verify: { full: "true", tierMinutes } });
  const { repoRoot, baseSha, cleanup } = makeRepo({ ".pi/work.json": file });
  try {
    return `loaded ${(await loadWorkConfig(execp, repoRoot, baseSha)).verify.tierMinutes}`;
  } catch (err) {
    return (err as Error).message;
  } finally {
    cleanup();
  }
};
for (const good of [1, 90, 1440])
  assert((await load(good)) === `loaded ${good}`, `verify.tierMinutes ${good} loads`);
for (const bad of [0, -5, 1.5, 1441, "90", null])
  assert(
    /verify\.tierMinutes must be a whole number from 1 to 1440/.test(await load(bad)),
    `verify.tierMinutes ${JSON.stringify(bad)} is refused by name, never read as the default`,
  );

// ── the direct step's gate: both tiers and the roster ──────────────────────
async function gateBounds(verify: Record<string, unknown>): Promise<Map<string, number | undefined>> {
  const seen = new Map<string, number | undefined>();
  const exec = (cmd: string, o?: Options) => {
    for (const [leg, words] of [
      ["fast", SUITE.fast],
      ["full", SUITE.full],
    ] as const)
      if (cmd === words) seen.set(leg, o?.timeout);
    if (cmd === "bash") seen.set("roster", o?.timeout);
    return gitExec(cmd, o);
  };
  await withEnv(
    { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "1" },
    () =>
      runDirectCase({
        turns: [{ writes: SOURCE_WRITE }],
        directFirst: true,
        telemetryGate: { verify: verify as Record<string, string>, testDir: "tests" },
        telemetry: {
          exec,
          loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base),
          fetchIssueBody: async () => ON_SPEC_BODY,
        },
        suiteFiles: suiteFilesOf("tests/retry_test.ts"),
      }),
  );
  return seen;
}
const wide = await gateBounds({ ...SUITE, tierMinutes: 90 });
const plain = await gateBounds(SUITE);
for (const leg of ["fast", "full", "roster"]) {
  assert(wide.get(leg) === 90 * MINUTE, `the gate gives ${leg} the project's 90 minutes (got ${wide.get(leg)})`);
  assert(
    plain.get(leg) === VERIFY_PROCESS_TIMEOUT_MS,
    `without the setting ${leg} has only the process hang guard (got ${plain.get(leg)})`,
  );
}

// ── merge-check's full check ───────────────────────────────────────────────
async function mergeBound(
  verify: Record<string, unknown>,
  checkCommand?: string,
): Promise<number | undefined> {
  const file = JSON.stringify({ version: 1, verify });
  const { repoRoot, baseSha, cleanup } = makeRepo({ ".pi/work.json": file });
  let bound: number | undefined;
  try {
    await fullFact(
      {
        repoRoot,
        base: "main",
        head: "feature",
        ticket: "",
        ...(checkCommand === undefined ? {} : { checkCommand }),
      },
      { path: repoRoot, scratchRepo: repoRoot, baseSha } as unknown as MergedTree,
      {
        exec: (async (_cmd: string, o?: Options) => {
          bound = o?.timeout;
          return { stdout: "", stderr: "" };
        }) as never,
      },
    );
  } finally {
    cleanup();
  }
  return bound;
}
assert(
  (await mergeBound({ full: "true", tierMinutes: 90 })) === 90 * MINUTE,
  "merge-check gives the full check the project's 90 minutes",
);
assert(
  (await mergeBound({ full: "true" })) === VERIFY_PROCESS_TIMEOUT_MS,
  "and only the process hang guard without the setting",
);
assert(
  (await mergeBound({}, "true")) === VERIFY_PROCESS_TIMEOUT_MS,
  "a standalone checkCommand keeps the process hang guard without a project config",
);
assert(
  verifyProcessTimeoutMs(undefined, 30 * MINUTE) === 30 * MINUTE,
  "the process guard clamps to a live host deadline",
);
assert(
  verifyProcessTimeoutMs(90 * MINUTE, 2 * 60 * MINUTE) === 90 * MINUTE,
  "an explicit project wall is not shortened by the default process guard",
);
assert(
  verifyProcessTimeoutMs(90 * MINUTE, 30 * MINUTE) === 30 * MINUTE,
  "a live host deadline still shortens an explicit project wall",
);

process.exit(exit);
