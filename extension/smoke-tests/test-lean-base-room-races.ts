#!/usr/bin/env bun
/** The direct gate's base legs re-read the review room around slow git and provisioning work. */
import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import {
  directBaseLegsSkipped,
  directGateReserveMs,
  gateClock,
} from "../src/lean-direct-gate-wall.ts";
import { probeTierAtBase } from "../src/lean/verify-baseline.ts";
import { runProjectSuiteAtBase } from "../src/lean/verify-roster-base-run.ts";
import type { VerifyExec } from "../src/lean/verify-types.ts";
import { withEnv } from "./lib/env-scope.ts";
import { git, makeRepo } from "./lib/lean-specify-fixture.ts";

await withEnv({ PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: "480000" }, () => {
  const minute = 60_000;
  const directAt30 = gateClock(30 * minute, () => 0, directGateReserveMs(30 * minute, 0));
  assert(
    directBaseLegsSkipped(directAt30.deadlineLeft(), directGateReserveMs(30 * minute, 0)),
    "30 minutes left does not fund both the gate and the review",
  );
  const directAt60 = gateClock(60 * minute, () => 0, directGateReserveMs(60 * minute, 0));
  assert(
    !directBaseLegsSkipped(directAt60.deadlineLeft(), directGateReserveMs(60 * minute, 0)),
    "a gate with its own full reserve may run its base leg",
  );
  const adoptionAt31 = gateClock(31 * minute, () => 0, 0);
  assert(
    directBaseLegsSkipped(adoptionAt31.deadlineLeft(), 0),
    "a zero-reserve adoption gate cannot spend the review's room on a base leg",
  );
  const adoptionAt60 = gateClock(60 * minute, () => 0, 0);
  assert(
    !directBaseLegsSkipped(adoptionAt60.deadlineLeft(), 0),
    "a zero-reserve adoption gate with room runs its base comparison",
  );
  assert(
    !directBaseLegsSkipped(gateClock(undefined, () => 0, 0).deadlineLeft(), 0),
    "no deadline means no deadline-driven base refusal",
  );
});

const repo = makeRepo({
  ".pi/worktree-setup": "#!/bin/sh\nsleep 0.05\n",
  "run-all.sh": "#!/bin/sh\n",
  "tests/a.sh": "#!/bin/sh\nexit 0\n",
});
const log = path.join(repo.repoRoot, "runs.log");
const script = [
  "#!/bin/sh",
  `echo run >> ${JSON.stringify(log)}`,
  "printf '%s' '<testsuite><testcase classname=\"tests/a.sh\" name=\"a\"></testcase></testsuite>' > \"$2\"",
  "",
].join("\n");
writeFileSync(path.join(repo.repoRoot, "run-all.sh"), script);
const tierLog = path.join(repo.repoRoot, "tier-runs.log");
writeFileSync(
  path.join(repo.repoRoot, "tier.sh"),
  `#!/bin/sh\necho tier >> ${JSON.stringify(tierLog)}\nexit 0\n`,
);
git(repo.repoRoot, "add", "-A");
git(repo.repoRoot, "commit", "-q", "-m", "slow base suite");
const baseSha = git(repo.repoRoot, "rev-parse", "HEAD");
const report = path.join(repo.repoRoot, ".lean-roster-report.xml");
let elapsed = 0;
let skip = false;
const exec: VerifyExec = async (cmd, opts) => {
  const result = await execp(cmd, opts);
  if (cmd.includes("worktree-setup")) {
    elapsed = 2_000;
    skip = true;
  }
  return result;
};
try {
  const result = await runProjectSuiteAtBase({
    exec,
    repoRoot: repo.repoRoot,
    baseSha,
    issue: 2760,
    timeoutMs: 5_000,
    command: { bin: "bash", args: ["./run-all.sh", repo.repoRoot, report] },
    headTree: repo.repoRoot,
    remainingMs: () => Math.max(0, 1_000 - elapsed),
    baseLegsSkipped: () => skip,
    baseSkipReason: "review room gone",
  });
  assert.equal(result.ran, false, "the base suite must not start after provisioning spends the room");
  if (!result.ran) assert.equal(result.reason, "review room gone");
  assert.equal(existsSync(log), false, "the provisioning race did not execute the base test");

  elapsed = 0;
  skip = false;
  const tier = await probeTierAtBase({
    repoRoot: repo.repoRoot,
    baseSha,
    issue: 2761,
    cmd: "bash ./tier.sh",
    timeoutMs: 5_000,
    remainingMs: () => Math.max(0, 1_000 - elapsed),
    baseLegsSkipped: () => skip,
    baseSkipReason: "review room gone",
    exec,
  });
  assert.equal(tier.status, "unusable", "the tier probe refuses after provisioning spends the room");
  if (tier.status === "unusable") assert.equal(tier.reason, "review room gone");
  assert.equal(existsSync(tierLog), false, "the tier probe did not start after the room was gone");
  console.log("✓ direct base room policy and provisioning races");
} finally {
  rmSync(repo.repoRoot, { recursive: true, force: true });
}
