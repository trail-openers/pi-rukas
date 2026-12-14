import { existsSync } from "node:fs";
import { spy } from "./lib/lean-proof-check-read-spy.ts";
import { direct } from "./lib/lean-direct-proof-fixture.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { REGRESSION_CHECK } from "./lib/lean-direct-proof-fixture.ts";
import { result } from "./lib/lean-review-fixtures.ts";
import { BOUND, FINDING, WANDER } from "./lib/lean-proof-seat-shared.ts";
let existsInChild = false;
let p = "";
const a = await direct(async (spec) => {
  p = spec.cwd as string;
  put(p, "proof-checks/b.sh", REGRESSION_CHECK);
  existsInChild = existsSync(p + "/proof-checks/b.sh");
  spy.reset();
  return result({ role: "developer", text: `${WANDER}\n${FINDING}`, boundedPartial: BOUND });
});
void a;
console.log("RESULT", existsInChild, JSON.stringify(spy.calls()));
