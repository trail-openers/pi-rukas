/**
 * smoke-tests/test-lean-direct-brief-edges — the direct brief's edge-case experiment switch.
 *
 * In the failing runs of the tasks lean loses, the direct developer's change kept every existing test
 * green and missed the one behaviour the issue asked for. Two sentences of the brief may hold it back:
 * the "no guards ... for states that cannot occur" clause, and the issue lead that puts the criteria
 * first and the issue text "where the criteria are silent". `PI_ENSEMBLE_LEAN_DIRECT_BRIEF_EDGES=1`
 * swaps exactly those two for an edge-case clause and an issue-first lead; anything else is the brief
 * of the release before it, byte for byte, read against a golden captured from that release.
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { leanDirectBriefEdgesEnabled } from "../src/lean-direct-brief-edges-switch.ts";
import {
  DIRECT_EDGES_ISSUE_LEAD,
  DIRECT_EDGES_SCOPE_SENTENCE,
  DIRECT_ISSUE_LEAD,
  DIRECT_NO_GUARDS_SENTENCE,
  directPrompt,
} from "../src/lean-direct-prompt.ts";
import { withEnv } from "./lib/env-scope.ts";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { SOURCE_WRITE } from "./lib/lean-direct-rows.ts";

const SWITCH = "PI_ENSEMBLE_LEAN_DIRECT_BRIEF_EDGES";
const COMPLETE_FIX = "PI_ENSEMBLE_LEAN_DIRECT_COMPLETE_FIX";
const SPEC = {
  problem: "The widget drops the last item.",
  criteria: [{ id: "AC1", text: "All items are kept.", verify: "test" as const }],
  size: "S" as const,
};
const BODY =
  "The widget drops the last item.\n\nKeep the order, and say so when the list is empty.";
const OLD_CLAUSE =
  "Change nothing the issue does not ask for: no guards, validation or handling for callers, inputs or states that cannot occur.";
const OLD_LEAD_TAIL = "Where the criteria are silent it states what to build.";
const SCOPE = "Change nothing the issue does not ask for";
const REVERTS = {
  default: "the driver reverts any test file left behind",
  "0": "any test file you write is reverted",
} as const;

function both(issueBody = BODY): string {
  let out = "";
  for (const runner of [undefined, "pytest {file}"]) {
    out += directPrompt({
      issue: 7,
      spec: SPEC,
      worktree: "/w/lean-7",
      testRunner: runner,
      issueBody,
    });
    out += "\n=====\n";
  }
  return out;
}
const fixture = (name: string) =>
  readFileSync(join(import.meta.dir, "fixtures/lean-direct", name), "utf8");
const GOLDEN = fixture("direct-prompt-brief-edges-off.txt");
const COMPLETE_FIX_OFF_GOLDEN = fixture("direct-prompt-off-arm.txt");

// (0) The reader: on only at the literal "1".
for (const [value, on] of [
  [undefined, false],
  ["", false],
  ["0", false],
  ["true", false],
  ["yes", false],
  [" 1", false],
  ["1", true],
] as const)
  await withEnv({ [SWITCH]: value }, async () => {
    assert.equal(leanDirectBriefEdgesEnabled(), on, `${SWITCH}=${String(value)}`);
  });
console.log("  ✓ the switch is on only at 1");

// (1) Off: today's brief, byte for byte, under both complete-fix arms.
for (const value of [undefined, "", "0", "true"]) {
  await withEnv({ [SWITCH]: value, [COMPLETE_FIX]: undefined }, async () => {
    assert.strictEqual(both(), GOLDEN, `off (${String(value)}) is today's brief`);
  });
  await withEnv({ [SWITCH]: value, [COMPLETE_FIX]: "0" }, async () => {
    assert.strictEqual(
      both(SPEC.problem),
      COMPLETE_FIX_OFF_GOLDEN,
      `off (${String(value)}) keeps the complete-fix off arm's brief`,
    );
  });
}
console.log("  ✓ off is byte-identical to the goldens");

// (2) On: the two sentences are swapped and nothing else moves, under both complete-fix arms.
assert.ok(DIRECT_NO_GUARDS_SENTENCE === OLD_CLAUSE, "the removed clause is named exactly");
for (const fix of ["default", "0"] as const) {
  const off = await withEnv(
    { [SWITCH]: undefined, [COMPLETE_FIX]: fix === "0" ? "0" : undefined },
    async () => both(),
  );
  const on = await withEnv(
    { [SWITCH]: "1", [COMPLETE_FIX]: fix === "0" ? "0" : undefined },
    async () => both(),
  );
  assert.ok(!on.includes("cannot occur"), `(${fix}) the no-guards clause is gone`);
  assert.ok(!on.includes("no guards"), `(${fix}) no "no guards" left`);
  assert.ok(!on.includes(OLD_LEAD_TAIL), `(${fix}) the criteria-first lead is gone`);
  assert.ok(!on.includes(DIRECT_ISSUE_LEAD), `(${fix}) the old lead is gone`);
  assert.ok(
    /error path/.test(on) && /edge cases a reviewer would test/.test(on),
    `(${fix}) edges asked`,
  );
  assert.ok(/primary statement of what is wanted/.test(on), `(${fix}) the issue comes first`);
  assert.ok(/criteria are its summary/.test(on), `(${fix}) the criteria summarise it`);
  assert.ok(/Read the whole issue/.test(on), `(${fix}) the whole issue is read first`);
  assert.ok(on.includes(SCOPE), `(${fix}) the no-scope-creep sentence stays`);
  assert.ok(on.includes(REVERTS[fix]), `(${fix}) the revert rule stays`);
  assert.equal(on.split(DIRECT_EDGES_SCOPE_SENTENCE).length, 3, `(${fix}) one clause per brief`);
  assert.equal(on.split(DIRECT_EDGES_ISSUE_LEAD).length, 3, `(${fix}) one lead per brief`);
  const back = on
    .replaceAll(DIRECT_EDGES_SCOPE_SENTENCE, OLD_CLAUSE)
    .replaceAll(DIRECT_EDGES_ISSUE_LEAD, DIRECT_ISSUE_LEAD);
  assert.strictEqual(back, off, `(${fix}) everything else is byte-identical`);
}
console.log("  ✓ on swaps exactly the two sentences");

// (3) The seat: the developer the step dispatches, and its length re-buy (the same brief plus a note),
// both carry the arm's sentences. The proof fixer and the frozen-test builder have briefs of their own
// and are out of this experiment.
for (const value of [undefined, "1"]) {
  const ran = await withEnv(
    { [SWITCH]: value, PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0" },
    () =>
      runDirectCase({
        turns: [{ stopReason: "length" }, { writes: SOURCE_WRITE }],
        directFirst: true,
        maxChildren: 3,
        issueProse: "\n\n## Context\n\nKeep the order of the rows.\n",
      }),
  );
  assert.equal(ran.prompts.length, 2, "the cut child is re-bought");
  for (const p of ran.prompts) {
    assert.equal(p.includes(DIRECT_EDGES_SCOPE_SENTENCE), value === "1", `seat clause (${value})`);
    assert.equal(p.includes(DIRECT_EDGES_ISSUE_LEAD), value === "1", `seat lead (${value})`);
    assert.equal(p.includes("cannot occur"), value !== "1", `seat old clause (${value})`);
  }
}
console.log("  ✓ the direct seat and its re-buy follow the switch");

// (4) The docs row: an experiment switch, default off, naming its reader and its golden.
const row = readFileSync(join(import.meta.dir, "../../docs/configuration.md"), "utf8")
  .split("\n")
  .find((l) => l.startsWith(`| \`${SWITCH}\` |`));
assert.ok(row !== undefined, "docs/configuration.md has the switch's row");
assert.ok(row.startsWith(`| \`${SWITCH}\` | \`0\` |`), "the documented default is off");
for (const needle of [
  "Experiment switch",
  "lean-direct-brief-edges-switch.ts",
  "direct-prompt-brief-edges-off.txt",
  "Only the literal `1`",
])
  assert.ok(row.includes(needle), `the docs row names ${needle}`);
console.log("  ✓ the docs row");

console.log("✓ test-lean-direct-brief-edges");
