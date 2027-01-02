#!/usr/bin/env bun
/**
 * lean #2760 judge round — two ways the direct gate could still cost the review, closed.
 *
 *   (S1) the `command` criteria leg runs on the gate's clock: a criterion that would outlive the
 *        gate's share is cut, recorded as a refusal naming the deadline, and the proof review runs;
 *   (S3) the per-criterion split keeps the single-call timeouts: each run gets at most the 120 s test
 *        timeout (or less, by the gate's clock), with no shared tier wall.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { commandsOnClock } from "../src/lean-direct-command.ts";

import { renderPiSpec } from "../src/lean/spec.ts";
import { TEST_TIMEOUT_MS } from "../src/lean/specify-proof.ts";

import { slowGateRun } from "./lib/lean-direct-gate-share-fixture.ts";
import { PROJECT_SUITE } from "./lib/lean-direct-rows.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { SPEC } from "./lib/lean-seed-fixtures.ts";

let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    failed = 1;
  }
}
const tmp = mkdtempSync(path.join(tmpdir(), "lean-gate-share-"));

// ── (S1) the command criteria leg is on the gate's clock ───────────────────────
// The tiers are instant; the one `command` criterion never ends on its own (`tail -f`, self-bounded
// at 120 s). Off the clock, each criterion keeps its own timeout; on the gate's clock, the run is
// killed at the share and the leg names the deadline.
{
  const body = renderPiSpec({
    problem: SPEC.problem,
    size: "S",
    criteria: [
      { id: "AC1", text: "retries a transient failure twice", verify: "test" },
      {
        id: "AC2",
        text: "the existing retry test still passes",
        verify: "command",
        command: "tests/retry_test.ts",
      },
    ],
  });
  const started = Date.now();
  const r = await slowGateRun({
    verify: { ...PROJECT_SUITE, fast: "true", test: "timeout 120 tail -f {file}" },
    room: 40_000,
    body,
  });
  const ms = Date.now() - started;
  const reason = String(r.direct?.kind === "delivered" ? r.direct.directVerify?.reason : "");
  assert(
    /command criteria: the cycle deadline/.test(reason),
    `(S1) the command leg was cut, naming the deadline (got ${reason.slice(0, 300)})`,
  );
  const why = r.direct?.directVerify?.commandNotRunnable?.AC2 ?? "";
  assert(why !== "", "(S1) the record says why AC2 did not run, so the PR can tabulate it");
  assert(ms < 100_000, `(S1) the criterion did not run out its own budget (${String(ms)} ms)`);
  const said = `${r.review?.reason ?? ""} ${r.review?.message ?? ""}`;
  assert(
    r.review?.kind === "done" && r.reviewers === 1 && !/review incomplete/.test(said),
    `(S1) the proof review ran (got ${r.review?.kind}: ${said.slice(0, 300)})`,
  );
}

// ── (S3) the per-criterion timeouts are the single call's ─────────────────────────
{
  const crit = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `AC${String(i + 1)}`,
      text: "an existing test still passes",
      verify: "command" as const,
      command: `tests/t${String(i)}.sh`,
    }));
  const empty = async () => ({ executed: {}, notRunnable: {} });
  // A roomy gate clock: each run gets the 120 s test timeout.
  const seen: number[] = [];
  const roomy = await commandsOnClock(
    crit(2),
    () => 3_600_000,
    () => 3_600_000,
    async (_b, ms) => {
      seen.push(ms);
      return empty();
    },
  );
  assert(
    roomy.ok && seen.length === 2 && seen.every((ms) => ms === TEST_TIMEOUT_MS),
    `(S3) each criterion gets the ${String(TEST_TIMEOUT_MS)} ms test timeout (${seen.join(",")})`,
  );
  // A tight gate clock wins over the test timeout.
  const tight: number[] = [];
  await commandsOnClock(
    crit(1),
    () => 5_000,
    () => 5_000,
    async (_b, ms) => {
      tight.push(ms);
      return empty();
    },
  );
  assert(tight[0] === 5_000, `(S3) the gate's clock bounds a run below it (${String(tight[0])})`);
  // No shared tier wall: four runs past the old 600 s total still each get their own timeout.
  const realNow = Date.now;
  let elapsed = 0;
  Date.now = () => elapsed;
  const pastOldWall: number[] = [];
  try {
    const past = await commandsOnClock(
      crit(4),
      () => 3_600_000,
      () => 3_600_000,
      async (_b, ms) => {
        pastOldWall.push(ms);
        elapsed += 250_000;
        return empty();
      },
    );
    assert(
      past.ok && pastOldWall.length === 4 && pastOldWall.every((ms) => ms === TEST_TIMEOUT_MS),
      `(S3) the former shared wall does not cut a leg past 600 s (${pastOldWall.join(",")})`,
    );
  } finally {
    Date.now = realNow;
  }
}

rmSync(tmp, { recursive: true, force: true });
cleanupRoots();
process.exit(failed);
