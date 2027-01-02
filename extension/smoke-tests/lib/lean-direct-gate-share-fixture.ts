/**
 * lib/lean-direct-gate-share-fixture — a delivered direct head whose gate is slow, near the deadline,
 * driven through the engine to a REAL proof review (#2760).
 *
 * The run's clock is real time, anchored at the engine's FIRST reading — after the fixture repo is
 * built — so host load during setup cannot eat the room the case gives. The deadline leaves `room`
 * above the review's own stop line (the handoff allowance plus the review reserve). The reviewer is a
 * stub that replies with no findings; the row reads the run's steps and how many reviewers went out.
 */
import { execp } from "../../src/exec.ts";
import { loadWorkConfig } from "../../src/lean/config.ts";
import { REVIEW_DEADLINE_RESERVE_MS } from "../../src/lean/review-bound.ts";
import { certifiedReview as reviewOutcome } from "../../src/lean-direct-certificate-read.ts";
import { withEnv } from "./env-scope.ts";
import { gitExec } from "./lean-direct-git.ts";
import { ON_NOW, ON_SPEC_BODY, runDirectCase } from "./lean-direct-on-arm.ts";
import type { ChildTurn } from "./lean-direct-child-turn.ts";
import { reviewer } from "./lean-direct-proof-fixture.ts";
import { SOURCE_WRITE, suiteFilesOf } from "./lean-direct-rows.ts";
import { depsWith } from "./lean-review-fixtures.ts";

/** The handoff allowance the rows run under. */
export const SHARE_ALLOWANCE_MS = 2_000;

export async function slowGateRun(o: {
  /** The project's verify config, as the gate reads it. */
  verify: Record<string, string>;
  /** Room above the review's stop line, in ms. */
  room: number;
  /** The issue body the gate's criteria are read from; the on arm's own body by default. */
  body?: string;
  /** Run the project roster, whose base leg the near-deadline rows inspect. */
  roster?: boolean;
  /** The direct child's writes, when the row needs a red head rather than the default green one. */
  turns?: ChildTurn[];
  /** Extra files at the base commit, including a suite that is slow only in the base checkout. */
  baseFiles?: Record<string, string>;
  /** Base files that must be executable. */
  baseExecutable?: string[];
  /** Delay the proof reviewer, so a gate that spent the review's room is visible in its verdict. */
  reviewerDelayMs?: number;
  /** Optional proof checks and reply, when the row needs the review to execute a check. */
  reviewerChecks?: Record<string, string>;
  reviewerReply?: string;
}) {
  let anchor: number | undefined;
  let reviewers = 0;
  const body = o.body ?? ON_SPEC_BODY;
  const ran = await withEnv(
    {
      PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
      PI_ENSEMBLE_LEAN_PROJECT_ROSTER: o.roster === true ? "1" : "0",
      PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: undefined,
      PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW: undefined,
      PI_ENSEMBLE_HANDOFF_TIMEOUT_MS: String(SHARE_ALLOWANCE_MS),
      PI_ENSEMBLE_CYCLE_DEADLINE: String(
        ON_NOW + SHARE_ALLOWANCE_MS + REVIEW_DEADLINE_RESERVE_MS + o.room,
      ),
    },
    () =>
      runDirectCase({
        turns: o.turns ?? [{ writes: SOURCE_WRITE }],
        directFirst: true,
        telemetryGate: { verify: o.verify, testDir: "tests" },
        telemetry: {
          exec: gitExec,
          loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base),
          fetchIssueBody: async () => body,
        },
        suiteFiles: suiteFilesOf("tests/retry_test.ts"),
        ...(o.baseFiles === undefined ? {} : { baseFiles: o.baseFiles }),
        ...(o.baseExecutable === undefined ? {} : { baseExecutable: o.baseExecutable }),
        // Anchored at the engine's first reading, after the repo exists.
        now: () => {
          anchor ??= Date.now();
          return ON_NOW + (Date.now() - anchor);
        },
        review: (ctx) =>
          reviewOutcome(
            ctx,
            depsWith({
              exec: gitExec,
              fetchIssueBody: async () => body,
              loadConfig: (root, base) => loadWorkConfig(execp, root, base),
              dispatch: async (spec) => {
                reviewers++;
                if (o.reviewerDelayMs !== undefined)
                  await new Promise((resolve) => setTimeout(resolve, o.reviewerDelayMs));
                return reviewer(o.reviewerChecks ?? {}, o.reviewerReply ?? "REVIEW: DONE")(spec);
              },
            }),
          ),
      }),
  );
  const steps = ran.result.run.steps;
  const direct = steps.find((s) => s.state === "direct")?.outcome;
  return {
    ran,
    reviewers,
    direct,
    publish: steps.find((s) => s.state === "publish")?.outcome,
    review: steps.find((s) => s.state === "review")?.outcome,
    delivered: direct?.kind === "delivered" ? (direct.directHead ?? "") : "",
  };
}
