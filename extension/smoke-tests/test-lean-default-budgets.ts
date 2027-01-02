#!/usr/bin/env bun
/**
 * The shipped lean budgets are one table in code, one in the operator guide, and the arms a real
 * run receives. Keep all three on the same numbers; the arming cases use the production reader and
 * `armBudget`, not the direct-case stub arms.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import {
  type Budget,
  DEFAULT_BUDGETS,
  type WorkConfig,
  loadWorkConfig,
} from "../src/lean/config.ts";
import { armBudget, budgetFor } from "../src/lean/step-budget.ts";
import type { BudgetArms } from "../src/lean/step-budget.ts";
import { makeRepo } from "./lib/lean-config-fixture.ts";

let failures = 0;
function assert(condition: boolean, message: string): void {
  console.log(`${condition ? "✓" : "✗"} ${message}`);
  if (!condition) failures++;
}

const states = ["build", "review", "ci", "derive"] as const;
const documented: Record<string, Budget> = {};
const guide = readFileSync(
  path.resolve(import.meta.dirname, "..", "..", "docs", "lean.md"),
  "utf8",
);
const shippedSection =
  guide.split("**Shipped defaults**")[1]?.split("**When a budget fires.**")[0] ?? "";
for (const line of shippedSection.split("\n")) {
  const match = /^\| `(build|review|ci|derive)` \| (\d+) \| (\d+)(M)? \| (\d+|—) \|$/.exec(line);
  if (!match) continue;
  const state = match[1] as (typeof states)[number];
  const suffix = match[4];
  if ((state === "ci" && suffix !== undefined) || (state !== "ci" && suffix === undefined))
    continue;
  const minutes = match[5] === "—" ? undefined : Number(match[5]);
  documented[state] = {
    turns: Number(match[2]),
    tokens: Number(match[3]) * (suffix === "M" ? 1_000_000 : 1),
    ...(minutes === undefined ? {} : { minutes }),
  };
}
assert(
  states.every((state) => documented[state] !== undefined),
  "the shipped-defaults section documents every state, including rows separated by prose",
);
for (const state of states) {
  const doc = documented[state];
  const actual = DEFAULT_BUDGETS[state];
  assert(doc !== undefined && actual !== undefined, `both tables have ${state}`);
  if (!doc || !actual) continue;
  assert(doc.turns === actual.turns, `${state} turns agree between guide and code`);
  assert(doc.tokens === actual.tokens, `${state} tokens agree between guide and code`);
  assert(
    doc.minutes === actual.minutes &&
      Object.hasOwn(doc, "minutes") === Object.hasOwn(actual, "minutes"),
    `${state} minutes agree between guide and code`,
  );
}
const configurationGuide = readFileSync(
  path.resolve(import.meta.dirname, "..", "..", "docs", "configuration.md"),
  "utf8",
);
assert(
  configurationGuide.includes("800 turns / 150M tokens") &&
    configurationGuide.includes("600 turns / 100M tokens"),
  "the configuration guide states the same build and review defaults",
);

function tick(armed: BudgetArms, turns: number, totalTokens: number): void {
  armed.opts.onProgress?.({ turns, totalTokens } as never);
}

function exerciseArms(cfg: WorkConfig, state: "build" | "review", row: Budget): void {
  const rowBudget = state === "build" ? cfg.budgets.build : budgetFor(cfg, "review");
  const turnsArm = armBudget(rowBudget);
  assert(
    turnsArm.opts.budgetTurns === row.turns && turnsArm.opts.budgetTokens === row.tokens,
    `${state} arms the shipped turn and token ceilings`,
  );
  tick(turnsArm, row.turns + 1, 0);
  const turnStop = turnsArm.fired({} as never);
  assert(
    turnStop?.limit === "turns" && turnStop.value === row.turns,
    `${state} progress aborts at its turn ceiling`,
  );

  const tokenArm = armBudget(rowBudget);
  tick(tokenArm, 500, 100_000_000);
  assert(
    tokenArm.fired({} as never) === undefined && tokenArm.opts.signal?.aborted === false,
    `${state} has headroom at 500 turns and 100M tokens`,
  );
  tick(tokenArm, 500, row.tokens + 1);
  const tokenStop = tokenArm.fired({} as never);
  assert(
    tokenStop?.limit === "tokens" && tokenStop.value === row.tokens,
    `${state} progress aborts at its token ceiling`,
  );
}

// A committed config with no budgets key reads the shipped rows and arms them for real.
{
  const repo = makeRepo({ ".pi/work.json": JSON.stringify({ version: 1 }) });
  try {
    const cfg = await loadWorkConfig(execp, repo.repoRoot, repo.baseSha);
    assert(
      cfg.budgets.build?.turns === 800 && cfg.budgets.build?.tokens === 150_000_000,
      "a config without budgets loads build 800 / 150M",
    );
    assert(
      cfg.budgets.review?.turns === 600 && cfg.budgets.review?.tokens === 100_000_000,
      "a config without budgets loads review 600 / 100M",
    );
    assert(
      cfg.budgets.ci?.turns === 0 && cfg.budgets.ci?.tokens === 0 && cfg.budgets.ci?.minutes === undefined,
      "the ci row has no minute wall",
    );
    assert(
      cfg.budgets.derive?.turns === 30 && cfg.budgets.derive?.tokens === 2_000_000,
      "the derive row is unchanged",
    );
    exerciseArms(cfg, "build", { turns: 800, tokens: 150_000_000 });
    exerciseArms(cfg, "review", { turns: 600, tokens: 100_000_000 });
  } finally {
    repo.cleanup();
  }
}

// A partial override changes only its own state and reaches the production arm.
{
  const repo = makeRepo({
    ".pi/work.json": JSON.stringify({ version: 1, budgets: { build: { turns: 7 } } }),
  });
  try {
    const cfg = await loadWorkConfig(execp, repo.repoRoot, repo.baseSha);
    assert(
      cfg.budgets.build?.turns === 7 && cfg.budgets.build?.tokens === 150_000_000,
      "a build override keeps the shipped token ceiling",
    );
    assert(
      cfg.budgets.review?.turns === 600 && cfg.budgets.review?.tokens === 100_000_000,
      "a build-only override leaves review at its shipped row",
    );
    const armed = armBudget(cfg.budgets.build);
    tick(armed, 8, 0);
    assert(armed.fired({} as never)?.value === 7, "the configured build ceiling reaches armBudget");
  } finally {
    repo.cleanup();
  }
}

// The review row overrides independently as well.
{
  const repo = makeRepo({
    ".pi/work.json": JSON.stringify({ version: 1, budgets: { review: { turns: 9, tokens: 123 } } }),
  });
  try {
    const cfg = await loadWorkConfig(execp, repo.repoRoot, repo.baseSha);
    assert(
      cfg.budgets.review?.turns === 9 && cfg.budgets.review?.tokens === 123,
      "a review override reaches the loaded config",
    );
    assert(
      cfg.budgets.build?.turns === 800,
      "a review-only override leaves build at its shipped row",
    );
    const armed = armBudget(budgetFor(cfg, "review"));
    tick(armed, 10, 0);
    assert(
      armed.fired({} as never)?.value === 9,
      "the configured review ceiling reaches armBudget",
    );
  } finally {
    repo.cleanup();
  }
}

process.exit(failures === 0 ? 0 : 1);
