#!/usr/bin/env bun
/**
 * lean/state-outcome — the `dispatches` field of one step's outcome (#1920 A).
 *
 * The dispatching step (`direct`) records one cost row per child it paid for, and a later result folds those rows into the
 * per-role usage a host reads. So a row that is merely PRESENT but the wrong
 * shape is not detail — it is a cost figure that reads as evidence and sums to
 * nothing, or, worse, subtracts: a negative `cost` lowers a total, a missing
 * `usage` reads as a free child, and a row with no `role` cannot be attributed
 * to one at all. `assertRun` refuses each at load, with the step's own key in
 * the message, and the cases go through `loadRun` — the entry point the engine
 * drives from — so a file this shape can never be driven.
 *
 * Split from `test-lean-state-outcome.ts` (the 500-line cap) along the field:
 * that file keeps the ownership rule for the fields `publish` and `verify`
 * produce; this one owns the array a dispatching step produces.
 *
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { errorOutcome } from "../src/lean/error-outcome.ts";
import { INITIAL_COUNTERS, type LeanState, leanStateFile, loadRun } from "../src/lean/state.ts";
import { FIXTURE_BASE_SHA, makeAssert, tempDir } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

const CLOCK = 1000;

/** A usage report and a dispatch row, in the shape the dispatching steps write. */
const USAGE = {
  input: 10,
  output: 3,
  cacheRead: 2,
  cacheWrite: 1,
  turns: 4,
  cost: 0.5,
};
const ROW = { role: "developer", ms: 1_000, ok: true, usage: USAGE };

/** The same row with a distinct `role`, so a byRole fold cannot merge the two. */
const OTHER = { ...ROW, role: "adversary" };

/**
 * A run whose ONLY fault is the `dispatches` field under test. Everything else
 * is the shape a real run writes — the same base, counters and states — so a
 * refusal that came from anything else would be a false alarm.
 */
function seedWithOutcome(
  dir: string,
  issue: number,
  state: LeanState,
  outcome: Record<string, unknown>,
): void {
  mkdirSync(path.dirname(leanStateFile(dir, issue)), { recursive: true });
  const seed = {
    schema: 1,
    issue,
    version: "test",
    models: {},
    baseSha: FIXTURE_BASE_SHA,
    branch: `feature/issue-${issue}`,
    state: "handback",
    counters: INITIAL_COUNTERS,
    steps: [
      {
        key: `${issue}:${state}:0`,
        state,
        startedAt: CLOCK,
        endedAt: CLOCK,
        outcome,
      },
    ],
  };
  writeFileSync(leanStateFile(dir, issue), JSON.stringify(seed, null, 2), "utf8");
}

/** A `direct` step — the one dispatching state allowed to carry rows. */
const direct = (issue: number, outcome: Record<string, unknown>) => ({
  state: "direct" as const,
  key: `${issue}:direct:0`,
  outcome,
});

/** The bad shapes, each in the one field position the case is about. */
const BAD: readonly [string, number, ReturnType<typeof direct>, RegExp][] = [
  [
    "a dispatches field that is not an array",
    70,
    direct(70, { kind: "delivered", dispatches: "not an array" }),
    /dispatches must be an array/,
  ],
  [
    "a row that is not an object",
    71,
    direct(71, { kind: "delivered", dispatches: [null] }),
    /dispatches\[0\] must be an object/,
  ],
  [
    "a row with no usage report",
    72,
    direct(72, {
      kind: "delivered",
      dispatches: [{ role: "developer", ms: 1, ok: true }],
    }),
    /usage must carry non-negative integer/,
  ],
  [
    "a row whose cost is negative",
    73,
    direct(73, {
      kind: "delivered",
      dispatches: [{ role: "developer", ms: 1, ok: true, usage: { ...USAGE, cost: -1 } }],
    }),
    /usage must carry non-negative integer/,
  ],
  [
    "a row whose turns count is fractional",
    74,
    direct(74, {
      kind: "delivered",
      dispatches: [{ role: "developer", ms: 1, ok: true, usage: { ...USAGE, turns: 1.5 } }],
    }),
    /usage must carry non-negative integer/,
  ],
  [
    "a row whose input is infinite (1e400 arrives as Infinity from JSON)",
    75,
    direct(75, {
      kind: "delivered",
      dispatches: [
        {
          role: "developer",
          ms: 1,
          ok: true,
          usage: { ...USAGE, input: 1e400 },
        },
      ],
    }),
    /usage must carry non-negative integer/,
  ],
  [
    "a row whose ok is a string",
    76,
    direct(76, {
      kind: "delivered",
      dispatches: [{ role: "developer", ms: 1, ok: "yes", usage: USAGE }],
    }),
    /\.ok must be a boolean/,
  ],
  [
    "a row with no role, which no byRole row can hold it",
    77,
    direct(77, {
      kind: "delivered",
      dispatches: [{ role: "", ms: 1, ok: true, usage: USAGE }],
    }),
    /\.role must be a non-empty string/,
  ],
  [
    "a row whose ms is not finite",
    78,
    direct(78, {
      kind: "delivered",
      dispatches: [{ role: "developer", ms: 1e400, ok: true, usage: USAGE }],
    }),
    /\.ms must be a finite number/,
  ],
  [
    "more rows than any one step can dispatch",
    80,
    direct(80, {
      kind: "delivered",
      dispatches: Array.from({ length: 17 }, (_, i) => ({
        ...ROW,
        role: `r${String(i)}`,
      })),
    }),
    /must hold at most 16 rows/,
  ],
];

for (const [label, issue, step, expect] of BAD) {
  const { dir, cleanup } = tempDir();
  try {
    seedWithOutcome(dir, issue, step.state, step.outcome);
    let thrown: unknown;
    try {
      loadRun(dir, issue);
    } catch (err) {
      thrown = err;
    }
    assert(
      thrown instanceof Error && thrown.name === "LeanStateError",
      `a bad record (${label}) is refused at load (got: ${String(thrown)})`,
    );
    assert(
      expect.test((thrown as Error)?.message ?? ""),
      `the refusal for ${label} says what is wrong (got: ${(thrown as Error)?.message})`,
    );
    assert(
      (thrown as Error)?.message.includes(step.key) === true,
      `the refusal names the step key (got: ${(thrown as Error)?.message})`,
    );
  } finally {
    cleanup();
  }
}

// A well-formed record loads and keeps its rows — and an EMPTY row list records
// no key at all, because `[]` would tell the fold "this step paid for zero
// children" where the truth is "this step is not one that dispatches".
for (const [label, issue, outcome, expected] of [
  ["one row", 86, { kind: "delivered", dispatches: [ROW] }, 1],
  ["an empty row list", 88, { kind: "delivered", dispatches: [] }, undefined],
] as const) {
  const { dir, cleanup } = tempDir();
  try {
    seedWithOutcome(dir, issue, "direct", outcome);
    let thrown: unknown;
    let loaded: ReturnType<typeof loadRun>;
    try {
      loaded = loadRun(dir, issue);
    } catch (err) {
      thrown = err;
    }
    assert(thrown === undefined, `a valid record with ${label} loads (got: ${String(thrown)})`);
    const rows = loaded?.steps?.[0]?.outcome?.dispatches;
    assert(
      rows?.length === expected || (expected === undefined && rows === undefined),
      `${label}: got ${JSON.stringify(rows)}, expected ${String(expected)}`,
    );
  } finally {
    cleanup();
  }
}

// ── `review` is a row-stating state, on BOTH paths a step's cost takes ───────
//
// `review` pays for a reviewer, six lenses and a fixer per round, so its cost is
// the most expensive number a lean run produces. It also arms no per-child
// ceiling of its own, so it is NOT one of the budget states — and the two
// membership lists are therefore separate, in two different modules, with no
// type checking the difference. Both are pinned here because each fails
// silently: a loader that refused the field would drop the step's rows on load,
// and an `errorOutcome` that did not know the state would drop them on the way
// to the handback. Neither is visible to whoever reads the state file next.
{
  const { dir, cleanup } = tempDir();
  try {
    seedWithOutcome(dir, 90, "review", { kind: "done", dispatches: [ROW] });
    let thrown: unknown;
    let loaded: ReturnType<typeof loadRun>;
    try {
      loaded = loadRun(dir, 90);
    } catch (err) {
      thrown = err;
    }
    assert(thrown === undefined, `a review step's rows load (got: ${String(thrown)})`);
    assert(
      loaded?.steps?.[0]?.outcome?.dispatches?.length === 1,
      "the review step keeps its row through the loader",
    );
  } finally {
    cleanup();
  }

  // The throw path: the same rows, off an error, onto the record the handback
  // writes. `ReviewInfraError` carries `dispatches` for exactly this.
  const thrown = new Error("the fixer rewrote a frozen test") as Error & {
    dispatches: (typeof ROW)[];
  };
  thrown.dispatches = [ROW];
  assert(
    errorOutcome("review", thrown).dispatches?.length === 1,
    "a review step's rows survive its throw into the handback record",
  );
  // …and `ready`, which pays for the `derive` intake's one drafting child. Before
  // `ready` joined the set its rows were DROPPED on the way to the record — silently,
  // because a state outside the set is not refused, it is filtered — so a derive run
  // reported no cost for the model it billed. The same throw path has to admit them.
  assert(
    errorOutcome("ready", thrown).dispatches?.length === 1,
    "a ready step's rows survive its throw into the record",
  );
  // And the asymmetry, stated as a positive: a state that never dispatches
  // records nothing, so the widening named two states and not everything.
  assert(
    errorOutcome("not-ready", thrown).dispatches === undefined,
    "a step that dispatches nothing still records no rows — `review` and `ready` are added, not everything",
  );
}

// Required-output misses are direct-step evidence, not a field any state can forge.
for (const [label, issue, state, outcome, expected] of [
  [
    "direct keeps the names",
    91,
    "direct",
    { kind: "fell-through", missingRequiredOutputs: ["Gate table"] },
    true,
  ],
  [
    "ready cannot forge them",
    92,
    "ready",
    { kind: "ok", missingRequiredOutputs: ["Gate table"] },
    false,
  ],
] as const) {
  const { dir, cleanup } = tempDir();
  try {
    seedWithOutcome(dir, issue, state, outcome);
    let thrown: unknown;
    let loaded: ReturnType<typeof loadRun> | undefined;
    try {
      loaded = loadRun(dir, issue);
    } catch (err) {
      thrown = err;
    }
    if (expected) {
      assert(thrown === undefined, `${label} loads`);
      assert(
        loaded?.steps[0]?.outcome?.missingRequiredOutputs?.[0] === "Gate table",
        `${label} survives the loader`,
      );
    } else {
      assert(
        thrown instanceof Error && thrown.message.includes("missingRequiredOutputs"),
        `${label} is refused at load`,
      );
    }
  } finally {
    cleanup();
  }
}

// The run-start declaration survives a resume and is validated on load.
{
  const { dir, cleanup } = tempDir();
  try {
    seedWithOutcome(dir, 97, "direct", { kind: "fell-through" });
    const file = leanStateFile(dir, 97);
    const seed = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    seed.requiredOutputs = ["Gate table"];
    writeFileSync(file, JSON.stringify(seed), "utf8");
    assert(
      loadRun(dir, 97)?.requiredOutputs?.[0] === "Gate table",
      "the run declaration survives loadRun",
    );
    seed.requiredOutputs = [];
    writeFileSync(file, JSON.stringify(seed), "utf8");
    let thrown: unknown;
    try {
      loadRun(dir, 97);
    } catch (err) {
      thrown = err;
    }
    assert(
      thrown instanceof Error && thrown.message.includes("requiredOutputs"),
      "loadRun refuses an empty run declaration",
    );
  } finally {
    cleanup();
  }
}

process.exit(failures());
