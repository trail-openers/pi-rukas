/**
 * The base excuse compares two runs of one tier line by line, and a test runner's elapsed time is the one
 * thing two honest runs never print alike: pytest closes with `1 failed, 536 passed in 3.64s`. The time is
 * blanked on both sides; every count and every other character still has to match.
 */
import { baselineExcuse } from "../src/lean/verify-baseline-excuse.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const FAIL = "FAILED tests/test_b.py::test_logs_info - AssertionError: assert 'x' in ''";
const run = (summary: string): string => `......F. [ 50%]\n........ [100%]\n${FAIL}\n${summary}\n`;
const judge = (head: string, base: string) =>
  baselineExcuse({
    tierName: "full",
    cmd: "tier",
    baseSha: "a".repeat(40),
    probe: { status: "red" },
    headStream: run(head),
    baseStream: run(base),
    headRoot: "/var/tmp/excuse-head",
    probeRoot: "/var/tmp/excuse-base",
    bothWays: true,
  }).kind;

assert(
  judge("1 failed, 536 passed, 4 skipped in 3.64s", "1 failed, 536 passed, 4 skipped in 3.71s") ===
    "excused",
  "the same red at the base with a different elapsed time is excused",
);
assert(
  judge("1 failed, 536 passed in 75.02s (0:01:15)", "1 failed, 536 passed in 80.40s (0:01:20)") ===
    "excused",
  "a long run's clock form is blanked too",
);
assert(
  judge("1 failed, 535 passed in 3.64s", "1 failed, 536 passed in 3.71s") === "refused",
  "a different pass count is still refused",
);
assert(
  judge("2 failed, 535 passed in 3.64s", "1 failed, 536 passed in 3.64s") === "refused",
  "a different failure count is still refused",
);

// A duration inside a failure message is the test's own data, not the runner's clock: compared verbatim.
const withMessage = (msg: string): string =>
  `......F. [ 50%]\nFAILED tests/test_r.py::test_retry - ${msg}\n1 failed, 9 passed in 0.20s\n`;
assert(
  baselineExcuse({
    tierName: "full",
    cmd: "tier",
    baseSha: "a".repeat(40),
    probe: { status: "red" },
    headStream: withMessage("AssertionError: expected 5s, got 10s"),
    baseStream: withMessage("AssertionError: expected 5s, got 2s"),
    headRoot: "/var/tmp/excuse-head",
    probeRoot: "/var/tmp/excuse-base",
    bothWays: true,
  }).kind === "refused",
  "a failure message differing only in a duration is still refused",
);
assert(
  judge("12 passing (34ms)\n1 failing", "12 passing (41ms)\n1 failing") === "excused",
  "mocha's trailing clock is blanked",
);

// The blanking builds the comparison key only: the names an excuse records stay as the run printed them.
const named = baselineExcuse({
  tierName: "full",
  cmd: "tier",
  baseSha: "a".repeat(40),
  probe: { status: "red" },
  headStream: "FAIL src/a.test.ts > adds (12ms)\n1 failing\n",
  baseStream: "FAIL src/a.test.ts > adds (15ms)\n1 failing\n",
  headRoot: "/var/tmp/excuse-head",
  probeRoot: "/var/tmp/excuse-base",
  bothWays: true,
});
assert(
  named.kind === "excused" && named.failed.includes("FAIL src/a.test.ts > adds (12ms)"),
  `the excused name keeps the head's own clock (${JSON.stringify(named)})`,
);

process.exit(exit);
