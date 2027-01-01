#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-proof-bound-end-budget-stop — #3043 AC4(b) + AC2: a proof reviewer the
 * STEP's tokens lever stopped keeps the findings it filed.
 *
 * Split out of `test-lean-proof-bound-end-kill.ts` (same rows, same rig) to keep both files under
 * the 500-line cap; the kill suite stays the home of the silence-kill attribution rows.
 *
 * The stop is driven the way the real one happens: the stub calls the dispatch's own `onProgress`
 * past the armed `budgets.review.tokens` ceiling (the ONLY seam `armBudget` measures), the breach
 * aborts the dispatch's `signal` — the abort the step's own AbortController raises, the exact one
 * `spawn.ts` turns into `killCause: "abort"` — and the stub returns the shape that abort really
 * leaves (`ok: false`, kill cause abort, AC4's stub-shape ruling), never a hand-written
 * token-budget cause. T2's reply closes with the done sentinel: the stop is still never promoted
 * to a salvaged done (the breach-stays-a-breach invariant
 * `test-lean-proof-bound-end-done.ts` D2 merged), while the counters carry what the seat filed.
 */
import { defaultConfig } from "../src/lean/config.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { REGRESSION_CHECK, direct } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { FINDING } from "./lib/lean-proof-seat-shared.ts";
import { type DispatchSpec, cleanupRoots, result } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

try {
  // ── (T1/T2) #3043 AC4(b) + AC2: a reviewer the STEP's tokens lever stopped keeps the
  // findings it filed. The stop is driven the way the real one happens: the stub calls the
  // dispatch's own `onProgress` past the armed `budgets.review.tokens` ceiling (the ONLY seam
  // `armBudget` measures), the breach aborts the dispatch's `signal` — the abort the step's
  // own AbortController raises, the exact one `spawn.ts` turns into `killCause: "abort"` —
  // and the stub returns the shape that abort really leaves (`ok: false`, kill cause abort,
  // AC4's stub-shape ruling), never a hand-written token-budget cause. T2's reply closes with
  // the done sentinel: the stop is still never promoted to a salvaged done (the breach-stays-
  // a-breach invariant `test-lean-proof-bound-end-done.ts` D2 merged), while the counters carry
  // what the seat filed.
  const stopRows = [
    {
      tag: "T1",
      reply: `${FINDING}\n${FINDING.replace("add() subtracts", "add() never adds")}\nReview complete`,
      findings: 2,
    },
    { tag: "T2", reply: `${FINDING}\nREVIEW: DONE`, findings: 1 },
  ] as const;
  for (const row of stopRows) {
    const cfg = defaultConfig();
    cfg.budgets.review = { turns: 0, tokens: 10_000, minutes: 0 };
    let aborted = false;
    const r = await direct(
      async (spec: DispatchSpec, o) => {
        put(spec.cwd as string, "proof-checks/b.sh", REGRESSION_CHECK);
        o?.onProgress?.({
          role: "developer",
          turns: 3,
          toolUses: 0,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 3 },
          totalTokens: 20_000,
          elapsedMs: 1_000,
          done: false,
        });
        aborted = o?.signal?.aborted === true;
        // The abort the step's own AbortController raises on the tokens breach —
        // the cause `spawn.ts`'s resolver reads off the abort flag (AC4's stub shape:
        // ok false, kill cause abort), never a hand-written token-budget cause.
        return result({
          role: "developer",
          text: row.reply,
          ok: false,
          exitCode: null,
          killCause: "abort",
        });
      },
      { loadConfig: async () => cfg },
    );
    const reason = (r.outcome?.reason ?? "") + (r.threw?.message ?? "");
    assert(
      aborted,
      `(${row.tag}) the tokens breach aborted the dispatch's signal before the child replied (${String(aborted)})`,
    );
    assert(
      r.outcome?.kind === "error" &&
        /^review incomplete: review stopped: tokens budget 10000 exceeded/.test(
          r.outcome?.message ?? "",
        ),
      `(${row.tag}) the tokens stop keeps the step's budget sentence, never a done (${r.outcome?.kind}: ${r.outcome?.reason ?? r.threw?.message})`,
    );
    assert(
      r.outcome?.findings === row.findings &&
        (r.outcome?.proven ?? 0) === 0 &&
        reason.includes(`findings=${String(row.findings)}`),
      `(${row.tag}) the stopped reviewer hands back naming its ${String(row.findings)} filed findings, in the counters and the reason (${String(r.outcome?.findings)}; ${reason.slice(0, 200)})`,
    );
    assert(
      (r.outcome?.directSalvage ?? []).length === row.findings &&
        row.reply
          .split("\n")
          .filter((line) => line.startsWith("FINDING:"))
          .every((line) =>
            (r.outcome?.directSalvage ?? []).some((salvaged) =>
              salvaged.includes(line.split(" | ").at(-1) ?? line),
            ),
          ),
      `(${row.tag}) the incomplete arm publishes every salvaged finding (${JSON.stringify(r.outcome?.directSalvage)})`,
    );
  }
} finally {
  cleanupRoots();
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-proof-bound-end-budget-stop");
