#!/usr/bin/env bun
/** Offline contract rows for the plan straggler grace and cut finding. */

import {
  PLAN_STRAGGLER_EXTENSION_MS,
  PLAN_STRAGGLER_GRACE_DEFAULT_MS,
  planStragglerGraceMs,
  planStragglerGraceSetting,
  runAngleBarrier,
} from "../src/plan-straggler.ts";
import {
  PLAN_CUT_SHORT_FAILURE,
  PLAN_KILLED_FAILURE,
  angleDelivered,
  angleFailure,
} from "../src/plan-findings.ts";
import { cutAngleFinding } from "../src/plan-angle-finding.ts";
import { angleFailureDetail } from "../src/plan-findings.ts";
import { allAnglesFailedHalt } from "../src/plan-driver-halt.ts";
import { barrier } from "./plan-angle-delivery-pipeline-fixture.ts";
import { isCacheEntry } from "../src/plan-investigation-guard.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { LIVE_INPUTS } from "./lib/headless-live-inputs.ts";
import { readFileSync } from "node:fs";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

async function rejected(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error;
  }
}

const ENV = "PI_ENSEMBLE_PLAN_STRAGGLER_GRACE_MS";
const saved = process.env[ENV];
function restore(): void {
  if (saved === undefined) delete process.env[ENV];
  else process.env[ENV] = saved;
}

try {
  delete process.env[ENV];
  assert(
    planStragglerGraceMs() === PLAN_STRAGGLER_GRACE_DEFAULT_MS,
    "unset uses the measured-distribution default",
  );
  assert(
    planStragglerGraceSetting() === PLAN_STRAGGLER_GRACE_DEFAULT_MS,
    "the setting reader exposes the default at call time",
  );
  for (const value of ["0", "-1", "", "garbage", "1.5"]) {
    process.env[ENV] = value;
    assert(
      planStragglerGraceMs() === PLAN_STRAGGLER_GRACE_DEFAULT_MS,
      `${JSON.stringify(value)} falls back to the default`,
    );
  }
  process.env[ENV] = "off";
  assert(planStragglerGraceMs() === undefined, "off disables the grace");
  assert(planStragglerGraceSetting() === "off", "off remains distinguishable from a number");
  process.env[ENV] = "1234";
  assert(planStragglerGraceMs() === 1234, "a positive integer is read at call time");
} finally {
  restore();
}

assert(
  PLAN_STRAGGLER_GRACE_DEFAULT_MS === 1_014_000 && PLAN_STRAGGLER_EXTENSION_MS === 350_000,
  "the default is the p75-style budget plus one extension grant",
);

const cut = angleFailure(
  { ok: false, exitCode: 137, errorStop: undefined },
  { ok: false, rawCalls: 0, killedAtBound: true, cutShort: true },
);
assert(cut === PLAN_CUT_SHORT_FAILURE, "the cut arm precedes the kill arm");
const cutFinding = cutAngleFinding("slow-angle", {
  elapsedMs: 12_345,
  graceMs: 1_014_000,
  extensionMs: 350_000,
});
assert(cutFinding.failure === PLAN_CUT_SHORT_FAILURE, "the cut finding carries the ladder literal");
assert(cutFinding.elapsedMs === 12_345, "the cut finding carries elapsed milliseconds");
assert(angleDelivered(cutFinding), "a cut is not reclassified as a child reporting failure");

const entry = {
  key: "k",
  createdAt: 1,
  inventory: { memory: [], related: [], errors: [] },
  barrier: { findings: [cutFinding], neverClaimDisclosure: [] },
  gaps: [],
  reviewed: { fileable: false, title: "T", spec: "B", priorContext: [] },
};
assert(isCacheEntry(entry), "a valid cut finding survives the cache shape guard");
assert(
  isCacheEntry(JSON.parse(JSON.stringify(entry))),
  "a valid cut finding survives a JSON cache round trip",
);
for (const elapsedMs of [-1, Number.NaN, Number.POSITIVE_INFINITY, "12"]) {
  assert(
    !isCacheEntry({
      ...entry,
      barrier: { ...entry.barrier, findings: [{ ...cutFinding, elapsedMs }] },
    }),
    `a non-conforming cached elapsed value (${String(elapsedMs)}) is a miss`,
  );
}
for (const malformed of [
  { ...cutFinding, delivered: false as const },
  { ...cutFinding, ok: true },
]) {
  assert(
    !isCacheEntry({ ...entry, barrier: { ...entry.barrier, findings: [malformed] } }),
    "a contradictory cached cut is a miss",
  );
}

{
  let now = 0;
  let duplicateResolved = false;
  let resolveDuplicate: (() => void) | undefined;
  const duplicate = new Promise<void>((resolve) => {
    resolveDuplicate = () => {
      duplicateResolved = true;
      resolve();
    };
  });
  let waits = 0;
  const barrier = runAngleBarrier<void, { ok: boolean }>(
    duplicate,
    [
      {
        name: "fast",
        run: async () => ({ ok: true as const }),
      },
      {
        name: "slow",
        run: (signal) =>
          new Promise<{ ok: false }>((resolve) => {
            signal.addEventListener("abort", () => resolve({ ok: false }), { once: true });
          }),
      },
    ],
    {
      graceMs: 100,
      extensionMs: 300,
      now: () => now,
      wait: async (ms) => {
        waits++;
        now += ms;
      },
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert(waits === 0 && !duplicateResolved, "the grace waits for the duplicate-risk child");
  resolveDuplicate?.();
  const result = await barrier;
  assert(waits === 1, "the grace starts once after the duplicate settles");
  assert(result.duplicate === undefined, "the duplicate result is returned without being cut");
  assert("result" in result.angles[0]!, "an angle that finished during the grace is kept");
  assert(
    "cut" in result.angles[1]! && result.angles[1].cut.elapsedMs === 100,
    "the remaining angle is cut after the configured grace",
  );
}

const VALID = [
  {
    name: "report_plan_item",
    arguments: { kind: "edge-case", text: "delivered surface", angle: "x" },
  },
];

{
  let settled = false;
  const pending = runAngleBarrier<void, { ok: boolean }>(
    undefined,
    [
      {
        name: "slow-exit",
        run: (signal) =>
          new Promise<{ ok: boolean }>((resolve) => {
            signal.addEventListener(
              "abort",
              () => {
                setTimeout(() => {
                  settled = true;
                  resolve({ ok: false });
                }, 25);
              },
              { once: true },
            );
          }),
      },
    ],
    { graceMs: 1, wait: async () => undefined },
  );
  const result = await pending;
  assert(settled && "cut" in result.angles[0]!, "a cut waits for dispatch exit before returning");
}

{
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    let resolveDuplicate!: () => void;
    const duplicate = new Promise<void>((resolve) => {
      resolveDuplicate = resolve;
    });
    const early = runAngleBarrier<void, { ok: boolean }>(
      duplicate,
      [{ name: "bad", run: () => Promise.reject(new Error("angle transport")) }],
      { graceMs: 100 },
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert(unhandled.length === 0, "an early angle rejection is observed immediately");
    resolveDuplicate();
    const earlyError = await rejected(early);
    assert(
      earlyError instanceof Error && earlyError.message === "angle transport",
      "the early angle rejection still reaches the barrier caller",
    );

    const duplicateFailure = runAngleBarrier<void, { ok: boolean }>(
      Promise.reject(new Error("duplicate transport")),
      [
        {
          name: "aborting",
          run: (signal) =>
            new Promise<{ ok: boolean }>((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(new Error("angle abort")), {
                once: true,
              });
            }),
        },
      ],
      { graceMs: 100 },
    );
    const duplicateError = await rejected(duplicateFailure);
    assert(
      duplicateError instanceof Error && duplicateError.message === "duplicate transport",
      "duplicate failure remains the barrier error",
    );

    const waitFailure = runAngleBarrier<void, { ok: boolean }>(
      undefined,
      [
        {
          name: "aborting",
          run: (signal) =>
            new Promise<{ ok: boolean }>((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(new Error("angle abort")), {
                once: true,
              });
            }),
        },
      ],
      {
        graceMs: 100,
        wait: async () => {
          throw new Error("wait failed");
        },
      },
    );
    const waitError = await rejected(waitFailure);
    assert(
      waitError instanceof Error && waitError.message === "wait failed",
      "wait failure remains the barrier error",
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert(unhandled.length === 0, "duplicate and wait error paths leave no unhandled rejection");
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
}

{
  let resolveDuplicate!: (value: unknown) => void;
  const duplicate = new Promise<unknown>((resolve) => {
    resolveDuplicate = resolve;
  });
  let now = 0;
  let waits = 0;
  const pending = barrier(VALID, {}, {
    holdAngle: "test-surface",
    duplicate,
    straggler: {
      graceMs: 100,
      now: () => now,
      wait: async (ms) => {
        waits++;
        now += ms;
      },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert(waits === 0, "the shared fixture does not start grace before duplicate settles");
  resolveDuplicate({
    ok: true,
    toolUses: [],
    ms: 1,
    exitCode: 0,
    role: "explore",
    text: "DUPLICATE_RISK: none",
  });
  const findings = await pending;
  assert(
    waits === 1 && findings.some((f) => f.failure === PLAN_CUT_SHORT_FAILURE),
    "the shared fixture cuts only after the duplicate settles",
  );
  const cached = { ...entry, barrier: { ...entry.barrier, findings } };
  assert(
    isCacheEntry(cached) && isCacheEntry(JSON.parse(JSON.stringify(cached))),
    "the shared fixture's findings survive the cache round trip",
  );
}

{
  const controller = new AbortController();
  const pending = barrier(VALID, {}, {
    holdAngle: "test-surface",
    signal: controller.signal,
    straggler: { graceMs: "off" },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.abort();
  const findings = await pending;
  assert(
    findings.some((f) => f.failure?.includes("dispatch failed")),
    "the shared fixture combines the job and per-angle abort signals",
  );
}

async function investigate(allCut: boolean) {
  let now = 0;
  return barrier(VALID, {}, {
    holdAngle: allCut ? undefined : "test-surface",
    holdAllAngles: allCut,
    straggler: {
      graceMs: 1000,
      extensionMs: 300_000,
      now: () => now,
      wait: async (ms) => {
        now += ms;
      },
    },
  });
}

{
  const findings = await investigate(false);
  const cutRows = findings.filter((f) => f.failure === PLAN_CUT_SHORT_FAILURE);
  assert(cutRows.length === 1, "one straggler is cut while the other angles deliver");
  assert(cutRows[0]?.elapsedMs === 1000, "the barrier records the angle's elapsed milliseconds");
  const detail = angleFailureDetail(cutRows[0]!);
  assert(
    detail.includes("elapsed 1s") && detail.includes("grace 1s") && detail.includes("extension 300s"),
    `the cut detail names elapsed, grace and extension (${detail})`,
  );
  assert(
    findings.some((f) => f.ok && f.toolUses.length > 0),
    "the mixed run retains a delivered angle",
  );
}

{
  const findings = await investigate(true);
  assert(
    findings.every((f) => f.failure === PLAN_CUT_SHORT_FAILURE),
    "the all-cut control cuts every angle",
  );
  const halt = allAnglesFailedHalt({
    type: "bug",
    descriptor: "exercise the all-cut halt",
    findings,
    priorContext: [],
    failedAngles: findings.map((f) => ({ name: f.name, detail: angleFailureDetail(f) })),
    dryRun: true,
    timings: () => [],
  });
  assert(
    halt?.filingFailure?.reason === "skipped-all-angles-failed" && halt.filed === false,
    "all-cut fails closed with the existing all-angles-failed shape",
  );
  const failed = {
    ...cutFinding,
    name: "failed-transport",
    failure: "dispatch failed or timed out (exit 1)",
  };
  const mixedFailure = allAnglesFailedHalt({
    type: "bug",
    descriptor: "failed and cut angles fail closed",
    findings: [cutFinding, failed],
    priorContext: [],
    failedAngles: [],
    dryRun: true,
    timings: () => [],
  });
  assert(
    mixedFailure?.filingFailure?.reason === "skipped-all-angles-failed",
    "failed and cut angles together fail closed",
  );
  const cutAndKilled = allAnglesFailedHalt({
    type: "bug",
    descriptor: "cut and bound-killed angles fail closed",
    findings: [
      cutFinding,
      { ...cutFinding, name: "bound-killed", failure: PLAN_KILLED_FAILURE, elapsedMs: undefined },
    ],
    priorContext: [],
    failedAngles: [],
    dryRun: true,
    timings: () => [],
  });
  assert(
    cutAndKilled?.filingFailure?.reason === "skipped-all-angles-failed",
    "a cut cannot be rescued by a zero-item bound kill",
  );
}

{
  const row = HEADLESS_INPUTS.find((input) => input.name === ENV);
  assert(row?.default === PLAN_STRAGGLER_GRACE_DEFAULT_MS, "HEADLESS_INPUTS exposes the default literal");
  const live = LIVE_INPUTS.find(([name]) => name === ENV)?.[1];
  const prior = process.env[ENV];
  delete process.env[ENV];
  try {
    assert((await live?.()) === row?.default, "LIVE_INPUTS returns the same unset default");
  } finally {
    if (prior !== undefined) process.env[ENV] = prior;
  }
  const docs = readFileSync(new URL("../../docs/configuration.md", import.meta.url), "utf8");
  assert(
    docs.includes(ENV) && docs.includes("p75") && docs.includes("1014") && docs.includes("off") &&
      docs.includes("duplicate-risk child is never cut"),
    "the configuration row documents default, percentile, off and duplicate-risk exclusion",
  );
}

{
  let release: ((value: { ok: boolean }) => void) | undefined;
  let waits = 0;
  const pending = runAngleBarrier<void, { ok: boolean }>(
    undefined,
    [
      {
        name: "slow",
        run: () =>
          new Promise<{ ok: boolean }>((resolve) => {
            release = resolve;
          }),
      },
    ],
    {
      graceMs: undefined,
      wait: async () => {
        waits++;
      },
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert(waits === 0, "off does not arm a grace timer");
  release?.({ ok: true });
  const settled = await pending;
  assert("result" in settled.angles[0]!, "off waits for the angle instead of cutting it");
}

console.log(`\n${exit === 0 ? "PASS" : "FAIL"} test-plan-straggler`);
process.exit(exit);
