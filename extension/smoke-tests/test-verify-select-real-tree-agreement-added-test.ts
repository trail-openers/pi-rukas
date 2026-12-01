#!/usr/bin/env bun
/**
 * #2766 (the added-test row) — the prepared context answers like the directory form for a
 * test file a change adds.
 *
 * Companion to `test-verify-select-real-tree-agreement.ts` and its `-b` and `-unclassified`
 * siblings, which compare the rows the table places and the two rows whose answer comes from
 * before it engages. This is the seventh row: an offline test the tree holds that no other
 * row reaches, judged through `graph.nodes` and the importer closure rather than through a
 * literal namer, a helper reference, or the classification table. It is the shape that cost a
 * field cycle its develop round — a plan whose read tree did not hold the added file refused
 * the name and ran the whole suite into the 60-minute bound.
 *
 * It is its OWN file for the reason the other three exist: each directory-form selection
 * re-reads and re-lexes the whole tree, and the three sibling suites were split one to two
 * rows precisely to stay under the per-file timing ceiling (#2449). Appending this row to any
 * of them would have bought a fourth directory read into a file that already pays for two;
 * here it is the only one.
 *
 * The tree must actually hold the file. A selection is only ever judged against the tree it
 * read, so this gate plants the test for the length of its own selections and removes it
 * again — the state the change under review is in, and the state that makes the row mean
 * something. With the file absent the row answers `outside-graph:<name>`, which is the
 * deleted-test answer this table's other rows already keep honest elsewhere.
 */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  prepareVerifySelection,
  selectVerifyTestsFromContext,
} from "../src/work-driver-verify-select.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import {
  AGREEMENT_ROWS,
  directoryShapes,
  extensionDir,
  shape,
} from "./lib/verify-select-agreement.ts";

/** The row this file judges: the added test, the last of the table. The table is positional,
 * so it is named by index over `AGREEMENT_ROWS`, the single literal. */
const ADDED_ROW = AGREEMENT_ROWS[6];
assert(
  ADDED_ROW !== undefined && ADDED_ROW.length === 1,
  `the agreement table carries the added-test row (${JSON.stringify(ADDED_ROW)})`,
);
const ADDED = ADDED_ROW?.[0] ?? "";
// The name is assembled by the table itself, so this file never spells it as a literal and
// cannot become an exact namer of the name the selector is being asked about.
const ADDED_FILE = path.join(extensionDir, ADDED);

// No enclosing block: the `try`/`finally` below is the only scoping this needs, and a
// lone block around it is a block statement that changes nothing.
// An EMPTY body: a test that read repository text would join the always-run set and one
// that imported a module would be reached by that module's other importers. Either would
// make the row's answer a property of whatever else the tree happens to hold rather than
// of the rule, and the two forms would be compared through a moving target.
writeFileSync(ADDED_FILE, "export {};\n", "utf8");
try {
  assert(existsSync(ADDED_FILE), `the added test file is planted for the comparison (${ADDED})`);
  const ctx = prepareVerifySelection(extensionDir);
  const dir = directoryShapes([ADDED_ROW]);
  assert(
    dir[0] === shape(selectVerifyTestsFromContext(ctx, ADDED_ROW)),
    `a selection through the prepared context returns the same answer as the directory form for a test file the change adds (${ADDED})`,
  );
  // The answer worth agreeing on has to be the right one: a selection that holds the
  // added test. Equality between two forms that both refused the name would pass without
  // this, and refusing it is exactly the defect this row exists to keep visible.
  const viaContext = selectVerifyTestsFromContext(ctx, ADDED_ROW);
  assert(
    viaContext.mode === "selected" && viaContext.tests.includes(ADDED),
    `#2766 the added-test row answers with a selection that holds the added test (got ${viaContext.mode}/${viaContext.fallbackReason ?? `${viaContext.tests.length} name(s)`})`,
  );
  assert(
    viaContext.tests.every((t) => existsSync(path.join(extensionDir, t))),
    "#2766 every name the added-test row selects exists in the tree the selection read",
  );
} finally {
  rmSync(ADDED_FILE, { force: true });
}

console.log(exit === 0 ? "\nAll added-test agreement checks passed." : "\nFAILED");
process.exit(exit);
