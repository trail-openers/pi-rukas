#!/usr/bin/env bun
/**
 * lean/spec-derive — the deriving child's budget (R3): the arms that reach the child, the handback a
 * breach becomes, and the `budgets.derive` row with its shipped default.
 *
 * Split out of `test-lean-spec-derive.ts`, which judges the contract the child may return.
 */

import { DERIVE_DEFAULT_BUDGET } from "../src/lean/derive-budget.ts";
import { DERIVE_ROLE, SpecDeriveError, deriveBudget, deriveSpec } from "../src/lean/spec-derive.ts";
import type { BudgetArms } from "../src/lean/step-budget.ts";
import type { DispatchResult } from "../src/types.ts";
import { deriveReply } from "./lib/lean-spec-intake-fixtures.ts";

let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    failed = 1;
  }
}

/** A clean child result carrying `text`. */
function reply(text: string): DispatchResult {
  return { role: "explore", ok: true, text, toolUses: [], exitCode: 0, ms: 10 };
}

const BULLETS = ["the run declines a no-block issue under require", "a derived spec is persisted"];

// ── The budget arms reach the child, so a ceiling really bounds it (R3).
{
  // #2759 — the shipped row has no minutes, so a repository row's minutes is what is forwarded.
  let seenArms: Pick<BudgetArms, "opts"> | undefined;
  await deriveSpec(
    { title: "t", body: "b" },
    (_spec, arms) => {
      seenArms = arms;
      return Promise.resolve(reply(deriveReply(BULLETS)));
    },
    { budget: { ...DERIVE_DEFAULT_BUDGET, minutes: 10 } },
  );
  assert(
    seenArms?.opts?.childBoundMs === 10 * 60_000,
    `the minutes lever is forwarded as childBoundMs (got ${String(seenArms?.opts?.childBoundMs)})`,
  );
  assert(
    seenArms?.opts?.signal !== undefined && seenArms?.opts?.onProgress !== undefined,
    "the turns/tokens lever is forwarded as a signal and a progress hook",
  );
  assert(
    seenArms?.opts?.budgetTurns === DERIVE_DEFAULT_BUDGET.turns,
    `budgetTurns is forwarded so the steer has its denominator (got ${String(seenArms?.opts?.budgetTurns)})`,
  );
}

// ── A budget breach is a handback naming the lever, not a decline.
{
  const arms: BudgetArms = {
    opts: { childBoundMs: 1000 },
    fired: () => ({ limit: "minutes", value: 10, used: 11 }),
  };
  let threw: unknown;
  try {
    await deriveSpec(
      { title: "t", body: "b" },
      () => Promise.resolve(reply(deriveReply(BULLETS))),
      {
        arms: () => arms,
      },
    );
  } catch (err) {
    threw = err;
  }
  assert(
    threw instanceof SpecDeriveError,
    `a ceiling stop is a SpecDeriveError (got ${String(threw)})`,
  );
  const message = threw instanceof Error ? threw.message : "";
  assert(
    message.includes("minutes") && message.includes("10"),
    `…naming the lever and its value (got ${JSON.stringify(message)})`,
  );
}

// ── The budget row: its own key, its own defaults, and a config override wins.
{
  assert(
    DERIVE_ROLE === "explore",
    `the deriving child is the read-only role (got ${DERIVE_ROLE})`,
  );
  // #2759 — no shipped minutes: the ceiling is turns and tokens; a repository row may add minutes.
  assert(
    DERIVE_DEFAULT_BUDGET.minutes === undefined && DERIVE_DEFAULT_BUDGET.turns <= 60,
    `the shipped ceiling is a modest one with no minute guess — ${String(DERIVE_DEFAULT_BUDGET.turns)} turns`,
  );
  const withRow = deriveBudget({
    version: 1,
    autoMerge: false,
    verify: {},
    budgets: { derive: { turns: 5, tokens: 1000, minutes: 2 } },
  });
  assert(
    withRow.turns === 5 && withRow.minutes === 2,
    `a .pi/work.json budgets.derive row is honoured (got ${JSON.stringify(withRow)})`,
  );
  const withoutRow = deriveBudget({ version: 1, autoMerge: false, verify: {}, budgets: {} });
  assert(
    withoutRow.turns === DERIVE_DEFAULT_BUDGET.turns,
    `no row falls back to the shipped ceiling (got ${JSON.stringify(withoutRow)})`,
  );
  assert(
    deriveBudget(undefined).turns === DERIVE_DEFAULT_BUDGET.turns,
    "a run with no config at all still bounds the child's turns",
  );
}

process.exit(failed);
