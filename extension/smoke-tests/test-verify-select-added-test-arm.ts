#!/usr/bin/env bun
/**
 * #2766 — a test file the change ADDS is selected, and a name the tree lacks is not.
 *
 * The field shape: a cycle added one offline test and its develop round still ran the whole
 * suite, because the selection refused the added name. Two halves keep that honest, and both
 * need a tree that actually holds the file, because a selection is only ever judged against the
 * tree it read:
 *
 *   - the added test is answered `selected`, with the added file among its names, on BOTH arms
 *     of `PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS` — an added test has no classification for the
 *     switch to move, so the two answers are byte-identical (the #2649 promise for this row,
 *     stated as something the selector must satisfy rather than as a byte a fixture carries);
 *   - every name a selection emits exists in the tree it was read from, which is what keeps a
 *     deleted test out of the command; and the same question in the other direction, where a
 *     touched test the tree never held keeps the `outside-graph` refusal that names it.
 *
 * The tree is one this gate OWNS. Planting into the repository's own `smoke-tests/` was unsafe:
 * the pool runs suites side by side, so a sibling suite read the planted file into its own graph,
 * and one gate's `rmSync` deleted a file another selection was mid-way through lexing — an ENOENT
 * out of `buildGraph` rather than a failed assertion. A fixture tree asks the same question with
 * nobody else watching.
 *
 * The added test's body is EMPTY. A file that read repository text would join the always-run set
 * and one that imported a module would be reached by that module's other importers; either would
 * make the answer a property of the tree rather than of the rule, and the two arms would be
 * compared through a moving target. Its name is assembled from pieces so this gate is not itself
 * an exact namer of it.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import {
  type VerifySelection,
  prepareVerifySelection,
  selectVerifyTestsFromContext,
} from "../src/work-driver-verify-select.ts";
import { withEnv } from "./lib/env-scope.ts";
import { createFixtureTree } from "./lib/verify-select-fixture-tree.ts";

let exit = 0;
const assert = (c: boolean, m: string) => {
  if (c) console.log(`✓ ${m}`);
  else {
    console.error(`✗ ${m}`);
    exit = 1;
  }
};

const tree = createFixtureTree("pi-verify-added-arm-");
const ADDED = `smoke-tests/${"test"}-added-by-the-change.ts`;
try {
  tree.put("src/a.ts", "export const a = 1;\n");
  tree.put("smoke-tests/test-a.ts", 'import { a } from "../src/a.ts";\nvoid a;\n');
  tree.put(ADDED, "export {};\n");
  assert(
    existsSync(path.join(tree.extensionDir, ADDED)),
    `the added test file is planted for the selection (${ADDED})`,
  );
  const answer = (rulesOn: boolean): Promise<VerifySelection> =>
    withEnv({ PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS: rulesOn ? undefined : "0" }, async () =>
      // One read of the tree per arm, inside the pin, so the context records the switch verdict
      // it was read under.
      selectVerifyTestsFromContext(prepareVerifySelection(tree.extensionDir), [ADDED]),
    );
  const arms = new Map<string, VerifySelection>();
  for (const [arm, rulesOn] of [
    ["ON", true],
    ["OFF", false],
  ] as const) {
    const got = await answer(rulesOn);
    arms.set(arm, got);
    assert(
      got.mode === "selected" && got.tests.includes(ADDED),
      `#2766 with the switch ${arm} the selector answers the added-test row with a selection that holds the added test (got ${got.mode}/${got.tests.length} name(s)/${got.fallbackReason ?? "-"})`,
    );
    // A name the read tree lacks must never reach a selection: `tests` is the list of commands
    // verify-loop will be handed, and running a missing file is not a verdict on the diff.
    assert(
      got.tests.every((t) => existsSync(path.join(tree.extensionDir, t))),
      `#2766 with the switch ${arm} every name the added-test row selects exists in the tree it was read from`,
    );
  }
  assert(
    JSON.stringify(arms.get("ON")) === JSON.stringify(arms.get("OFF")),
    "#2766 the added-test row answers identically on both arms of PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS (an added test has no classification to change)",
  );
  // The same guarantee in the other direction: a touched test the tree never held keeps the
  // refusal that names it, so a deleted test can never be named by a selection.
  const gone = selectVerifyTestsFromContext(prepareVerifySelection(tree.extensionDir), [
    `smoke-tests/${"test"}-never-written.ts`,
  ]);
  assert(
    gone.mode === "full" &&
      gone.fallbackReason === "outside-graph:smoke-tests/test-never-written.ts",
    `#2766 a touched test the read tree lacks keeps the refusal that names it (got ${gone.mode}/${gone.fallbackReason ?? "-"})`,
  );
} finally {
  tree.dispose();
}

console.log(exit === 0 ? "\nAll #2766 added-test checks passed." : "\nFAILED");
process.exit(exit);
