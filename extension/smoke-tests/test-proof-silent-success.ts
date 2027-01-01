import assert from "node:assert/strict";
import { execp } from "../src/exec.ts";
import { classifyBaseRun } from "../src/lean/verify-baseline.ts";

const ran = await execp("sh", { argv: ["-c", "test -f package.json"] });
assert.equal(
  classifyBaseRun(ran).status,
  "green",
  "a silent successful base tier that ran its check remains green",
);
