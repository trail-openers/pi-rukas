#!/usr/bin/env bun
/** Canary for the test-only duration override in record_job_timing. The hook is
 * defined by the same BASH_ENV-style shell frame the timing harness uses; the
 * recorder must use its value at the point where it subtracts the job clocks. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { assert, exit } from "./lib/assert-rig.ts";

const dir = mkdtempSync(path.join(tmpdir(), "verify-timing-record-"));
const record = path.join(dir, "timing.tsv");
const timing = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "lib/verify-timing.sh",
);

try {
  const r = spawnSync(
    "bash",
    [
      "-c",
      `
set -u
. "$1"
TIMING_FILE="$2"
VERIFY_TEST_TIMEOUT_S=60
JOB_STARTED_AT=(10)
JOB_STOP=(20)
JOB_TESTS=(/tmp/tied.ts)
verify_timing_test_duration_override() { printf '7\\n'; }
record_job_timing 0 0 0
`,
      "bash",
      timing,
      record,
    ],
    { encoding: "utf8" },
  );
  let row = "";
  try {
    row = readFileSync(record, "utf8");
  } catch {
    // The assertion below reports the missing row together with the shell status.
  }
  assert(
    r.status === 0,
    `record_job_timing canary shell exits cleanly (got ${r.status}; ${r.stderr})`,
  );
  assert(
    row === "7\t/tmp/tied.ts\tpass\n",
    `record_job_timing uses the test duration at the clock subtraction site (got ${JSON.stringify(row)})`,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}

process.exit(exit);
