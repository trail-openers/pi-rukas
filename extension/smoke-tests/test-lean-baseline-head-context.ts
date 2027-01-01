#!/usr/bin/env bun
/** A base tier gets the head commit and cannot turn an empty selection into a green baseline. */
import { rmSync } from "node:fs";
import { execp } from "../src/exec.ts";
import {
  classifyBaseRun,
  probeTierAtBase,
} from "../src/lean/verify-baseline.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";
import { ROOTS, makeRepo } from "./lib/lean-specify-fixture.ts";

const { assert, failures } = makeAssert();
const HEAD_ENV = "PI_RUKAS_BASELINE_HEAD_SHA";

const { repoRoot, baseSha } = makeRepo({
  ".gitignore": ".worktrees/\n",
  "tier.sh": `#!/bin/sh
head=\${${HEAD_ENV}:-}
if [ -z "$head" ]; then
  echo "no tests selected"
  exit 0
fi
file=$(git diff --name-only HEAD "$head" -- tests/test_a.sh)
if [ -z "$file" ]; then
  echo "no tests selected"
  exit 0
fi
echo "selected $file"
sh "$file"
`,
  "tests/test_a.sh": "#!/bin/sh\nexit 0\n",
});
const headSha = worktreeCommit(repoRoot, {
  "tests/test_a.sh": "#!/bin/sh\necho 'head failure' >&2\nexit 1\n",
});

// The head commit is enough for a changed-test runner to ask for the same test at the base.
const contextual = await probeTierAtBase({
  repoRoot,
  baseSha,
  issue: 3293,
  cmd: "sh tier.sh",
  timeoutMs: 5_000,
  headSha,
  exec: execp,
});
assert(
  contextual.status === "green" && contextual.stream?.includes("selected tests/test_a.sh") === true,
  `(context) the base runner receives the head commit and selects the changed test (${contextual.status}: ${contextual.stream ?? ""})`,
);

// Without that context the same runner explicitly says it selected nothing; that is not a green base.
const empty = await probeTierAtBase({
  repoRoot,
  baseSha,
  issue: 3294,
  cmd: "sh tier.sh",
  timeoutMs: 5_000,
  exec: execp,
});
assert(
  empty.status === "unknown" && /no tests selected/.test(empty.reason),
  `(empty) an empty base selection is unknown with that reason (${empty.status}: ${"reason" in empty ? empty.reason : ""})`,
);

// The real executor resolves a successful command without a numeric exit code. A silent
// zero-test probe must not turn that executor shape into a green baseline either.
const silentRepo = makeRepo({
  ".gitignore": ".worktrees/\n",
  "tier.sh": "#!/bin/sh\nexit 0\n",
});
const silent = await probeTierAtBase({
  repoRoot: silentRepo.repoRoot,
  baseSha: silentRepo.baseSha,
  issue: 3295,
  cmd: "sh tier.sh",
  timeoutMs: 5_000,
  exec: execp,
});
assert(
  silent.status === "unknown" && /no tests selected/.test("reason" in silent ? silent.reason : ""),
  `(silent probe) a real empty base run is unknown (${silent.status}: ${"reason" in silent ? silent.reason : ""})`,
);

for (const [label, ran] of [
  ["output", { code: 0, stdout: "no tests selected\n", stderr: "" }],
  ["test cases", { code: 0, stdout: "No test cases selected\n", stderr: "" }],
  ["marker", { code: 0, stdout: "NO_TESTS_SELECTED\n", stderr: "" }],
  ["changed", { code: 0, stdout: "No tests changed\n", stderr: "" }],
  ["zero selected", { code: 0, stdout: "selected 0 tests\n", stderr: "" }],
  ["numeric selected", { code: 0, stdout: "0 tests selected\n", stderr: "" }],
  ["numeric ran", { code: 0, stdout: "0 tests ran\n", stderr: "" }],
  ["numeric collected", { code: 0, stdout: "0 tests collected\n", stderr: "" }],
  ["zero tests selected", { code: 0, stdout: "zero tests selected\n", stderr: "" }],
  ["cargo running", { code: 0, stdout: "running 0 tests\n", stderr: "" }],
  ["executed", { code: 0, stdout: "no tests were executed\n", stderr: "" }],
  ["executor message", { code: 1, message: "no tests selected", stdout: "", stderr: "" }],
  ["pytest status", { code: 5, stdout: "runner detail", stderr: "" }],
] as const) {
  const result = classifyBaseRun(ran);
  assert(
    result.status === "unknown" && /no tests selected/.test(result.reason),
    `(${label}) a base run that selected no tests is unknown (${result.status}: ${"reason" in result ? result.reason : ""})`,
  );
}
assert(
  classifyBaseRun({ code: 0, stdout: "all tests passed\n", stderr: "" }).status === "green",
  "(control) an ordinary green tier remains green",
);
assert(
  classifyBaseRun({ code: 0, stdout: "", stderr: "" }).status === "unknown",
  "(silent) a code-0 run with no tier output is not green",
);
const missingDeps = classifyBaseRun({
  code: 0,
  stdout: "Cannot find module x\n",
  stderr: "",
});
assert(
  missingDeps.status === "unknown" && /dependencies/.test(missingDeps.reason),
  "(dependencies) missing-dependency output is not green at code 0",
);

for (const dir of ROOTS) rmSync(dir, { recursive: true, force: true });
process.exit(failures());
