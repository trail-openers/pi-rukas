import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { direct } from "./lib/lean-direct-proof-fixture.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { REGRESSION_CHECK } from "./lib/lean-direct-proof-fixture.ts";
import { result } from "./lib/lean-review-fixtures.ts";
import { BOUND, FINDING, WANDER } from "./lib/lean-proof-seat-shared.ts";
let p = "";
const a = await direct(async (spec) => {
  p = spec.cwd as string;
  mkdirSync(p + "/proof-checks", { recursive: true });
  writeFileSync(p + "/proof-checks/b.sh", REGRESSION_CHECK);
  let e = existsSync(p + "/proof-checks/b.sh");
  let why = "none";
  try { writeFileSync("/tmp/issue-3017/w.log", "wrote ok"); } catch (err) { why = String(err); }
  console.log("CHILD", p, e, why);
  return result({ role: "developer", text: `${WANDER}\n${FINDING}`, boundedPartial: BOUND });
});
void a;
console.log("AFTER", existsSync(p));
