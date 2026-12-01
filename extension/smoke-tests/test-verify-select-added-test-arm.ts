#!/usr/bin/env bun
/**
 * #2766 — the added-test row of the off-arm golden.
 *
 * `GOLDEN_CHANGED_SETS` carries a changed path the golden's base commit does not hold:
 * `smoke-tests/test-zz-2766-added.ts`, a smoke test a change adds. `GATE_OWN_NAMES`
 * excuses that name from the off arm's golden comparison — the same exemption the two
 * #2649 gates carry, because a capture of the base commit could not contain a file that
 * did not exist yet. The exemption is exactly why this file exists: it hides the row from
 * the comparison, so nothing else would notice if the selector stopped selecting a test
 * the change adds. So this gate asserts the half the exemption cannot — that the selector
 * really answers the row — and says plainly which half it therefore does NOT pin.
 *
 * What it asserts, and why each half is what it is:
 *
 *   - the row is answered `selected` with the added file among its names, on BOTH arms.
 *     Not `tests.length === 1`: every offline test in this repository's own graph reaches
 *     one of the eight nodes with a non-literal dynamic import, and the dynamic-import
 *     floor puts all of them into `tests` for any changed path at all. A row pinned to one
 *     name would be a property of this tree's floor, not of the rule, and would red the
 *     moment an unrelated module grew a computed `import()`. So the row pins its shape and
 *     its own name, and `test-work-driver-verify-select.ts` holds the exact-single-name
 *     answer where a fixture tree has no floor to distort it.
 *   - the off arm's answer for the row equals the ON arm's. A test that imports nothing and
 *     is imported by nothing has no classification to classify and no literal rule to
 *     consult, so the switch cannot move its answer — which is the #2649 promise for this
 *     row, stated as something the selector has to satisfy rather than as a byte the
 *     fixture happens to carry.
 *
 * The tree a selection is judged against is the tree that holds the change, so this gate
 * plants the file for the duration of its own selections and removes it afterwards, as the
 * change under review would. A selection may never name a test the read tree does not
 * hold, and a row whose file nobody has written is precisely the state that cost the field
 * cycle its suite bound. A failed run leaves the file behind, which is loud: the golden
 * gate's row then answers differently and `git status` names the file.
 *
 * The name is assembled from pieces everywhere it appears, so that neither this gate nor
 * any other file is an exact namer of it: an exact namer would be selected for the row and
 * make its answer tree-dependent again. It is spelled `-arm.ts` rather than `-off-arm.ts`
 * because `isOfflineTest` refuses any name ending `-live.ts`, and `-off-arm.ts` ends that
 * way — such a file is not a graph node and could not be selected at all.
 */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type VerifySelection,
  prepareVerifySelection,
  selectVerifyTestsFromContext,
} from "../src/work-driver-verify-select.ts";
import { withEnv } from "./lib/env-scope.ts";
import { GOLDEN_CHANGED_SETS } from "./lib/verify-select-changed-paths-golden.ts";

let exit = 0;
const assert = (c: boolean, m: string) => {
  if (c) console.log(`✓ ${m}`);
  else {
    console.error(`✗ ${m}`);
    exit = 1;
  }
};

const extensionDir = path.resolve(import.meta.dirname, "..");
// Two gates plant an added test into the same `smoke-tests/` directory and the pool runs them
// side by side, so each gate owns its OWN planted name: sharing one name meant one gate's
// `rmSync` deleted the other's file mid-selection, and `buildGraph` died on the ENOENT rather
// than any assertion failing. This gate plants the golden table's added-test row; the agreement
// gate plants the row the agreement table carries. Assembled from pieces so no file here is an
// exact namer of the name the selector is asked about.
const ADDED = `smoke-tests/${"test"}-zz-2766-golden-added.ts`;
const ADDED_FILE = path.join(extensionDir, ADDED);

assert(
  GOLDEN_CHANGED_SETS.some((set) => set.length === 1 && set[0] === ADDED),
  `the golden table carries the row for the added test file (${ADDED})`,
);

/** One arm's full answer for the row, always-run included — compared whole below. */
const answer = async (rulesOn: boolean): Promise<VerifySelection> =>
  withEnv({ PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS: rulesOn ? undefined : "0" }, async () => {
    // One read of the tree per arm, taken inside the pin, so the context records the
    // switch verdict it was read under — the discipline the golden's own arms use.
    const ctx = prepareVerifySelection(extensionDir);
    return selectVerifyTestsFromContext(ctx, [ADDED]);
  });

// An EMPTY body. A file that read repository text would join the always-run set and a file
// that imported something would be reached by that module's other importers; either would
// make the row's answer a property of the tree rather than of the rule. `export {}` is
// neither, and that is what lets the two arms be compared byte for byte.
writeFileSync(ADDED_FILE, "export {};\n", "utf8");
try {
  assert(existsSync(ADDED_FILE), `the added test file is planted for the selection (${ADDED})`);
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
    // A name the read tree lacks must never reach a selection: `tests` is a set of
    // commands verify-loop will be handed, and running a missing file is not a verdict.
    assert(
      got.tests.every((t) => existsSync(path.join(extensionDir, t))),
      `#2766 with the switch ${arm} every name the added-test row selects exists in the tree it was read from`,
    );
  }
  assert(
    JSON.stringify(arms.get("ON")) === JSON.stringify(arms.get("OFF")),
    "#2766 the added-test row answers identically on both arms of PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS (an added test has no classification to change)",
  );
} finally {
  rmSync(ADDED_FILE, { force: true });
}

console.log(exit === 0 ? "\nAll #2766 added-test golden-row checks passed." : "\nFAILED");
process.exit(exit);
