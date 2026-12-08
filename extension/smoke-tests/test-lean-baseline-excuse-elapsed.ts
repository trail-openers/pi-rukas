#!/usr/bin/env bun
/**
 * The base excuse compares two runs of one tier line by line, and a test runner's clock is the one thing
 * two honest runs never print alike: pytest closes with `1 failed, 536 passed in 3.64s`. The clock is
 * blanked on the summary lines the runner prints itself; a per-test line or a failure message carries the
 * test's own data, durations included, and still has to match.
 */
import { baselineExcuse } from "../src/lean/verify-baseline-excuse.ts";
import { assert, exit } from "./lib/assert-rig.ts";

const FAIL = "FAILED tests/test_b.py::test_logs_info - AssertionError: assert 'x' in ''";
const judge = (head: string, base: string) =>
  baselineExcuse({
    tierName: "full",
    cmd: "tier",
    baseSha: "a".repeat(40),
    probe: { status: "red" },
    headStream: head,
    baseStream: base,
    headRoot: "/var/tmp/excuse-head",
    probeRoot: "/var/tmp/excuse-base",
    bothWays: true,
  });
const pytest = (summary: string, failure = FAIL): string =>
  `......F. [ 50%]\n........ [100%]\n${failure}\n${summary}\n`;

// The runner's own summary lines: excused when only the clock differs.
for (const [what, head, base] of [
  [
    "pytest's -q tally",
    pytest("1 failed, 536 passed, 4 skipped in 3.64s"),
    pytest("1 failed, 536 passed, 4 skipped in 3.71s"),
  ],
  [
    "pytest's padded tally with a long run's clock",
    pytest("= 1 failed, 212 passed in 75.02s (0:01:15) ="),
    pytest("= 1 failed, 212 passed in 80.40s (0:01:20) ="),
  ],
  [
    "mocha's tally row",
    `12 passing (34ms)\n1 failing\n${FAIL}\n`,
    `12 passing (41ms)\n1 failing\n${FAIL}\n`,
  ],
  [
    "jest's Time line",
    "FAIL src/a.test.ts\nTests: 1 failed, 9 passed\nTime:        3.456 s\n",
    "FAIL src/a.test.ts\nTests: 1 failed, 9 passed\nTime:        4.012 s\n",
  ],
] as const)
  assert(judge(head, base).kind === "excused", `${what}: a different clock is excused`);

// Counts, and every duration a test printed itself, still have to match.
for (const [what, head, base] of [
  [
    "a different pass count",
    pytest("1 failed, 535 passed in 3.64s"),
    pytest("1 failed, 536 passed in 3.71s"),
  ],
  [
    "a different failure count",
    pytest("2 failed, 535 passed in 3.64s"),
    pytest("1 failed, 536 passed in 3.64s"),
  ],
  [
    "a pytest failure line ending in its own duration",
    pytest(
      "= 1 failed, 212 passed in 4.10s =",
      "FAILED tests/test_sync.py::test_replica - AssertionError: replica lagged in 90s",
    ),
    pytest(
      "= 1 failed, 212 passed in 3.64s =",
      "FAILED tests/test_sync.py::test_replica - AssertionError: replica lagged in 5s",
    ),
  ],
  [
    "an assertion line ending in its own duration",
    `${FAIL}\nE   AssertionError: slo breached in 9s\n1 failed in 0.20s\n`,
    `${FAIL}\nE   AssertionError: slo breached in 5s\n1 failed in 0.20s\n`,
  ],
  [
    "a failure message shaped like a tally",
    `${FAIL}\nE   AssertionError: retry saw 1 passed in 9s\n1 failed in 0.20s\n`,
    `${FAIL}\nE   AssertionError: retry saw 1 passed in 5s\n1 failed in 0.20s\n`,
  ],
  [
    "a TAP line ending in a measured duration",
    `${FAIL}\nnot ok 2 - billing total is correct (900ms)\n# failed 1 of 2 tests\n`,
    `${FAIL}\nnot ok 2 - billing total is correct (1ms)\n# failed 1 of 2 tests\n`,
  ],
  [
    "a per-test line whose duration changes unit",
    "FAIL src/a.test.ts > adds (120ms)\n1 failing\n",
    "FAIL src/a.test.ts > adds (120s)\n1 failing\n",
  ],
  [
    "a Time line with more after the clock",
    `${FAIL}\nTime:        3 s left on the lease\n`,
    `${FAIL}\nTime:        9 s left on the lease\n`,
  ],
] as const)
  assert(judge(head, base).kind === "refused", `${what} is refused`);

// The blanking builds the comparison key only: the excuse names what the run printed.
const named = judge(
  pytest("1 failed, 536 passed in 3.64s"),
  pytest("1 failed, 536 passed in 3.71s"),
);
assert(
  named.kind === "excused" && named.failed.every((n) => !n.includes("<time>")),
  `the excused names keep the run's own text (${JSON.stringify(named)})`,
);

process.exit(exit);
