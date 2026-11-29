#!/usr/bin/env bun
/**
 * The direct attempt's PURSE and its share of the cell — the two bounds the direct seat sits under
 * that no other step's tests can state for it (#2676).
 *
 * (m) THE PURSE. The edge that entered `direct` billed one build round (`machine.ts` viaBuild), so
 * the step may spend only the children that round pays for — the same rule `lean/build.ts` runs by
 * (`max(0, cap - dispatched - 1)`). Four readings: at the cap the step buys nobody; one round left
 * buys exactly the one child that round pays for; two rounds left buys the child and its one
 * re-buy and stops at the cap; and a dispatch seam that rejects loses neither the rows it already
 * paid for nor the run.
 *
 * (n) The base-commit config read is the source-only rule's own source, so a rejected read is not
 * "no test location configured" — the step buys nobody and names the read that failed.
 *
 * (p) THE PRE-VERIFY SHARE. The direct seat is a builder on the wire before any gate has read the
 * work, so its wall time belongs to the share the steps before the first verify share, exactly as
 * `specify` and `challenge` do. The two readings — the log with the direct row and the log without
 * it — are the assertion: a share that ignored `direct` would answer identically either way.
 * `PI_ENSEMBLE_LEAN_PRE_VERIFY_SHARE=0` exempts it, as it exempts every other step the bound
 * reads.
 *
 * Split from `test-lean-direct-first-on-arm.ts` for the repository's 500-line cap; the driven
 * fixtures are the same `lib/lean-direct-on-arm.ts` the on arm drives, so nothing here restates a
 * harness.
 */
import assert from "node:assert";
import type { Step } from "../src/lean/state.ts";
import { preVerifyShare } from "../src/lean/pre-verify-share.ts";
import { withEnv } from "./lib/env-scope.ts";
import { SOURCE_WRITE } from "./lib/lean-direct-rows.ts";
import { ON_ISSUE, runDirectCase } from "./lib/lean-direct-on-arm.ts";

/** The switch, set once for the whole file: these are the ON-arm cases. */
const ON: Record<string, string | undefined> = {
  PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
  PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
};

// ---------------------------------------------------------------------------
// (m) THE PURSE.
{
  // At the cap: the table has no round left, so no child goes on the wire at all.
  const atCap = await withEnv(ON, () =>
    runDirectCase({
      turns: [{ writes: SOURCE_WRITE }],
      directFirst: true,
      buildAttempts: 3,
      maxChildren: 3,
    }),
  );
  const atCapRow = atCap.result.run.steps.find((s) => s.state === "direct")?.outcome;
  assert.equal(atCap.prompts.length, 0, "(m) at the cap the step dispatches nobody");
  assert.equal(
    atCapRow?.kind,
    "fell-through",
    `(m) at the cap the step falls through (got ${String(atCapRow?.kind)})`,
  );
  assert.match(
    String(atCapRow?.reason ?? ""),
    /purse/,
    `(m) and the reason names the spent purse (got ${JSON.stringify(atCapRow?.reason)})`,
  );
  assert.equal(
    atCap.result.run.steps.some((s) => s.state === "specify" && s.outcome?.kind === "ok"),
    true,
    "(m) at the cap the run still takes the spec route",
  );

  // One round LEFT in the purse: the table billed two of its three rounds before the step was
  // entered, so the step's own child is the round the entry edge paid for and the ceiling stop that
  // ended it buys NOTHING further. `max(0, cap - attempts)` without the `- 1` — the pre-fix rule —
  // bought a second child here, a dispatch the run had no round to pay for.
  const atCeiling = await withEnv(ON, () =>
    runDirectCase({
      turns: [{ writes: SOURCE_WRITE }],
      directFirst: true,
      childStop: { limit: "turns", value: 3, used: 4 },
      stopFromChild: 1,
      buildAttempts: 2,
      maxChildren: 3,
    }),
  );
  assert.equal(
    atCeiling.prompts.length,
    1,
    `(m) a visit with one round left buys the one child that round pays for (got ${String(atCeiling.prompts.length)})`,
  );
  const ceilingRow = atCeiling.result.run.steps.find((s) => s.state === "direct")?.outcome;
  assert.equal(
    ceilingRow?.kind,
    "delivered",
    `(m) the stopped child's work still folds and delivers (got ${String(ceilingRow?.kind)})`,
  );

  // Two rounds LEFT in the purse: the ceiling stop that ended the first child DOES buy the second,
  // and the cap stops the step there rather than buying a third.
  const withPurse = await withEnv(ON, () =>
    runDirectCase({
      turns: [{ writes: SOURCE_WRITE }],
      directFirst: true,
      childStop: { limit: "turns", value: 3, used: 4 },
      stopFromChild: 1,
      buildAttempts: 1,
      maxChildren: 3,
    }),
  );
  assert.equal(
    withPurse.prompts.length,
    2,
    `(m) a run with rounds left spends them on work and stops at the cap (got ${String(withPurse.prompts.length)})`,
  );

  // A dispatch that REJECTS is a harness fault, not an answer: the rows already paid for ride on
  // the fall-through, and nothing throws out of the step. The first child is a ceiling stop, so the
  // step re-buys and it is THAT second dispatch the seam refuses.
  const rejected = await withEnv(ON, () =>
    runDirectCase({
      turns: [{ writes: SOURCE_WRITE }],
      directFirst: true,
      childStop: { limit: "turns", value: 3, used: 4 },
      stopFromChild: 1,
      buildAttempts: 1,
      dispatchRejectsAfter: 1,
    }),
  );
  const rejectedRow = rejected.result.run.steps.find((s) => s.state === "direct")?.outcome;
  assert.equal(
    rejectedRow?.kind,
    "fell-through",
    `(m) a rejected dispatch falls through rather than throwing (got ${String(rejectedRow?.kind)})`,
  );
  assert.equal(
    rejected.result.run.steps.some((s) => s.state === "specify" && s.outcome?.kind === "ok"),
    true,
    "(m) the seam fault takes the spec route rather than ending the run",
  );
  assert.equal(
    rejectedRow?.dispatches?.length,
    1,
    `(m) the child the step already paid for is on the record (got ${String(rejectedRow?.dispatches?.length)})`,
  );
  assert.match(
    String(rejectedRow?.reason ?? ""),
    /dispatch/,
    `(m) the reason names the dispatch failure (got ${JSON.stringify(rejectedRow?.reason)})`,
  );
  console.log(
    "  ✓ (m) the step spends only the rounds the table billed, and a rejected dispatch keeps its rows",
  );
}

// ---------------------------------------------------------------------------
// (n) THE CONFIG READ. `verify.testDir` / `testDirs` / `testGlob` are what tell the fold which
// bytes are a test, so an unreadable `.pi/work.json` is not "no test location configured".
{
  const noConfig = await withEnv(ON, () =>
    runDirectCase({
      turns: [{ writes: SOURCE_WRITE }],
      directFirst: true,
      configureRejects: true,
    }),
  );
  assert.equal(noConfig.prompts.length, 0, "(n) an unreadable config buys no child");
  const noConfigRow = noConfig.result.run.steps.find((s) => s.state === "direct")?.outcome;
  assert.equal(
    noConfigRow?.kind,
    "fell-through",
    `(n) an unreadable config falls through (got ${String(noConfigRow?.kind)})`,
  );
  assert.match(
    String(noConfigRow?.reason ?? ""),
    /config/,
    `(n) and the reason names the config read (got ${JSON.stringify(noConfigRow?.reason)})`,
  );
  console.log("  ✓ (n) an unreadable base config falls through without buying a child");
}

// ---------------------------------------------------------------------------
// (p) THE PRE-VERIFY SHARE.
{
  const START = 1_700_000_000_000;
  const SEC = 1000;
  const CELL_S = 4200;
  const DEADLINE = START + CELL_S * SEC;
  /** A decided row of the run's own log, spent `seconds` of the cell. */
  const row = (state: string, startedAt: number, seconds: number): Step =>
    ({
      key: `${String(ON_ISSUE)}:${state}:0`,
      state,
      startedAt,
      endedAt: startedAt + seconds * SEC,
      outcome: { kind: state === "direct" ? "fell-through" : "ok", reason: "x" },
    }) as Step;
  // The direct visit sat out its ceiling for 1800 s; `specify` spent 400 s. With the direct row the
  // group is over its 40% share (2200 of 1680 s) and the round is skipped; without it the group is
  // the 400 s `specify` spent, well inside, and the round runs. The entry instant is one minute of
  // the cell before its end in both readings, so the deadline's own reserve floor is not what
  // decides either one — only the share is.
  const ENTRY = DEADLINE - 60 * SEC;
  const spec = row("specify", START, 400);
  const direct = row("direct", START + 400 * SEC, 1800);
  // The share's own seam, which is the bound this change moves. `challengeSkip`'s second arm — the
  // time the deadline still leaves against the review reserve plus one verify — decides rows whose
  // cell is nearly spent, and it is `test-lean-pre-verify-share.ts`'s own subject; the share is
  // what the direct row belongs to.
  const withDirect = preVerifyShare([spec, direct], DEADLINE, START, ENTRY);
  const without = preVerifyShare([spec], DEADLINE, START, ENTRY);
  assert.equal(withDirect.stop, true, "(p) a direct round the cell cannot afford stops the round");
  assert.equal(
    without.stop,
    undefined,
    "(p) the same reading without the direct row buys on — the share really reads `direct`",
  );
  assert.equal(
    withDirect.usedSeconds,
    2200,
    `(p) the direct visit's wall time is on the share's own figure (got ${String(withDirect.usedSeconds)})`,
  );
  assert.equal(
    without.usedSeconds,
    400,
    `(p) and it is the only thing that moved it (got ${String(without.usedSeconds)})`,
  );
  // At the switch's `0` the bound is inert on both readings, so the direct row is exempt exactly as
  // the build round already is exempt — and the two readings agree, which is what "exempt" means.
  await withEnv({ PI_ENSEMBLE_LEAN_PRE_VERIFY_SHARE: "0" }, async () => {
    const a = preVerifyShare([spec, direct], DEADLINE, START, ENTRY);
    const b = preVerifyShare([spec], DEADLINE, START, ENTRY);
    assert.equal(a.stop, undefined, "(p) at share 0 the direct round stops nothing");
    assert(
      a.inert === true && b.inert === true && a.usedSeconds === b.usedSeconds + 1800,
      `(p) at share 0 the bound is inert and the direct spend is only reported, never bounded (got ${JSON.stringify(a)} / ${JSON.stringify(b)})`,
    );
  });
  console.log("  ✓ (p) the pre-verify share counts the direct visit, and exempts it at share 0");
}

console.log("All lean direct-first bound checks passed.");
