/**
 * smoke-tests/test-lean-direct-regression-round — a direct head's own red gate DOES buy one fix round,
 * and the reds the roster cannot attribute buy none (#2989, superseding the #2748 retirement).
 *
 * The row this file used to hold said the opposite: a red gate was telemetry only, because bench cells
 * c42–c48 had a round fire in 6 of 50 cells and help in none. What that round was bought on is the
 * difference. It fired on any red at all — a linter's line, a tier the base was already failing — and
 * a round on a red nobody can name has nothing to fix. The step now buys a round ONLY on
 * `DirectVerify.newlyFailing`, the roster's own set of tests that passed at the run's base commit and
 * fail at the head, so the seat is sent the failures it caused and the round cannot fire on a tier that
 * runs no per-test report at all.
 *
 * This row keeps the old lesson and states the new one together: the run with a BROKEN source is red
 * on its own change and gets its one round; the run whose red the roster cannot name gets none; and in
 * neither case does a round push, bill a second round, or cost the head.
 */
import { BROKEN, REPAIRED, driveGate } from "./lib/lean-direct-gate-driver.ts";
import { DIRECT_CANDIDATES } from "../src/lean-direct-candidates.ts";
import { DIRECT_GATE_FIX_ROUNDS } from "../src/lean-direct-step.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

/** The children an attempt buys: the candidates, then the final decision. */
const ATTEMPT_CHILDREN = DIRECT_CANDIDATES + 1;
/** The children an attempt buys when a red buys its fix round: the attempt's, then the round's seat. */
const WITH_ROUND = ATTEMPT_CHILDREN + DIRECT_GATE_FIX_ROUNDS;

const { assert, failures } = makeAssert();

// ── (1) A red the roster calls the run's own buys exactly one round, on the same worktree.
{
  // The round's hand repairs the source, so the RE-GATE reads green — which is exactly what a row
  // about a bought round must see: the head ships, one round went out, and the record the step
  // carried while deciding was the roster's own red (asserted on the brief the seat was handed).
  const r = await driveGate({ turns: [{ writes: REPAIRED }] });
  assert(r.kind === "delivered", "the head ships whatever the round achieves");
  assert(r.dispatches === WITH_ROUND, "the attempt, then the one round the red bought");
  assert(r.prompts.length === WITH_ROUND, "a second brief went out");
  assert(
    r.newlyFailing === undefined,
    `(1) the record that ships is the GREEN re-gate's, which names nothing (${JSON.stringify(r.newlyFailing)})`,
  );
  assert(
    /project roster: project tests that passed at the base commit now fail/.test(
      r.prompts[ATTEMPT_CHILDREN] ?? "",
    ),
    "the seat was told the roster's own newly-failing sentence",
  );
  assert(
    !r.prompts.slice(0, ATTEMPT_CHILDREN).includes(r.prompts[ATTEMPT_CHILDREN] ?? ""),
    "the round's brief is not any of the attempt's briefs repeated",
  );
  assert(
    /fixing the direct build of issue/.test(r.prompts[ATTEMPT_CHILDREN] ?? ""),
    "the round is briefed as a fix, on the same worktree",
  );
  console.log(
    "  ✓ a red on the run's own change buys one fix round and delivers the head it leaves",
  );
}

// ── (2) The bound is one round: a round whose own gate is still red buys no second.
{
  // The seat answers and leaves the marker standing — the round was bought, and it did not help.
  const r = await driveGate({ turns: [{ writes: BROKEN }] });
  assert(r.dispatches === WITH_ROUND, "the bound is one round, however unhelpful it was");
  assert(r.kind === "delivered", "the head still ships, disclosed as red");
  assert(r.prompts.length === WITH_ROUND, "no second brief followed the unhelpful round");
  console.log("  ✓ a round that did not help is not followed by a second");
}

// ── (3) A red the roster cannot charge to the run buys nobody, and the head ships as it always did.
{
  // The build attempt writes the marker; the BASE commit's tree already carried it, so every test the
  // head's run failed is one the base run failed too — the mainline authored it, the roster withholds
  // its comparison, and there is no own-change set to brief a seat on. The head ships with its red on
  // the record — the old behaviour, which these rows must not disturb.
  const r = await driveGate({
    turns: [],
    // The base commit's source already carries the marker the project's test greps for.
    brokenBase: true,
    // The attempt has something to leave besides the marker the base already held: the fold will not
    // deliver a commit that changes no file.
    extra: "// shipped by this run\n",
  });
  assert(r.kind === "delivered", "the head ships with its red on the record");
  assert(
    r.newlyFailing === undefined,
    `a red the roster cannot name names no own-change test (${JSON.stringify(r.newlyFailing)})`,
  );
  assert(r.dispatches === ATTEMPT_CHILDREN, "a red with no own-change set buys no round");
  assert(r.prompts.length === ATTEMPT_CHILDREN, "no second brief was sent");
  console.log("  ✓ a red the roster cannot name buys nobody and the head ships unchanged");
}

cleanupRoots();
process.exit(failures() === 0 ? 0 : 1);
