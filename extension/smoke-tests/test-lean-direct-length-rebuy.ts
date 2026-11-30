/**
 * smoke-tests/test-lean-direct-length-rebuy — a direct child cut at its output cap before it wrote.
 *
 * pi-ab-bench c40 and c42 (toqito): the seat's turn ended at the output cap (`stopReason: "length"`)
 * with an unchanged tree, and the run fell through. With `PI_ENSEMBLE_LEAN_DIRECT_LENGTH_REBUY` on (the
 * default), such a child is re-bought once under the re-buy purse, with a note. A cut child that
 * wrote is kept. Off (`"0"`), the empty tree falls through as before.
 */
import assert from "node:assert";
import { LENGTH_REBUY_NOTE } from "../src/lean-direct-length-rebuy.ts";
import { withEnv } from "./lib/env-scope.ts";
import { runDirectCase } from "./lib/lean-direct-on-arm.ts";
import { SOURCE_WRITE } from "./lib/lean-direct-rows.ts";

const ENV = {
  PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
  PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
  PI_ENSEMBLE_LEAN_DIRECT_REGRESSION_ROUND: "0",
};
const step = async (
  turns: Parameters<typeof runDirectCase>[0]["turns"],
  rebuy: string | undefined,
  maxChildren = 3,
) => {
  const ran = await withEnv({ ...ENV, PI_ENSEMBLE_LEAN_DIRECT_LENGTH_REBUY: rebuy }, () =>
    runDirectCase({ turns, directFirst: true, maxChildren }),
  );
  return {
    oc: ran.result.run.steps.find((s) => s.state === "direct")?.outcome,
    prompts: ran.prompts,
  };
};

// (1) On: a cut child with an unchanged tree is re-bought once, with the note, and its work delivered.
{
  const { oc, prompts } = await step(
    [{ stopReason: "length" }, { writes: SOURCE_WRITE }],
    undefined,
  );
  assert.equal(oc?.kind, "delivered", `re-bought and delivered (${String(oc?.kind)})`);
  assert.equal(oc?.dispatches?.length, 2, "one re-buy");
  assert.ok(!(prompts[0] ?? "").includes(LENGTH_REBUY_NOTE), "the first brief has no note");
  assert.ok((prompts[1] ?? "").includes(LENGTH_REBUY_NOTE), "the re-bought brief carries the note");
  console.log("  ✓ a cut child with an unchanged tree is re-bought once with the note");
}

// (1b) A cut child that wrote only a TEST file changed no source: it is re-bought too.
{
  const { oc } = await step(
    [
      { stopReason: "length", writes: { "tests/retry_test.ts": "// a test\n" } },
      { writes: SOURCE_WRITE },
    ],
    undefined,
  );
  assert.equal(oc?.dispatches?.length, 2, "a cut child with only a test written is re-bought");
  assert.equal(oc?.kind, "delivered");
  console.log("  ✓ a cut child that wrote only a test is re-bought");
}

// (2) A cut child that wrote is kept: no re-buy.
{
  const { oc } = await step([{ stopReason: "length", writes: SOURCE_WRITE }], undefined);
  assert.equal(oc?.kind, "delivered");
  assert.equal(oc?.dispatches?.length, 1, "a child that wrote is not re-bought");
  console.log("  ✓ a cut child that wrote is kept as it is");
}

// (3) The purse bounds it: twice cut, re-bought once only, then the empty tree falls through.
{
  const { oc } = await step([{ stopReason: "length" }, { stopReason: "length" }], undefined);
  assert.equal(oc?.dispatches?.length, 2, "re-bought once only");
  assert.notEqual(oc?.kind, "delivered", "an empty tree after the re-buy falls through");
  console.log("  ✓ the re-buy is bought once, then an empty tree falls through");
}

// (4) No round left in the purse: nobody is bought.
{
  const { oc } = await step([{ stopReason: "length" }, { writes: SOURCE_WRITE }], undefined, 1);
  assert.equal(oc?.dispatches?.length, 1, "a spent purse buys no re-buy");
  console.log("  ✓ a spent purse buys no re-buy");
}

// (5) Off: the cut child's empty tree falls through as before.
{
  const { oc } = await step([{ stopReason: "length" }, { writes: SOURCE_WRITE }], "0");
  assert.equal(oc?.dispatches?.length, 1);
  assert.notEqual(oc?.kind, "delivered");
  console.log('  ✓ "0" keeps the fall-through');
}

console.log("✓ test-lean-direct-length-rebuy");
