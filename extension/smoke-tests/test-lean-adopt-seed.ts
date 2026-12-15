#!/usr/bin/env bun
import { mkdirSync } from "node:fs";
import path from "node:path";
import { runLean } from "../src/lean/engine.ts";
import type { LeanHandlers, RunLeanResult } from "../src/lean/engine.ts";
import { next, outcomeKindsFor } from "../src/lean/machine.ts";
import { INITIAL_COUNTERS, createRun, leanStateFile, loadRun, saveRun } from "../src/lean/state.ts";
import type { Outcome } from "../src/lean/state.ts";
/**
 * #2929 AC2/AC3 — a SEEDED adoption outcome is an accepted record, and the adopted run's walk
 * never visits `direct`.
 *
 * AC2 relaxes ONLY the ownership rule for the one field the adoption seeds on a non-owning step
 * (`adoptedHead` on the `ready` step): every other field of that outcome, and every field of every
 * other step, keeps its owner. `test-lean-adopt-ownership.ts` pins the ownership rule stays whole
 * around the exception; this file pins the exception is open — the real engine seeds the outcome,
 * persists it, reloads it, and the machine takes the adoption edge.
 *
 * (1) seeds `ready`'s adoption outcome, reloads through `loadRun`, and the field survives the
 *     whitelist `buildOutcome` runs every record through;
 * (2) `next(ready, adopted)` is `direct:delivered` in effect — the run goes to `publish` with the
 *     red draft marker, and the edge bills NO build round (nobody was dispatched);
 * (3) a run driven from the adoption seed walks `ready → publish → …` and the step log never holds
 *     a `direct` entry — the AC3 half the engine can answer: `direct`'s handler is never called,
 *     so its worktree reset can never run over the adopted commits;
 * (4) an outcome that lies about the seed (`kind: adopted` without a 40-hex `adoptedHead`) is a
 *     handler bug: the table refuses the pair, the step records its outcome and the run hands back
 *     — an adoption with no head to adopt is never routed.
 */
import { makeAssert, ticking } from "./lib/lean-engine-fixtures.ts";
import { tempDir } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const SELF = "test-lean-adopt-seed.ts";
const check = (cond: boolean, msg: string): void => assert(cond, `${SELF}: ${msg}`);

const HEAD = "d".repeat(40);
const BASE = "a".repeat(40);

/** `ready`'s adoption verdict, in the shape the verb seeds it: the head, and the word that says why. */
const adoptedOutcome = (): Outcome =>
  ({
    kind: "adopted",
    adoptedHead: HEAD,
    reason: "adopted existing head dddddddddddd — an earlier run's work, taken over",
  }) as Outcome;

const readyOk = (): Outcome => ({ kind: "ok", reason: "ready" }) as Outcome;
const publishOk = (): Outcome => ({ kind: "ok", reason: "pushed" }) as Outcome;

// ── (1) The seeded adoption record survives a save and a load.
{
  const dir = tempDir();
  mkdirSync(path.dirname(leanStateFile(dir.dir, 7)), { recursive: true });
  const run = {
    ...createRun({ issue: 7, version: "test", models: {}, baseSha: BASE, branch: "lean/issue-7" }),
    state: "review" as const,
    // The walk a real adoption produced: ready's seeded verdict, publish's push, review judging it.
    steps: [
      { key: "7:ready:0", state: "ready" as const, startedAt: 1, outcome: adoptedOutcome() },
      { key: "7:publish:0", state: "publish" as const, startedAt: 2, outcome: publishOk() },
      {
        key: "7:review:0",
        state: "review" as const,
        startedAt: 3,
        outcome: { kind: "done", reason: "reviewed" } as Outcome,
      },
    ],
  };
  saveRun(dir.dir, run);
  const back = loadRun(dir.dir, 7);
  check(back !== undefined, "(1) the record loads");
  const ready = back?.steps.find((s) => s.state === "ready");
  check(
    ready?.outcome?.kind === "adopted" && ready?.outcome?.adoptedHead === HEAD,
    `(1) the loaded record keeps the seeded verdict and head (${JSON.stringify(ready?.outcome)?.slice(0, 120)})`,
  );
  dir.cleanup();
}

// ── (2) The table: ready + adopted goes where a delivered head goes, and bills no round.
{
  check(
    outcomeKindsFor("ready").includes("adopted"),
    `(2) ready declares the "adopted" kind (${outcomeKindsFor("ready").join("|")})`,
  );
  const run = {
    ...createRun({ issue: 7, version: "test", models: {}, baseSha: BASE, branch: "" }),
    counters: { ...INITIAL_COUNTERS },
  };
  // `next` throws on an unlisted pair, and an unlisted pair is exactly what this row refuses:
  // caught as a failed row, not as a crashed suite, so (3) and (4) get their turn too.
  let moved: { state: string; counters: { draft: boolean; buildAttempts: number } } | undefined;
  let threw = "";
  try {
    moved = next(run, adoptedOutcome()) as unknown as typeof moved;
  } catch (err) {
    threw = (err as Error).message;
  }
  check(
    moved?.state === "publish",
    `(2) ready + adopted lands on publish, not direct (${String(moved?.state)}${threw === "" ? "" : ` — threw: ${threw}`})`,
  );
  check(
    moved?.counters.draft === true,
    "(2) the draft marker ships with it, as a delivered head's does",
  );
  check(
    moved?.counters.buildAttempts === 0,
    `(2) the adoption edge bills no build round (${String(moved?.counters.buildAttempts)})`,
  );
}

// ── (3) The engine's drive: ready answers `adopted`, and `direct` is never visited.
{
  const dir = tempDir();
  const clock = ticking();
  const visited: string[] = [];
  const handlers: LeanHandlers = {
    ready: async () => adoptedOutcome(),
    // `direct` present and LOUD: if the walk ever routes through it, the entry says so in the log
    // and the step's own throw names itself — AC3 is "the step never runs", not "it does nothing".
    direct: async () => {
      visited.push("direct");
      throw new Error("direct ran on an adopted run");
    },
    publish: async () => {
      visited.push("publish");
      return publishOk();
    },
    review: async () => {
      visited.push("review");
      return { kind: "done", reason: "proof reviewed" } as Outcome;
    },
    handback: async () => ({ kind: "done", reason: "reported" }) as Outcome,
    decline: async () => ({ kind: "done", reason: "declined" }) as Outcome,
  };
  let result: RunLeanResult | undefined;
  try {
    result = await runLean({
      repoRoot: dir.dir,
      issue: 7,
      handlers,
      seed: { version: "test", baseSha: BASE, branch: "lean/issue-7", adopt: HEAD },
      now: clock.now,
    });
  } catch (err) {
    check(false, `(3) the drive threw: ${(err as Error).message}`);
  }
  const steps = result?.run.steps ?? [];
  check(
    steps.some((s) => s.state === "ready" && s.outcome?.kind === "adopted"),
    `(3) the step log carries ready's seeded adoption verdict (${steps.map((s) => `${s.state}:${s.outcome?.kind}`).join(" ")})`,
  );
  check(
    steps.find((s) => s.state === "ready")?.outcome?.adoptedHead === HEAD,
    `(3) and it names the adopted head (${String(steps.find((s) => s.state === "ready")?.outcome?.adoptedHead)})`,
  );
  check(
    !visited.includes("direct") && !steps.some((s) => s.state === "direct"),
    `(3) the walk never visited direct (${visited.join(">")} / ${steps.map((s) => s.state).join(">")})`,
  );
  check(
    visited[0] === "publish",
    `(3) publish is the step right after the adoption (${visited.join(">")})`,
  );
  check(
    result?.run.state === "handed-back" && result?.code === 10,
    `(3) a default-config adoption reviews and hands back as a draft (${String(result?.state)} ${String(result?.code)})`,
  );
  // The record on disk carries the same log the drive returned — the adoption is durable.
  const disk = loadRun(dir.dir, 7);
  check(
    disk?.steps.some((s) => s.state === "ready" && s.outcome?.adoptedHead === HEAD) === true,
    "(3) the state file keeps the seeded verdict",
  );
  dir.cleanup();
}

// ── (4) An `adopted` verdict with no head is refused, not routed.
{
  const dir = tempDir();
  const clock = ticking();
  const visited: string[] = [];
  const handlers: LeanHandlers = {
    ready: async () => ({ kind: "adopted", reason: "claims to adopt" }) as Outcome,
    direct: async () => {
      visited.push("direct");
      return { kind: "fell-through", reason: "never" } as Outcome;
    },
    publish: async () => {
      visited.push("publish");
      return publishOk();
    },
    handback: async () => ({ kind: "done", reason: "reported" }) as Outcome,
  };
  const result = await runLean({
    repoRoot: dir.dir,
    issue: 8,
    handlers,
    seed: { version: "test", baseSha: BASE, branch: "lean/issue-8", adopt: HEAD },
    now: clock.now,
  });
  check(
    result.code === 10 && result.state === "handed-back",
    `(4) a headless adoption hand-backs (${result.state} ${result.code})`,
  );
  check(!visited.includes("publish"), "(4) nothing was pushed on an adoption with no head");
  const ready = result.run.steps.find((s) => s.state === "ready");
  check(
    ready?.outcome?.kind === "adopted",
    `(4) the lying verdict is recorded, and its reason names the refusal (${JSON.stringify(ready?.outcome)?.slice(0, 160)})`,
  );
  check(
    typeof result.run.result?.reason === "string" && /adoptedHead/.test(result.run.result.reason),
    `(4) the run's own reason names the field the adoption is missing (${String(result.run.result?.reason)})`,
  );
  dir.cleanup();
}

process.exit(failures.length > 0 ? 1 : 0);
