#!/usr/bin/env bun
/**
 * lean #2760 — a slow base suite cannot spend the proof review's room.
 *
 * The head roster is red, so the roster would normally pay for a base run. The base runner sleeps;
 * the proof reviewer is deliberately slower than the room left after that base run. The row checks
 * the actual checkout invocations as well as publish, the completed review, and the reviewed head.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BROKEN, GREPED_BASE_EXECUTABLE, GREPED_BASE_FILES, SOURCE } from "./lib/lean-direct-greped-suite.ts";
import { slowGateRun } from "./lib/lean-direct-gate-share-fixture.ts";
import { SUBTRACT_CHECK } from "./lib/lean-direct-proof-fixture.ts";
import { PROJECT_SUITE } from "./lib/lean-direct-rows.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    failed = 1;
  }
}

const tmp = mkdtempSync(path.join(tmpdir(), "lean-base-room-"));
const log = path.join(tmp, "roster-cwds");
const slowBaseTest = [
  "#!/bin/sh",
  `case "$PWD" in *-base) echo base >> ${log}; sleep 120;; *) echo head >> ${log};; esac`,
  `[ -f ${SOURCE} ] || exit 0`,
  `grep -q BROKEN ${SOURCE} && exit 1`,
  "exit 0",
  "",
].join("\n");

const r = await slowGateRun({
  verify: { ...PROJECT_SUITE, fast: "true", full: "true" },
  room: 10_000,
  roster: true,
  turns: [{ writes: BROKEN }],
  baseFiles: { ...GREPED_BASE_FILES, "tests/marker_test.ts": slowBaseTest },
  baseExecutable: GREPED_BASE_EXECUTABLE,
  reviewerDelayMs: 8_000,
  reviewerChecks: { "proof-checks/s.sh": SUBTRACT_CHECK },
  reviewerReply:
    "FINDING: LOW | proof-checks/s.sh | sh proof-checks/s.sh | slow review\nREVIEW: DONE",
});

const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
assert(calls.includes("head"), `(AC1) the head roster ran (${calls.join(",") || "none"})`);
assert(!calls.includes("base"), `(AC1) the base roster was skipped near the deadline (${calls.join(",") || "none"})`);
assert(r.publish?.kind === "ok", `(AC2) publish ran (${JSON.stringify(r.publish ?? null).slice(0, 200)})`);
const said = `${r.review?.reason ?? ""} ${r.review?.message ?? ""}`;
assert(
  r.review?.kind === "done" && r.reviewers === 1 && !/review incomplete|reserve/.test(said),
  `(AC2) the proof review completed without the reserve failure (got ${r.review?.kind}: ${said.slice(0, 300)})`,
);
assert(
  r.delivered !== "" &&
    r.publish?.kind === "ok" &&
    r.publish.publishedHead === r.delivered &&
    (r.review?.reason ?? "").includes(r.delivered.slice(0, 12)),
  `(AC3) the published head is the head the completed review judged (${r.delivered.slice(0, 12)})`,
);

// The same room policy applies to a red tier's base probe, independently of the roster.
{
  const tierLog = path.join(tmp, "tier-cwds");
  const tier = [
    "#!/bin/sh",
    `case "$PWD" in *-base) echo base >> ${tierLog}; sleep 120;; *) echo head >> ${tierLog};; esac`,
    'echo "AssertionError: tier red"',
    "exit 1",
    "",
  ].join("\n");
  const tierRun = await slowGateRun({
    verify: { ...PROJECT_SUITE, fast: "bash ./tier.sh", full: "true" },
    room: 10_000,
    baseFiles: { "tier.sh": tier },
    baseExecutable: ["tier.sh"],
  });
  const tierCalls = existsSync(tierLog)
    ? readFileSync(tierLog, "utf8").trim().split("\n")
    : [];
  assert(tierCalls.filter((call) => call === "head").length === 2, `(AC1) the red tier ran twice at head (${tierCalls.join(",") || "none"})`);
  assert(!tierCalls.includes("base"), `(AC1) the red tier's base probe was skipped (${tierCalls.join(",") || "none"})`);
  assert(tierRun.review?.kind === "done", `(AC2) the tier case still completed its proof review (${tierRun.review?.kind})`);
}

rmSync(tmp, { recursive: true, force: true });
cleanupRoots();
process.exit(failed);
