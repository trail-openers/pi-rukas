/**
 * smoke-tests/test-lean-direct-own-gate-fix-record — the capped ids the fix round's record carries,
 * and what a roster that cannot make the comparison buys (#2989 AC1, AC4).
 *
 * `test-lean-direct-own-gate-fix-round.ts` drives the round through `lib/lean-direct-gate-harness.ts`,
 * whose leg stub reports exactly the tests a row names. Two shapes live outside that stub, and both
 * are about the ROSTER'S OWN name caps — the ones that decide whether the record may claim the list
 * is complete:
 *
 *   - the record's cap and its truncation marker, which need a roster whose HEAD list sits above
 *     `ROSTER_NAMES_CAP` — the one roster whose name list the cap actually cut;
 *   - the capped-base refusal, the one roster that cannot tell a new failure from an old one, and the
 *     no-pass roster, where no test judged the head at all.
 *
 * So these rows drive the direct step with `buildProjectRoster` scripted (`lib/lean-direct-rows-scripted.ts`)
 * — the same rig `test-lean-direct-gate-no-pass.ts` uses — and everything beside the roster is the
 * real step, the real fold and real git: a row here asserts on the record the STATE FILE holds, not on
 * what a stub was handed.
 */
import { NEWLY_FAILING_MAX } from "../src/lean-direct-fields.ts";
import { ROSTER_NAMES_CAP } from "../src/lean/state-outcome-maps.ts";
import { REPAIRED, type ScriptedRoster, scriptedGate } from "./lib/lean-direct-rows-scripted.ts";
import { DIRECT_CANDIDATES } from "../src/lean-direct-candidates.ts";
import { DIRECT_GATE_FIX_ROUNDS } from "../src/lean-direct-step.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

/** The children an attempt buys: the candidates, then the final decision. */
const ATTEMPT_CHILDREN = DIRECT_CANDIDATES + 1;
/** The children an attempt buys when a red buys its fix round: the attempt's, then the round's seat. */
const WITH_ROUND = ATTEMPT_CHILDREN + DIRECT_GATE_FIX_ROUNDS;

const { assert, failures } = makeAssert();

const name = (i: number): string => `tests/t${String(i)}.py::case`;
const names = (n: number, from = 0): string[] =>
  Array.from({ length: n }, (_, i) => name(i + from));

/** The roster record the gate hands over, with the counts a suite that ran would carry. */
const rec = (failed: string[], baseFailed: string[]): Record<string, unknown> => ({
  baseSha: "b".repeat(40),
  files: ["tests/t.py"],
  passed: ["tests/t.py::green"],
  failed,
  baseFailed,
  total: failed.length + 1,
  baseTotal: baseFailed.length + 1,
});

/** A roster whose head run failed `failed` and whose base run failed `baseFailed`. */
const red = (failed: string[], baseFailed: string[]): ScriptedRoster =>
  ({
    status: "red",
    reason: `project tests that passed at the base commit now fail: ${failed.slice(0, 3).join(", ")}`,
    record: rec(failed, baseFailed),
  }) as ScriptedRoster;

// ── (5) The record's capped list, its truncation marker, and the brief that says so (AC1).
{
  // The head list sits above the roster's own cap, so the cap actually cut the names the record could
  // carry: the record names at most NEWLY_FAILING_MAX ids and says a cut happened.
  const r = await scriptedGate({
    roster: red(names(ROSTER_NAMES_CAP + 5), []),
    fixTurn: { writes: REPAIRED },
  });
  assert(
    r.verdict === "red",
    `(5) the roster red stands as the gate's verdict (${String(r.verdict)})`,
  );
  assert(
    r.newlyFailing?.length === NEWLY_FAILING_MAX,
    `(5) the record names at most ${String(NEWLY_FAILING_MAX)} ids (${String(r.newlyFailing?.length)})`,
  );
  assert(
    r.newlyFailingTruncated === true,
    `(5) and says the cap cut them (${String(r.newlyFailingTruncated)})`,
  );
  assert(
    r.reloaded.newlyFailingTruncated === true,
    "(5) the marker survives saving and loading the run",
  );
  assert(
    JSON.stringify(r.reloaded.newlyFailing) === JSON.stringify(r.newlyFailing),
    "(5) and the ids round-trip byte for byte",
  );
  assert(
    (r.newlyFailing ?? []).every((n) => n !== "" && !/\p{Cc}/u.test(n)),
    "(5) every name is a name, no control character",
  );
  const brief = r.prompts[ATTEMPT_CHILDREN] ?? "";
  assert(
    (r.newlyFailing ?? []).every((id) => brief.includes(id)),
    "(5) the brief lists every id the record kept",
  );
  assert(!brief.includes(name(NEWLY_FAILING_MAX)), "(5) and none the cap cut away");
  assert(
    /may be a part of the whole/.test(brief) && brief.includes(String(NEWLY_FAILING_MAX)),
    `(5) the brief says the list is a part of the whole (${String(NEWLY_FAILING_MAX)})`,
  );
  assert(
    r.dispatches === WITH_ROUND,
    `(5) a capped list still names the round's work (${String(r.dispatches)} dispatches)`,
  );
  console.log(
    "  ✓ the record caps the ids, marks the cut, and the brief says the list may be partial",
  );
}

// ── (6) A base list at the cap cannot make the comparison, so no round is bought (AC4).
{
  const r = await scriptedGate({
    roster: red([name(0), name(1)], names(ROSTER_NAMES_CAP)),
    fixTurn: { writes: REPAIRED },
  });
  assert(r.verdict === "red", `(6) the roster's red is disclosed (${String(r.verdict)})`);
  assert(
    r.newlyFailing === undefined,
    `(6) a capped base list names no own-change test (${JSON.stringify(r.newlyFailing)})`,
  );
  assert(
    r.dispatches === ATTEMPT_CHILDREN,
    `(6) and buys no round (${String(r.dispatches)} dispatches)`,
  );
  assert(r.prompts.length === ATTEMPT_CHILDREN, "(6) no second brief was sent");
  assert(r.kind === "delivered", `(6) the head still ships as it always did (${String(r.kind)})`);
  console.log("  ✓ a base list at the roster's cap buys nobody and the head ships unchanged");
}

// ── (7) A roster that handed back judged nothing, so no round is bought (AC4).
{
  // The roster's own `none` — a suite that could not be run, a base it could not list. The gate
  // refuses rather than grading a tree nobody tested, and a refusal buys nobody: the round is bought
  // on names, and a handed-back roster has none.
  const r = await scriptedGate({
    roster: {
      status: "none",
      reason:
        "not one test of the project roster passed at head, so it proves nothing about the head",
    } as ScriptedRoster,
    fixTurn: { writes: REPAIRED },
  });
  assert(
    r.verdict === "unknown",
    `(7) a roster that handed back is a refusal, not a verdict (${String(r.verdict)})`,
  );
  assert(
    r.newlyFailing === undefined,
    `(7) and names no test the base passed (${JSON.stringify(r.newlyFailing)})`,
  );
  assert(
    r.dispatches === ATTEMPT_CHILDREN,
    `(7) a roster that judged nothing buys no round (${String(r.dispatches)} dispatches)`,
  );
  assert(r.prompts.length === ATTEMPT_CHILDREN, "(7) no second brief was sent");
  console.log("  ✓ a roster in which nothing passed buys nobody");
}

// ── (8) An uncut list is not marked truncated, and the round still fires once (AC1, AC2).
{
  const r = await scriptedGate({
    roster: red([name(0), name(1)], []),
    fixTurn: { writes: REPAIRED },
  });
  assert(
    JSON.stringify(r.newlyFailing) === JSON.stringify([name(0), name(1)]),
    `(8) the record carries the roster's own set (${JSON.stringify(r.newlyFailing)})`,
  );
  assert(
    r.newlyFailingTruncated === undefined,
    `(8) an uncut list says nothing about a cut (${String(r.newlyFailingTruncated)})`,
  );
  assert(
    r.dispatches === WITH_ROUND,
    `(8) one round went out (${String(r.dispatches)} dispatches)`,
  );
  assert(
    (r.prompts[ATTEMPT_CHILDREN] ?? "").includes(name(0)) &&
      (r.prompts[ATTEMPT_CHILDREN] ?? "").includes(name(1)),
    "(8) the brief names both of them",
  );
  // The scripted rig answers every roster ask with the row's own record, so the round's re-gate reads
  // the same head failures and the head stays red. What the row asserts is that the step ASKED again:
  // one build attempt plus one round, on the roster the row scripted.
  assert(
    r.verdict === "red",
    `(8) the scripted head is judged red on its own roster (${String(r.verdict)})`,
  );
  console.log("  ✓ an uncut list round-trips unmarked, and the round fires once");
}

// ── (9) A list cut at the RECORD's cap says so at every size that cap can cut (AC1).
{
  // (5) stages a head list at the ROSTER's own name cap; the row below sits just past the record's own,
  // where a marker computed from the roster's cap is silently absent — the 26..199 range the roster never
  // notices and the record still cuts. The rig scripts the roster's record, so the list's size is the row's.
  const cut = await scriptedGate({
    roster: red(names(NEWLY_FAILING_MAX + 1), []),
    fixTurn: { writes: REPAIRED },
  });
  assert(
    cut.newlyFailing?.length === NEWLY_FAILING_MAX && cut.newlyFailingTruncated === true,
    `(9) a list one past the cap is marked partial (${String(cut.newlyFailing?.length)}, ${String(cut.newlyFailingTruncated)})`,
  );
  assert(
    /may be a part of the whole/.test(cut.prompts[ATTEMPT_CHILDREN] ?? ""),
    "(9) and the brief says the list may be a part of the whole",
  );
  const exact = await scriptedGate({
    roster: red(names(NEWLY_FAILING_MAX), []),
    fixTurn: { writes: REPAIRED },
  });
  assert(
    exact.newlyFailing?.length === NEWLY_FAILING_MAX && exact.newlyFailingTruncated === undefined,
    `(9) a list exactly at the cap names them all and claims no cut (${String(exact.newlyFailing?.length)}, ${String(exact.newlyFailingTruncated)})`,
  );
  console.log("  ✓ the truncation marker fires wherever the record's own cap cut the list");
}

cleanupRoots();
process.exit(failures() === 0 ? 0 : 1);
