#!/usr/bin/env bun
/**
 * lean/land — who may say that a run merges (#2676): a resume may lower the stored value and
 * never raises it, and the production entry point puts the option on the record.
 */
import { runWorkLean } from "../src/lean/command.ts";
import { loadRun, saveRun } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs, walk } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots, makeRepo } from "./lib/lean-review-fixtures.ts";
import { type Caller, json, rigFor } from "./lib/lean-merge-permission-rig.ts";

const { assert, failures } = makeAssert();

// ── a resume may lower the stored value and never raises it ────────────────
for (const [first, second, kept, lands] of [
  ["allowed", undefined, "allowed", true],
  ["allowed", "never", "never", false],
  ["never", undefined, "never", false],
  ["never", "allowed", "never", false],
  [undefined, "allowed", undefined, false],
  [undefined, "never", "never", false],
] as [Caller | undefined, Caller | undefined, Caller | undefined, boolean][])
  // A process that died inside `land`, and one that died after `ci` and before `land`.
  for (const died of ["in land", "before land"]) {
    const { rig } = await rigFor("github", first === undefined && second === "never" ? { workJson: json({ autoMerge: true }) } : {});
    const land = rig.handlers.land;
    rig.handlers.land = () => {
      throw Object.assign(new Error("killed"), { killed: true });
    };
    await rig.drive(first === undefined ? {} : { callerMerge: first });
    const { result: _stamp, ...rest } = rig.stored();
    const before = rest.steps.filter((s) => s.state !== "land" && s.state !== "handback");
    const pending = rest.steps
      .filter((s) => s.state === "land")
      .map((s) => ({ key: s.key, state: s.state, startedAt: s.startedAt }));
    saveRun(rig.repoRoot, { ...rest, state: "land", steps: died === "in land" ? [...before, ...pending] : before });
    rig.handlers.land = land as NonNullable<typeof land>;
    const r = await rig.drive(second === undefined ? {} : { callerMerge: second });
    assert(
      rig.forge.read().merged === lands && r.run.callerMerge === kept && rig.stored().callerMerge === kept,
      `resume, died ${died}, created ${String(first)}, resumed ${String(second)}: ${String(kept)} decides (${walk(r.run)} ${String(r.run.callerMerge)})`,
    );
  }
{
  const { rig } = await rigFor("github", {});
  await rig.drive({ callerMerge: "never" });
  saveRun(rig.repoRoot, { ...rig.stored(), callerMerge: "yes" } as never);
  let threw = "";
  try {
    rig.stored();
  } catch (err) {
    threw = String(err);
  }
  assert(/callerMerge/.test(threw), `a record with another value is refused at load (${threw.slice(0, 200)})`);
}

// ── the production entry point hands the option to the record ──────────────
for (const caller of ["allowed", "never", undefined] as (Caller | undefined)[]) {
  const { repoRoot } = makeRepo();
  // No `.pi/work.json`: `ready` ends the run as a setup fault before it reads the issue or calls a model.
  const { result } = await runWorkLean(repoRoot, 7, { headless: true, ...(caller ? { callerMerge: caller } : {}) });
  const stored = loadRun(repoRoot, 7) as unknown as { callerMerge?: string };
  assert(
    result.run.steps.length === 1 && stored.callerMerge === caller && "callerMerge" in stored === (caller !== undefined),
    `runWorkLean, ${String(caller)}: on the record from its first save (${JSON.stringify(stored.callerMerge)} ${walk(result.run)})`,
  );
}

cleanupRigs();
cleanupRoots();
process.exit(failures());
