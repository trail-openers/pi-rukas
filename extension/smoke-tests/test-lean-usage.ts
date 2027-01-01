#!/usr/bin/env bun
/**
 * lean/usage-sum — what a lean run's children cost, in total and per role
 * (#1920 slice A).
 *
 * The step log now carries one cost row per dispatch on the three dispatching
 * steps, and `leanUsage` folds them into the shape the headless `work` result
 * reports (`usage` / `usage.byRole`) so a host comparing the two engines reads
 * one definition of cost. The two properties that make the fold worth trusting
 * are asserted here, and both are properties of the FOLD, not of any one step:
 *
 *   (1) `byRole` sums to `total` — a role that quietly dropped a row, or a row
 *       counted twice, breaks the invariant the host's cost comparison rests on;
 *   (2) a FAILED dispatch is counted — a child the budget stopped or the
 *       provider killed spent its tokens before anybody knew, so discounting
 *       `ok: false` would report the most expensive failures a run has as free.
 *       This mirrors `usageOf` in `headless/result.ts`, which counts a
 *       `dispatch-failed` event for exactly the same reason.
 *
 * The rows are built by hand here rather than by running a step: the steps' own
 * dispatch sites are pinned in the build / challenge / specify suites, and this
 * file's subject is the arithmetic over whatever the log holds — including a
 * log written by an older run, and one a hand-edit produced.
 */

import type { Step } from "../src/lean/state.ts";
import type { DispatchUsageRow } from "../src/lean/step-budget.ts";
import type { UsageTotals as LeanUsageTotals } from "../src/usage-fold.ts";
import { leanUsage } from "../src/lean/usage-sum.ts";
import { decided } from "./lib/lean-verify-fixture.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** A usage report with recognizable numbers, so a sum that mixed rows is visible. */
function usage(n: number) {
  return { input: n * 10, output: n, cacheRead: n * 2, cacheWrite: n, cost: n / 8, turns: n };
}

function row(role: string, n: number, ok = true): DispatchUsageRow {
  return {
    role,
    ms: n * 1000,
    ok,
    cause: ok ? "output" : "child-exited-with-status",
    started: true,
    terminal: { kind: "status", code: ok ? 0 : 1 },
    usage: usage(n),
  };
}

/**
 * `byRole` is a `Record<string, UsageTotals>`, so under `noUncheckedIndexedAccess`
 * every read of it is `UsageTotals | undefined`. The sums below want numbers, so
 * the undefined arm is resolved here rather than at each read site.
 */
function fieldSum(
  byRole: Record<string, LeanUsageTotals>,
  field: Exclude<keyof LeanUsageTotals, "costFromProvider">,
): number {
  return Object.values(byRole).reduce((a, r) => a + (r?.[field] ?? 0), 0);
}

// ------------------------------------------------------- (1) the empty log
{
  const u = leanUsage([]);
  assert(
    u.total.dispatches === 0 && u.total.input === 0 && Object.keys(u.byRole).length === 0,
    "(1) a log with no dispatches reports zero, not undefined",
  );
  assert(
    u.total.cost === 0 && u.total.turns === 0,
    "(1) every field is a number a JSON document can carry",
  );
}

// --------------------------------- (2) steps with no `dispatches` key are skipped
{
  const steps = [decided("ready", { kind: "ok" }), decided("publish", { kind: "ok" })];
  const u = leanUsage(steps);
  assert(u.total.dispatches === 0, "(2) steps that dispatch nothing contribute nothing");
}

// ------------------------------- (3) byRole sums to total, across steps and roles
{
  const steps = [
    decided("direct", { kind: "ok", dispatches: [row("developer", 1)] }),
    decided("direct", {
      kind: "ok",
      // Two children in one step's row list: a fold that overwrote the role row
      // instead of adding to it would report one dispatch here.
      dispatches: [row("developer", 2), row("adversary", 3)],
    }),
    decided("direct", { kind: "none", dispatches: [row("developer", 4)] }),
  ];
  const u = leanUsage(steps);
  assert(u.total.dispatches === 4, `(3) every dispatch is counted (got ${u.total.dispatches})`);
  const summed = (field: Exclude<keyof LeanUsageTotals, "costFromProvider">): number =>
    fieldSum(u.byRole, field);
  for (const field of ["input", "output", "cacheRead", "cacheWrite", "cost", "turns"] as const) {
    assert(
      summed(field) === u.total[field],
      `(3) byRole sums to total for ${field} (roles ${String(summed(field))}, total ${String(u.total[field])})`,
    );
  }
  assert(
    fieldSum(u.byRole, "dispatches") === u.total.dispatches,
    "(3) the per-role dispatch counts sum to the total count too",
  );
  assert(
    u.byRole.developer?.dispatches === 3 && u.byRole.adversary?.dispatches === 1,
    `(3) each role counts only its own rows (developer ${String(u.byRole.developer?.dispatches)}, adversary ${String(u.byRole.adversary?.dispatches)})`,
  );
  assert(
    u.byRole.developer?.input === 70,
    `(3) a role's usage is the sum over its steps, not one step's (got ${String(u.byRole.developer?.input)})`,
  );
}

// --------------------------- (4) a FAILED dispatch counts, and so does a stopped one
{
  const steps = [
    decided("direct", {
      kind: "exhausted",
      reason: "the developer produced no change",
      dispatches: [row("developer", 5, false)],
    }),
    decided("direct", { kind: "fell-through", dispatches: [row("developer", 6, false)] }),
  ];
  const u = leanUsage(steps);
  assert(
    u.total.dispatches === 2 && u.total.input === 110,
    `(4) a failed child is counted, not discounted (got ${u.total.dispatches} dispatches, input ${u.total.input})`,
  );
  assert(
    u.byRole.developer?.dispatches === 2,
    `(4) and it lands in its role's row (got ${String(u.byRole.developer?.dispatches)})`,
  );
}

// --------------------- (5) the fold reads the LOG, so a resumed run totals once
{
  // A resumed run re-uses the log: an earlier `build:0` outcome and the re-run's
  // `build:1` are both entries, and each records its own child. Discounting one
  // would tell the host the run paid for one round when it paid for two.
  const steps = [
    decided("direct", { kind: "exhausted", dispatches: [row("developer", 1)] }, 0),
    decided("direct", { kind: "ok", dispatches: [row("developer", 1)] }, 1),
  ];
  const u = leanUsage(steps);
  assert(
    u.total.dispatches === 2 && u.total.input === 20,
    `(5) every logged attempt of one state counts (got ${u.total.dispatches}, input ${u.total.input})`,
  );
}

// ------------------- (6) a role named `__proto__` is still a role that cost tokens
//
// `byRole` is keyed by a string the child reported. On a plain object literal
// the assignment to `__proto__` sets the PROTOTYPE rather than a property, so
// that child's cost vanishes from the per-role half of the report while `total`
// still counts it — the two halves of one document disagreeing about the same
// dispatch, and the lost one invisible in a host's per-role table.
{
  const steps = [
    decided("direct", { kind: "ok", dispatches: [row("__proto__", 3)] }),
    decided("direct", { kind: "ok", dispatches: [row("__proto__", 2)] }),
    decided("direct", { kind: "ok", dispatches: [row("developer", 1)] }),
  ];
  const u = leanUsage(steps);
  assert(
    u.total.dispatches === 3 && u.total.input === 60,
    `(6) total counts every dispatch including the odd-named one (got ${u.total.dispatches}, input ${u.total.input})`,
  );
  const odd = u.byRole.__proto__ as LeanUsageTotals | undefined;
  assert(
    odd?.dispatches === 2 && odd.input === 50,
    `(6) a role named __proto__ is counted in byRole, not lost to the prototype (got ${JSON.stringify(odd)})`,
  );
  assert(
    u.byRole.developer?.dispatches === 1,
    `(6) and the ordinary role is unaffected (got ${String(u.byRole.developer?.dispatches)})`,
  );
}

process.exit(exit);
