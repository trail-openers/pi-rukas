import { strict as assert } from "node:assert";
import { neededFromLog } from "../src/lean/handback.ts";
import { dispatchUsageRow } from "../src/lean/step-budget.ts";
import { dispatchesProblem, validatedDispatches } from "../src/lean/state-dispatches.ts";
import type { Step } from "../src/lean/state.ts";
import type { DispatchResult } from "../src/types.ts";

const result: DispatchResult = {
  role: "developer",
  ok: false,
  text: "partial review",
  toolUses: [],
  ms: 1000,
  exitCode: 143,
  killCause: "timeout",
};
const row = dispatchUsageRow(result);
assert.equal(row.hasOutput, true, "the dispatch row retains that the child produced output");
assert.equal(dispatchesProblem([row]), undefined, "the partial-output row is valid");
const [storedRow] = validatedDispatches([row]);
assert.equal(storedRow?.hasOutput, true, "the output fact survives the lean state round-trip");
const steps: Step[] = [{
  key: "1:direct:0",
  state: "direct",
  startedAt: 0,
  outcome: { kind: "fell-through", reason: "no complete answer", dispatches: [storedRow ?? row] },
}];
assert.ok(
  !neededFromLog(steps).includes("printed nothing"),
  "a child with partial output is not recorded as having printed nothing",
);
