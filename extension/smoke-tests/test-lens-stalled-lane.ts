#!/usr/bin/env bun
/**
 * #2943 AC3 — one stalled lens costs that LANE its remaining attempts, not the round.
 *
 * The field cost this ticket names is ~40 minutes and ~40 M tokens spent to re-judge five
 * lanes whose verdicts were already in hand, because the only answer to an incomplete round
 * was the whole round again. The binding PM resolution routes the stalled lens "through the
 * existing per-lens retry loop" rather than adding a second re-dispatch mechanism, and that
 * loop already carries the two rules the criterion needs:
 *
 *   - the attempts are PER LENS (`MAX_LENS_ATTEMPTS` in `runLensChild`), so a re-dispatch of
 *     the stalled lane spawns that one lens and cannot touch a lane-mate;
 *   - a death that is a bound rather than a fault is NEVER retried
 *     (`lensRetryAllowed` / `NEVER_RETRIED`), because re-spending a bound on a child that did
 *     not answer within it is pure loss.
 *
 * So this row is about the boundary between those two, which nothing covered: the row with
 * six lenses, one of which stalls. It asserts the stalled lane's dispatches are counted on
 * its own, the healthy lanes are dispatched exactly once each, and a lane the repeat bound
 * ended is not silently granted a fresh full set of attempts.
 */

import { mock } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isolateLedger } from "./lib/review-ledger-test-helpers.ts";

isolateLedger();

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** Every `spawnSpecialist` call, tagged with the lens it was for. */
const dispatches: string[] = [];
let responder: (lens: string, n: number) => unknown = () => ({
  role: "code-review-specialist",
  ok: true,
  text: "Checked the diff; nothing in this lane.\n\nSkill Load Status: SUCCESS",
  toolUses: [],
  ms: 10,
  exitCode: 0,
});

mock.module(new URL("../src/spawn.ts", import.meta.url).href, () => ({
  makeRunId: () => "run-2943",
  spawnSpecialist: async (
    spec: { lens?: string },
    _opts: unknown,
  ): Promise<unknown> => {
    const lens = (spec as { lens?: string }).lens ?? "?";
    dispatches.push(lens);
    return responder(lens, dispatches.filter((l) => l === lens).length);
  },
}));

const { runLensChild } = await import("../src/lens-review-child.ts");
const { MAX_LENS_ATTEMPTS } = await import("../src/lens-review-child.ts");
const { LENS_ROSTER } = await import("../src/lens-roster.ts");

const ALL_SKILLS = LENS_ROSTER.map((l) => l.skill);

function skillsDir(): { dir: string; cleanup: () => void } {
  const dir = path.join(mkdtempSync(path.join(os.tmpdir(), "lens2943-")), "skills");
  mkdirSync(dir, { recursive: true });
  let prec = 10;
  for (const s of ALL_SKILLS) {
    const d = path.join(dir, s);
    mkdirSync(d, { recursive: true });
    writeFileSync(path.join(d, "SKILL.md"), `---\nname: ${s}\nprecedence: ${String(prec)}\n---\n`);
    prec += 10;
  }
  return {
    dir,
    cleanup: () => {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {}
    },
  };
}

const fx = skillsDir();
process.env.PI_ENSEMBLE_SKILLS_DIR = fx.dir;

const okReply = {
  role: "code-review-specialist",
  ok: true,
  text: "Checked the diff; nothing in this lane.\n\nSkill Load Status: SUCCESS",
  toolUses: [],
  ms: 10,
  exitCode: 0,
};

function lane(name: string, skill: string, precedence: number) {
  return { name, skill, precedence };
}

/** Run six lenses, one of which is the stalled one. */
async function sixLanes(
  stalledSkill: string,
  stalledReply: (n: number) => unknown,
): Promise<{ results: { lens: string; attempts: number; blocked: boolean; findings: unknown[] }[]; dispatches: Record<string, number> }> {
  dispatches.length = 0;
  responder = (lens, n) => (lens === stalledSkill ? stalledReply(n) : okReply);
  const roster = LENS_ROSTER.map((l, i) => lane(l.name.toUpperCase(), l.skill, (i + 1) * 10));
  const results = [];
  for (const l of roster) {
    results.push(
      await runLensChild({
        lens: { name: l.name, skill: l.skill, precedence: l.precedence },
        runId: "run-2943",
        skillsDir: fx.dir,
        context: "",
        roster: [],
        opts: { diff: "diff" },
        bumpBatch: () => {},
      }),
    );
  }
  const counts: Record<string, number> = {};
  for (const d of dispatches) counts[d] = (counts[d] ?? 0) + 1;
  return { results, dispatches: counts };
}

const SECURITY = "SECURITY";

// (R1) five healthy lanes are dispatched exactly ONCE each while one stalls: the stalled
// lane's retries are its own, and no lane-mate is re-spent.
{
  const { results, dispatches: counts } = await sixLanes(SECURITY, () => ({
    ...okReply,
    ok: false,
    exitCode: 1,
    killCause: "inactivity" as const,
    text: "",
    toolUses: [],
  }));
  const healthy = results.filter((r) => r.lens !== "SECURITY");
  const stray = healthy.filter((r) => (counts[r.lens] ?? 0) !== 1);
  assert(
    stray.length === 0,
    `(R1) the five healthy lanes are each dispatched once while one stalls (${JSON.stringify(counts)})`,
  );
  const stalled = results.find((r) => r.lens === "SECURITY");
  assert(
    (counts[SECURITY] ?? 0) === MAX_LENS_ATTEMPTS,
    `(R1) the stalled lane spent its own per-lens attempts (${String(counts[SECURITY])}/${String(MAX_LENS_ATTEMPTS)})`,
  );
  assert(stalled?.blocked === true, "(R1) and it is the only blocked lane");
  assert(
    healthy.every((r) => r.blocked === false),
    "(R1) the other five keep the verdicts their children signed",
  );
}

// (R2) AC3's other half, from the binding resolution: a lens ended by a BOUND (the repeat
// detector's end, or any never-retried cause) is NOT re-run — re-spawning would spend the
// bound again — while its five lane-mates are untouched.
for (const cause of ["child-bound", "token-budget", "no-progress", "stall"] as const) {
  const { dispatches: counts } = await sixLanes(SECURITY, () => ({
    ...okReply,
    ok: false,
    exitCode: null,
    killCause: cause,
    text: "",
    toolUses: [],
  }));
  assert(
    (counts[SECURITY] ?? 0) === 1,
    `(R2) a "${cause}" end is not retried (${String(counts[SECURITY])} dispatch)`,
  );
}

// (R3) #2943's own bound: the repeat bound ends the child WITHOUT a kill cause (the findings
// must survive), so the retry loop cannot read it from `killCause`. The lane's bound facts
// must not buy it a fresh full set of attempts by being mistaken for a transient failure —
// a bounded child that filed nothing has already spent its bound, and re-spawning six times
// is the exact waste this ticket removes.
{
  const { dispatches: counts } = await sixLanes(SECURITY, () => ({
    ...okReply,
    ok: false,
    exitCode: null,
    killCause: undefined,
    text: "",
    toolUses: [],
    boundedPartial: { bound: "repeat", turns: 120, tokens: 40_000_000, unchangedTurns: 120 },
  }));
  const n = counts[SECURITY] ?? 0;
  assert(
    n === 1,
    `(R3) a lane the repeat bound ended is reported with its facts, not re-run (${String(n)} dispatch${n === 1 ? "" : "es"})`,
  );
}

// (R4) a transient failure DOES still get its attempts — the rule above is about bounds, not
// about ending the retry loop for a lane that could recover.
{
  const { dispatches: counts } = await sixLanes(SECURITY, (n) =>
    n === 1
      ? { ...okReply, ok: false, exitCode: 1, text: "", toolUses: [] }
      : okReply,
  );
  assert(
    (counts[SECURITY] ?? 0) === 2,
    `(R4) a transient lane failure is retried, and the lane recovers (${String(counts[SECURITY])} dispatches)`,
  );
}

fx.cleanup();
process.exit(exit);
