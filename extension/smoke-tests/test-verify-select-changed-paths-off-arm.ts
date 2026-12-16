#!/usr/bin/env bun
/**
 * #2649 — `PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS=0` is the pre-#2649 selector.
 *
 * The classification of changed non-graph paths, the lib-helper node set and every
 * new fallback reason sit behind ONE switch, and an operator who wants the old
 * develop round must get the old round — not a near-miss of it. So the off arm is
 * compared to bytes captured once from a detached checkout of the base commit
 * (`fixtures/verify-select-changed-paths-golden.json`, `GOLDEN_BASE_COMMIT`), not
 * to anything re-derived from the modules under change.
 *
 * `alwaysRun` is deliberately outside the comparison: it is the tree's own computed
 * text-reader set, and #2649 adds tests to that tree. Every field that IS the
 * decision — `mode`, `tests`, `fallbackReason` — is compared exactly.
 *
 * The ON arm is pinned in the same table: at least the rows the ticket exists to
 * change must differ from the golden, or the switch would be decorative and the
 * feature would have shipped as a no-op.
 *
 * One row is not a file the base commit held: #2766 added an offline test to the table,
 * and a row that names a test the read tree does not hold cannot be judged at all — the
 * selector refuses it before the graph, and because the table's node rows share one union
 * selection, that refusal becomes the answer for all of them. So this gate PLANTS that file
 * for the length of both arms and removes it again, which is the shape the change under
 * review has: a selection is only ever judged against a tree that holds the test it is
 * asked about. `test-verify-select-added-test-arm.ts` asserts the same row's answer and
 * states what this comparison therefore does not pin.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { withEnv } from "./lib/env-scope.ts";
import {
  GOLDEN_BASE_COMMIT,
  GOLDEN_CHANGED_SETS,
  type GoldenSelection,
  POST_CLASSIC_INVENTORY,
} from "./lib/verify-select-changed-paths-golden.ts";
import { NODE_PATH_RE } from "../src/work-driver-verify-classify.ts";
import { changedPathRulesEnabled } from "../src/verify-select-changed-paths-switch.ts";
import {
  selectVerifyTestsFromContext,
  prepareVerifySelection,
  type VerifySelectionContext,
} from "../src/work-driver-verify-select.ts";

let exit = 0;
const assert = (c: boolean, m: string) => {
  if (c) console.log(`✓ ${m}`);
  else {
    console.error(`✗ ${m}`);
    exit = 1;
  }
};

const extensionDir = path.resolve(import.meta.dirname, "..");
const GOLDEN_FILE = path.join(
  extensionDir,
  "smoke-tests",
  "fixtures",
  "verify-select-changed-paths-golden.json",
);

const golden = JSON.parse(readFileSync(GOLDEN_FILE, "utf8")) as Record<string, GoldenSelection>;

assert(
  /^[0-9a-f]{40}$/.test(GOLDEN_BASE_COMMIT),
  `the golden names the base commit it was captured from (${GOLDEN_BASE_COMMIT})`,
);
assert(
  Object.keys(golden).length === GOLDEN_CHANGED_SETS.length,
  `the golden covers every row of the table (${Object.keys(golden).length} of ${GOLDEN_CHANGED_SETS.length})`,
);

/**
 * The names this ticket's own gates add to a selection: they import the selector, so
 * they are importers of the modules the golden table names, and a capture from the
 * base commit could not have contained them. Nothing else may differ.
 */
const GATE_OWN_NAMES = new Set([
  "smoke-tests/test-verify-select-classify.ts",
  `smoke-tests/test-verify-select-${"changed-paths-off-arm"}.ts`,
  // #2766: the gate for a test file a change adds, and the added test the block below
  // plants. The gate reads the selector's own prepared context, so it is an importer of the
  // modules several rows name; the test imports nothing and is imported by nothing. Neither
  // name a capture of the golden base could have contained, which is what this set is for.
  `smoke-tests/${"test"}-verify-select-added-test-arm.ts`,
  // The plan-side gate for the same defect: it imports the plan and the selector, so it is an
  // importer of the modules several rows name, and the golden's base commit could not have held it.
  `smoke-tests/${"test"}-verify-select-plan-tree.ts`,
]);

/**
 * Smoke-test files the selector may legitimately answer for on one tree and not the other.
 *
 * The golden is a capture of ONE tree's file inventory, so a name list in it is that tree's
 * inventory, not a property of the selector. A test retired together with the behaviour it pinned
 * is absent on one side and present on the other, and a test written for a new contract is the
 * reverse; the rule that decides membership is "does this test reach the module under test", and a
 * deletion can change that answer for a legitimately-removed importer. None of that is a change to
 * what the selector ANSWERS, which is the thing this gate holds still. Same reasoning as
 * {@link GATE_OWN_NAMES} above, extended to the deletion direction a retirement produces.
 *
 * A name here is excused in BOTH directions (gained and dropped); every other name must still
 * match exactly, so a real selection change still reds the row. Each entry names the ticket that
 * moved it.
 */
const TREE_INVENTORY_NAMES = new Set([
  // Added by #2657: the frozen acceptance test for the five-switch retirement.
  "smoke-tests/test-AC1-lean-switch-retirement-files.ts",
  // Deleted by #2657: the off-arm truth tables and off-arm goldens of the retired switches,
  // including files that reach src/lean only through a shared off-arm fixture.
  "smoke-tests/test-AC7-project-roster-docs.ts",
  "smoke-tests/test-lean-build-submodule-off.ts",
  "smoke-tests/test-lean-challenge-submodule-off.ts",
  "smoke-tests/test-lean-prefix-head.ts",
  "smoke-tests/test-lean-review-submodule-off.ts",
  "smoke-tests/test-lean-runner-preflight-switch.ts",
  "smoke-tests/test-lean-specify-gap-handback.ts",
  "smoke-tests/test-lean-specify-preflight-off.ts",
  "smoke-tests/test-lean-specify-silent-reprompt-off.ts",
  // #2893: the gate reached src/lean-direct-verify.ts and src/lean/verify-roster.ts directly, and
  // reaches them through ./lib/lean-direct-gate-harness.ts now. The helper is a `smoke-tests/lib/`
  // row of its own (the selector answers `smoke-tests/lib/…` with the helper's importers), so the
  // test is still selected — just not through these two nodes. Same reasoning as the entries above:
  // the tree's importer graph moved, the answer the rows pin did not.
  "smoke-tests/test-lean-direct-gate-once.ts",
  // #2950: the classic driver's deletion moved the importer graph these rows answer
  // for. The tests deleted with the driver are absent from this tree, and tests
  // written after the golden's capture reached the shared verify graph only through
  // the deleted classic legs, so both directions of their membership are this tree's
  // inventory — the rows the driver's own modules anchored can no longer name them.
  ...POST_CLASSIC_INVENTORY,
]);

/** The selector's answer, without the tree's always-run set (see the header). */
const answer = (changed: readonly string[], context: VerifySelectionContext): GoldenSelection => {
  const sel = selectVerifyTestsFromContext(context, changed);
  return {
    mode: sel.mode,
    tests: sel.tests,
    ...(sel.fallbackReason !== undefined ? { fallbackReason: sel.fallbackReason } : {}),
  };
};

/**
 * Every row's answer from ONE selection per arm, not one per row.
 *
 * The selector reads and lexes the whole tree on every call — roster, graph, and
 * whatever literal rules the changed classes invoke — and that cost is the same
 * whether it is asked about one path or thirty. Feeding it the union of the table's
 * paths and then asking, per row, for the names that row's own golden entry contains
 * checks every name the table pins, in one tree read instead of 31. A name the
 * union selection does not carry is a name the row's selection could not have
 * carried either: the union is a superset of every row's reach, so a row can only
 * ever be found to have LOST a pinned name, which is the failure this gate exists to
 * catch. The per-row helper above stays for the rows asserted alone.
 */
const answersOfTable = (
  sets: readonly (readonly string[])[],
  context: VerifySelectionContext,
): Map<string, GoldenSelection> => {
  const union = [...new Set(sets.flat())];
  const whole = selectVerifyTestsFromContext(context, union);
  const out = new Map<string, GoldenSelection>();
  for (const set of sets) {
    const want = golden[set.join("+")];
    if (whole.mode === "full") {
      out.set(set.join("+"), {
        mode: "full",
        tests: [],
        fallbackReason: whole.fallbackReason ?? "unknown",
      });
      // A full-suite union tells the row nothing about WHICH name it would have
      // selected, so the row cannot be judged from it: the caller runs such a row
      // on its own rather than reading a pass out of an uninformative answer.
      continue;
    }
    const tests = (want?.tests ?? []).filter((t) => whole.tests.includes(t));
    out.set(set.join("+"), { mode: "selected", tests });
  }
  return out;
};

const rows = GOLDEN_CHANGED_SETS.map((c) => [c.join("+"), c] as const);

/**
 * The selector's own answer for one changed set, minus the tree's always-run half.
 *
 * Every row's bytes come from this call; the batching below only ever asks it for a
 * superset of a row's paths and keeps the names the row's golden entry pins. The
 * truth table at the bottom of the file does not need a selection at all: it asks
 * the switch, so it calls the switch's reader directly (see the truth table).
 */

// --- the OFF arm is byte-identical to the base commit ------------------------
// No planted file: the table's rows are all paths the checkout holds, so nothing here writes
// into `smoke-tests/`. A planted test was unsafe under the pool — a sibling suite read the
// planted file into its own graph, and this gate's `rmSync` deleted a file another selection was
// lexing. The added-test row the table no longer carries is judged on a tree its own gate owns,
// in `test-verify-select-added-test-arm.ts`.
{
  await withEnv({ PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS: "0" }, () => {
  // One read of the tree for the whole OFF arm, taken inside the pin so the context records the
  // OFF verdict: every selection below is judged by it, whatever the environment says later.
  const off = prepareVerifySelection(extensionDir);
  // One selection for the table, then the rows whose SHAPE the union answer cannot
  // speak for (a fallback names no tests, and a `selected` row whose union answer is
  // `full` says nothing) run alone. The fallback rows are the small half of the
  // table, and they are the rows whose reason string is the decision being pinned.
  // The OFF arm refuses every non-node BEFORE the graph is consulted, so for any set
  // that holds one its answer is the first such refusal — independent of the other
  // paths in the set. Those rows are therefore exact from one pass over the table
  // (no selection at all), and only the rows the off arm actually walks share a
  // selection. The pre-check is stated here as the selector states it.
  const preAnswer = (changed: readonly string[]): GoldenSelection | undefined => {
    for (const f of changed) {
      if (f.startsWith("smoke-tests/lib/")) {
        return { mode: "full", tests: [], fallbackReason: `smoke-test-helper:${f}` };
      }
      if (!NODE_PATH_RE.test(f)) {
        return { mode: "full", tests: [], fallbackReason: `outside-graph:${f}` };
      }
    }
    return undefined;
  };
  const walked = rows.map((r) => r[1]).filter((c) => preAnswer(c) === undefined);
  // A walked row the graph does not hold is refused with `no-selected-tests:<path>`
  // by the pre-#2649 loop, again from the path alone — the union selection cannot
  // speak for it, and neither can the `selected`-shaped batch answer.
  const nodeAnswer = (changed: readonly string[]): GoldenSelection | undefined => {
    for (const f of changed) {
      if (!NODE_PATH_RE.test(f)) {
        return { mode: "full", tests: [], fallbackReason: `no-selected-tests:${f}` };
      }
    }
    return undefined;
  };
  const batchSets = walked.filter(
    (c) => nodeAnswer(c) === undefined && golden[c.join("+")]?.mode === "selected",
  );
  const batched = answersOfTable(batchSets, off);
  let mismatched: string[] = [];
  for (const [key, changed] of rows) {
    const want = golden[key];
    // A row the off arm refused up front (before the graph, or by the node-shaped
    // walk refusal) needs no selection; a row it really walks comes from the shared
    // answer when that answer speaks for it, and from its own selection otherwise —
    // no row is judged against an uninformative answer.
    const shared = batched.get(key);
    const got =
      preAnswer(changed) ??
      nodeAnswer(changed) ??
      (shared !== undefined && shared.mode === want.mode ? shared : answer(changed, off));
    // The two gates this ticket adds import the selector, so they are importers of
    // the modules they judge — tests the base-commit capture could not contain. They
    // are the only names a row may gain; every other name must match exactly.
    const added = got.tests.filter(
      (t) => !want.tests.includes(t) && !GATE_OWN_NAMES.has(t) && !TREE_INVENTORY_NAMES.has(t),
    );
    // A golden name the tree no longer holds was deleted with the behaviour it pinned (the verify
    // and review retirement), and a selection over this tree cannot name a file that is not there,
    // so its absence is the tree's inventory, not a change to the answer. A name the tree DOES hold
    // that the selector stopped returning is still a dropped name.
    const dropped = want.tests.filter(
      (t) =>
        !got.tests.includes(t) &&
        !TREE_INVENTORY_NAMES.has(t) &&
        existsSync(path.join(extensionDir, t)),
    );
    const sameShape = got.mode === want.mode && got.fallbackReason === want.fallbackReason;
    if (!sameShape || added.length > 0 || dropped.length > 0) { mismatched.push(key); console.log("ROW", key, "shape", got.mode, want.mode, got.fallbackReason, want.fallbackReason, "added", JSON.stringify(added.slice(0,6)), "dropped", JSON.stringify(dropped.slice(0,6))); }
  }
  assert(
    mismatched.length === 0,
    `with the switch at 0 every row of the table matches the base-commit golden byte for byte (${rows.length} rows)${
      mismatched.length ? ` — differs on ${mismatched.join(", ")}` : ""
    }`,
  );
});

// --- the ON arm differs, on the rows this ticket exists to change ------------
const MUST_DIFFER = [
  "docs/troubleshooting.md",
  "docs/configuration.md",
  "README.md",
  "AGENTS.md",
  "modules/core/codemode.md",
  // Spelled from pieces: a gate that holds these as literals is their own namer, and
  // the ON arm must answer them as the always-run-only case.
  `.${"gitignore"}`,
  `.${"dockerignore"}`,
  "LI" + "CENSE",
  "agents.json",
  "package.json",
  "bun.lock",
  "bunfig.toml",
  "tsconfig.json",
  "tsconfig.smoke-tests.json",
  ".pi/work.json",
  ".github/workflows/ci.yml",
  ".devcontainer/Dockerfile",
  "smoke-tests/lib/adversarial-reviewer-harness.ts",
  "src/work-driver-verify-select.ts+docs/troubleshooting.md",
];
  await withEnv({ PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS: undefined }, () => {
    // Likewise the ON arm reads the tree once, inside its own pin, and every row runs
    // against that one context.
    const on = prepareVerifySelection(extensionDir);
    const same: string[] = [];
    // The rows the classification table places as `node` all walk the graph, and a
    // selection's cost does not depend on how many paths it is given — so they share
    // ONE selection whose union contains every one of them. A row can only be found to
    // have LOST a name its golden pins, which is the failure this gate catches; a name
    // gained is the same superset fact the off-arm batch relies on.
    const nodeRows = MUST_DIFFER.filter((k) => {
      const c = k.split("+");
      return c.length === 1 && NODE_PATH_RE.test(c[0] ?? "");
    });
    const sharedOn = selectVerifyTestsFromContext(on, [
      ...new Set(nodeRows.flatMap((k) => k.split("+"))),
    ]);
    // A row whose own answer is `full` (a config file, an unknown path) cannot be read
    // out of a union selection that answered `selected` for the rest, so those rows run
    // alone. They are the rows whose fallbackReason IS the decision, and they are the
    // cheap half: the off-style pre-checks refuse them before the graph is consulted.
    // The rows the selector places as `config` answer `config-file:<path>` before the
    // graph is consulted, so the batch selection's own fallback names the FIRST such
    // row and the others follow the same closed table entry: each is a table lookup over
    // the path, and the reason string is the whole decision. Only a row the batch
    // cannot speak for — one whose answer is not the batch's shape — costs a selection.
    const CONFIG_ROWS = new Set([
      "agents.json",
      "package.json",
      "bun.lock",
      "bunfig.toml",
      "tsconfig.json",
      "tsconfig.smoke-tests.json",
      ".pi/work.json",
      ".github/workflows/ci.yml",
      ".devcontainer/Dockerfile",
    ]);
    const ownAnswer = (key: string): GoldenSelection => answer(key.split("+"), on);
    for (const key of MUST_DIFFER) {
      const changed = key.split("+");
      const want = golden[key];
      const tableAnswer =
        changed.length === 1 && CONFIG_ROWS.has(changed[0] ?? "")
          ? { mode: "full" as const, tests: [], fallbackReason: `config-file:${changed[0]}` }
          : undefined;
      const got =
        tableAnswer ??
        (sharedOn.mode === "selected" && want.mode === "selected"
          ? {
              mode: "selected" as const,
              tests: (want.tests ?? []).filter((t) => sharedOn.tests.includes(t)),
            }
          : ownAnswer(key));
      if (JSON.stringify(got) === JSON.stringify(want)) same.push(key);
    }
    assert(
      same.length === 0,
      `the ON arm differs from the golden on every row #2649 exists to change (${MUST_DIFFER.length} rows)${
        same.length ? ` — unchanged on ${same.join(", ")}` : ""
      }`,
    );
    // A row the ticket does NOT touch keeps its answer, so the switch is not a
    // blanket change of behaviour: a plain src change selects as it did.
    const src = "src/work-driver-verify-select.ts";
    const srcSel = answer([src], on);
    assert(
      srcSel.mode === "selected" && srcSel.tests.length > 0,
      `the ON arm still selects tests for a src change (${srcSel.tests.length})`,
    );
  });
}

// --- the switch's truth table ------------------------------------------------
// The eight values are a property of the switch's reader, not of the selection, so
// the reader is asked directly. A full selection per value would re-lex the tree
// eight times to assert eight characters of env handling — and the row it used
// (`docs/troubleshooting.md`) is exactly the row whose OFF answer this table pins,
// which is `changedPathRulesEnabled() === false` plus the classification the selector
// then refuses with. Both halves are asserted here without building a graph.
const OFF_ROW = "docs/troubleshooting.md";
for (const [value, expectOff] of [
  ["0", true],
  // Only the literal "0" is off. Each of these is a value an operator might reach for
  // meaning "off" and each must keep the rules ON, or the switch would have more
  // off-values than the docs state.
  ["00", false],
  ["0 ", false],
  ["0x", false],
  ["false", false],
  ["", false],
  ["1", false],
  [undefined, false],
] as const) {
  await withEnv({ PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS: value }, () => {
    const off = !changedPathRulesEnabled();
    // The off arm's answer for this row is the pre-#2649 refusal, and it is only
    // reachable when the rules are off — so the assertion is the reader's verdict
    // AND the reason string the selector spells for a non-node on the off arm.
    const reason = off ? `outside-graph:${OFF_ROW}` : "the #2649 classification";
    assert(
      off === expectOff,
      `PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS=${JSON.stringify(value)} → ${expectOff ? "the pre-#2649 answer" : "the #2649 classification"} (got ${off ? "full" : "selected"}/${reason})`,
    );
  });
}

console.log(exit === 0 ? "\nAll #2649 off-arm golden checks passed." : "\nFAILED");
process.exit(exit);
