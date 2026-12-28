import { judge } from "../src/merge-check/judge.ts";
import { FACT_NAMES, type Fact, type FactName, type FactState } from "../src/merge-check/types.ts";
import { assert, exit } from "./lib/assert-rig.ts";

function fact(name: FactName, state: FactState = "ok"): Fact {
  return { name, state, why: `${name} ${state}`, seconds: 0 };
}

const all = () => FACT_NAMES.map((name) => fact(name));
assert(judge(all()).verdict === "pass", "all ok facts pass");
assert(
  judge(all().map((f) => (f.name === "run" ? fact("run", "notNeeded") : f))).verdict === "pass",
  "notNeeded is a passing fact",
);
const held = all().map((f) => (f.name === "person" ? fact("person", "hold") : f));
assert(judge(held).verdict === "hold", "a lone hold holds");
assert(
  judge(held.map((f) => (f.name === "full" ? fact("full", "failed") : f))).verdict === "no",
  "a failure is not hidden by a hold",
);
assert(
  judge(held.map((f) => (f.name === "review" ? fact("review", "unavailable") : f))).verdict ===
    "no",
  "an unavailable fact is not hidden by a hold",
);
assert(judge(all().slice(1)).verdict === "no", "a missing fact is unavailable");
assert(
  judge([...all(), fact("ci", "failed")]).verdict === "no",
  "a duplicate cannot hide a failure",
);
assert(
  judge(all().map((f) => (f.name === "ci" ? { ...f, state: "green" as FactState } : f))).verdict ===
    "no",
  "a state nobody knows is no pass",
);
const reasons = judge(held.map((f) => (f.name === "ci" ? fact("ci", "failed") : f))).reasons;
assert(
  reasons.some((r) => r.startsWith("person:")) && reasons.some((r) => r.startsWith("ci:")),
  "reasons retain both hold and failure",
);
process.exit(exit);
