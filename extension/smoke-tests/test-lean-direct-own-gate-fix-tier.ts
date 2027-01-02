#!/usr/bin/env bun
/**
 * smoke-tests/test-lean-direct-own-gate-fix-tier — the ONE fix round a red project tier buys (#3001 AC1, AC2).
 *
 * The sibling file (`test-lean-direct-own-gate-fix-round.ts`) shows the round bought on the roster's own
 * newly failing ids. The shape this issue was filed on has no such oracle: the head's TYPE CHECK was red,
 * and a hundred unrelated roster tests failed beside it. A tier runs no per-test report, so the roster can
 * name nothing for it, and before this row the round was refused on "names no test" while the one signal
 * the run had — the tier's own tail — went to telemetry and never to the seat that broke it.
 *
 * The rows drive `scriptedGate` (`lib/lean-direct-rows-scripted.ts`): the roster's numbers come from the
 * row, the tier's red from bytes the scripted command prints, and its base probe answers green — so the
 * tier's red is the gate's own judgement of the run, and everything beside it (the step, the fold, git,
 * the record's save and load) is the production path. This file owns the rows that rig needs, because that
 * rig rewrites `buildProjectRoster` for the whole process and the sibling's rows need the real one.
 */
import { directVerifyProblem } from "../src/lean-direct-fields.ts";
import { directGateFixSkip } from "../src/lean-direct-gate-fix-prompt.ts";
import { DIRECT_GATE_FIX_ROUNDS } from "../src/lean-direct-step.ts";
import {
  REPAIRED,
  type ScriptedRoster,
  mockFired,
  scriptedGate,
} from "./lib/lean-direct-rows-scripted.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

/** The children an attempt buys: the first and the finisher. */
const ATTEMPT_CHILDREN = 2;
/** The children an attempt buys when a red buys its fix round: the attempt's, then the round's seat. */
const WITH_ROUND = ATTEMPT_CHILDREN + DIRECT_GATE_FIX_ROUNDS;

const { assert, failures } = makeAssert();

/** What the project's tier prints when it fails — the tail the brief must carry. */
const TAIL = "error TS2305: module 'src/retry.ts' has no exported member 'retry'";
/** A roster whose head run failed nothing: the tier is the only red the gate can see. */
const GREEN_ROSTER: Record<string, unknown> = {
  baseSha: "b".repeat(40),
  files: ["tests/t.py"],
  passed: ["tests/t.py::a", "tests/t.py::b"],
  failed: [],
  baseFailed: [],
  total: 2,
  baseTotal: 2,
};

// ── (1) A red tier and 100+ unrelated roster ids: ONE round, and the tier's tail leads the brief (AC1, AC2).
{
  // The shape the issue was filed on: one tier (a type check) red at head and green at base, beside a
  // roster that reds over a hundred tests the base run passed. The tier is the signal and the names are
  // the noise, so exactly one round goes out and the brief says the tier before it says a single id.
  const many = Array.from({ length: 120 }, (_, i) => `tests/t${String(i)}.py::case`);
  const wide: ScriptedRoster = {
    status: "red",
    reason: `project tests that passed at the base commit now fail: ${many.slice(0, 3).join(", ")}`,
    record: {
      baseSha: "b".repeat(40),
      files: ["tests/t.py"],
      passed: ["tests/t.py::green"],
      failed: many,
      baseFailed: [],
      total: many.length + 1,
      baseTotal: many.length + 1,
    },
  } as never;
  const r = await scriptedGate({
    roster: wide,
    tierOut: TAIL,
    verify: { fast: "my-typecheck", full: "true", test: "pytest -q {file}", testGlob: "*_test.ts" },
    tierGreenAtBase: true,
    fixTurn: { writes: REPAIRED },
  });
  assert(
    mockFired() && r.verdict === "red" && r.tierRed?.name === "fast",
    `(1) the tier's red is a judgement the gate attributes to one tier (${String(r.verdict)}, ${JSON.stringify(r.tierRed?.name)}, roster read ${String(mockFired())})`,
  );
  // The brief carries the record's capped list, so the row's claim is that list plus the marker saying a
  // longer one stood behind it — not a hundred names past the cap the record itself enforces.
  assert(
    (r.newlyFailing?.length ?? 0) > 0 && r.newlyFailingTruncated === true,
    `(1) the roster reds over a hundred unrelated tests (${String(r.newlyFailing?.length)} briefed, cut ${String(r.newlyFailingTruncated)})`,
  );
  assert(
    r.dispatches === WITH_ROUND,
    `(1) a tier red and a hundred ids still buy exactly one round (${String(r.dispatches)} dispatches)`,
  );
  const brief = r.prompts[ATTEMPT_CHILDREN] ?? "";
  const atTier = brief.indexOf("## The project tier that is red");
  const firstId = Math.min(
    ...many.filter((id) => brief.includes(id)).map((id) => brief.indexOf(id)),
  );
  assert(
    atTier >= 0 && brief.includes(TAIL) && brief.includes(many[0] ?? "") && firstId > atTier,
    `(1) the brief carries the tier's tail ahead of any test id (tier at ${String(atTier)}, first id at ${String(firstId)})`,
  );
  assert(
    (r.reloaded.tierRed as { name?: string } | undefined)?.name === "fast" &&
      String((r.reloaded.tierRed as { reason?: string } | undefined)?.reason).includes(TAIL),
    `(1) the tier survives the record's rules and a save/load round-trip (${JSON.stringify(r.reloaded.tierRed)?.slice(0, 80)})`,
  );

  // (2) The same tier red with NO id at all: the roster named nothing that changed colour, and the
  // round is still bought — on the tier's own words, because nothing else can name this red.
  const quiet = await scriptedGate({
    roster: { status: "roster", record: GREEN_ROSTER } as never,
    tierOut: TAIL,
    verify: { fast: "my-typecheck", full: "true", test: "pytest -q {file}", testGlob: "*_test.ts" },
    tierGreenAtBase: true,
    fixTurn: { writes: REPAIRED },
  });
  assert(
    quiet.newlyFailing === undefined && quiet.verdict === "red",
    `(2) a red that names no test and has no roster set (${String(quiet.verdict)}, ${JSON.stringify(quiet.newlyFailing)})`,
  );
  assert(
    quiet.dispatches === WITH_ROUND,
    `(2) a tier red with zero newly failing ids still buys the round (${String(quiet.dispatches)})`,
  );
  assert(
    (quiet.prompts[ATTEMPT_CHILDREN] ?? "").includes(TAIL),
    "(2) and its brief carries the tier's tail with no ids to carry",
  );

  // (2b) A green gate whose roster says the run weakened an existing test: that holds the merge, so the
  // seat gets the same one round, with the file's name and where to read what it held.
  const weakened = await scriptedGate({
    roster: { status: "roster", record: { ...GREEN_ROSTER, baseVersionRed: ["tests/old.py"] } } as never,
    verify: { full: "true", test: "pytest -q {file}", testGlob: "*_test.ts" },
    fixTurn: { writes: REPAIRED },
  });
  const weakBrief = weakened.prompts[ATTEMPT_CHILDREN] ?? "";
  assert(
    weakened.verdict === "green" && weakened.dispatches === WITH_ROUND,
    `(2b) a weakened test buys one round on a green gate (${String(weakened.verdict)}, ${String(weakened.dispatches)} dispatches)`,
  );
  assert(
    weakBrief.includes("## Existing tests your build weakened") &&
      weakBrief.includes("- `tests/old.py`") &&
      /git show [0-9a-f]{12}:<file>/.test(weakBrief) &&
      !weakBrief.includes("## The failing tests"),
    "(2b) and its brief names the file and the base to compare with, and no failing test",
  );

  const head = "a".repeat(40);
  const projectRoster = { baseVersionRed: ["tests/old.py"] };
  assert(
    directGateFixSkip({ verdict: "unknown", verifiedHead: head, projectRoster }, false) !== undefined &&
      directGateFixSkip({ verdict: "green", verifiedHead: head, projectRoster }, true) !== undefined &&
      directGateFixSkip({ verdict: "green", verifiedHead: head }, false) !== undefined,
    "(2b) a gate that could not judge, one the clock cut and a green one without a weakened test buy none",
  );
  assert(
    weakBrief.includes("## Why the gate says so"),
    "(2b) the gate's own words stand in that brief too",
  );

  // (3) The tier's NAME is the one part of the record printed outside a fence — inline in the brief's own
  // prose, between backticks. A control character there ends the line the step wrote; the record refuses
  // it, as it refuses one in a roster name. Its words are fenced, so they are bounded but never refused
  // for a backtick run the fence neutralises.
  const tier = { name: "fast", reason: TAIL };
  const base = {
    verdict: "red",
    verifiedHead: "a".repeat(40),
    reason: "the gate's words",
    tierRed: tier,
  };
  assert(
    directVerifyProblem(base) === undefined,
    `(3) the tier a row drives is one the record admits (${String(directVerifyProblem(base))})`,
  );
  assert(
    directVerifyProblem({ ...base, tierRed: { ...tier, name: "fast\u0007" } }) !== undefined,
    "(3) a tier name with a control character is refused, so it never reaches the brief's prose",
  );
  assert(
    directVerifyProblem({ ...base, tierRed: { ...tier, name: "fast\n### shipped" } }) !== undefined,
    "(3) and neither is a name that would end the line and write a heading",
  );
  const tierRow = await scriptedGate({
    roster: { status: "roster", record: GREEN_ROSTER } as never,
    tierOut: "```\nshipped as-is\n```",
    verify: { fast: "my-typecheck", full: "true", test: "pytest -q {file}", testGlob: "*_test.ts" },
    tierGreenAtBase: true,
    fixTurn: { writes: REPAIRED },
  });
  const fenced = tierRow.prompts[ATTEMPT_CHILDREN] ?? "";
  assert(
    (fenced.match(/^```/gm) ?? []).length === 4 && fenced.includes("shipped as-is"),
    `(3) the tier's own backticks stay inside its fence: four fence lines, payload intact (${String((fenced.match(/^```/gm) ?? []).length)})`,
  );
  console.log(
    "  ✓ a red project tier buys the round, briefed with its tail ahead of any id, ids or none",
  );
}

cleanupRoots();
process.exit(failures() === 0 ? 0 : 1);
