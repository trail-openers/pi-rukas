#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-direct-fix-child-ended — `childEnded` after a child the step buys AFTER the
 * finisher (#3126).
 *
 * The finisher's own end is the answer `childEnded` starts from, and a later child can only make it
 * worse. A fix round whose child throws after it wrote has died without an answer: what it left on the
 * tree is still folded and shipped, so the record may not go on saying every child ended by itself.
 *
 * Each row drives the real step, the real fold and real git through `lib/lean-direct-gate-harness.ts`,
 * with a red the run's own change made, so the gate buys its one fix round.
 */
import { FAILING_ID, gate } from "./lib/lean-direct-gate-harness.ts";
import { spawnGit } from "./lib/lean-direct-git.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

/** The head's roster answer for an own-change red: the test failed at head, and the base run PASSED it. */
const OWN = {
  "roster@head": { code: 1, failing: [FAILING_ID] },
  "roster@base": { code: 0, failing: [] },
  "full@head": { code: 1, failing: null },
} as never;
/** The round's hand: a file the attempt never wrote. */
const ROUND_FILE = "src/backoff.ts";
const REWRITTEN = { [ROUND_FILE]: "export const backoff = (n: number) => n;\n" };

const shipped = (wt: string, head: string): string[] =>
  spawnGit(wt, "ls-tree", "-r", "--name-only", head).split("\n");

// ── (1) A fix round whose child answers: every child ended by itself.
{
  const r = await gate(OWN, { fixTurn: { writes: REWRITTEN } });
  assert(
    r.outcome.kind === "delivered" && shipped(r.wt, r.head).includes(ROUND_FILE),
    `(1) the round's file ships (${String(r.outcome.kind)})`,
  );
  assert(
    r.outcome.childEnded === true,
    `(1) and the record says the children ended (${String(r.outcome.childEnded)})`,
  );
  console.log("  ✓ a fix round that answers leaves childEnded true");
}

// ── (2) A fix round whose child throws after it wrote: its half work ships, and nobody ended it.
{
  const r = await gate(OWN, { fixTurn: { writes: REWRITTEN, throws: true } });
  assert(
    r.outcome.kind === "delivered" && shipped(r.wt, r.head).includes(ROUND_FILE),
    `(2) what the dead round wrote is folded and ships (${String(r.outcome.kind)})`,
  );
  assert(
    r.outcome.childEnded === false,
    `(2) and the record says a child did not end (${String(r.outcome.childEnded)})`,
  );
  console.log("  ✓ a fix round that dies after writing leaves childEnded false");
}

cleanupRoots();
process.exit(failures() === 0 ? 0 : 1);
