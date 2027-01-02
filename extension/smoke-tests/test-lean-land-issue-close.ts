#!/usr/bin/env bun
/** lean/land — the confirmed merge also closes its issue, on either forge. */

import type { IssueState } from "../src/forge-types.ts";
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import { type Outcome, createRun } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs, landRig } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const forges = ["github", "gitlab"] as const;

try {
  for (const forge of forges) {
    const rig = await landRig({ forge });
    const outcome = await rig.land();
    const state = rig.forge.read();
    assert(
      outcome.kind === "merged" && outcome.issueClose === "closed-by-landing",
      `${forge}: an open issue is closed by landing (${JSON.stringify(outcome)})`,
    );
    assert(state.issueState === "CLOSED", `${forge}: the fake forge reports the closed issue`);
    assert(state.comments.length === 1, `${forge}: exactly one landing comment was posted`);
    const comment = state.comments[0] ?? "";
    assert(
      comment.startsWith("<!--") &&
        comment.includes("PR #42") &&
        state.mergeCommitOid !== undefined &&
        state.mergeCommitOid !== null &&
        comment.includes(state.mergeCommitOid),
      `${forge}: the dedupe marker and comment name the PR and merge commit`,
    );
    assert(
      state.calls.some(
        (call) =>
          call[0] === (forge === "github" ? "gh" : "glab") &&
          call[1] === "issue" &&
          call[2] === "close",
      ),
      `${forge}: the close reached the forge's issue-close command`,
    );
  }

  {
    const rig = await landRig({ forge: "github" });
    let comment: string | undefined;
    const outcome = await rig.land({
      deps: {
        issueState: async () => "OPEN",
        closeIssue: async (_repo, _issue, text) => {
          comment = text;
        },
      },
    });
    const state = rig.forge.read();
    assert(
      outcome.issueClose === "closed-by-landing" &&
        comment?.includes("PR #42") === true &&
        state.mergeCommitOid !== undefined &&
        state.mergeCommitOid !== null &&
        comment.includes(state.mergeCommitOid),
      "the injected open-state arm records a marked PR and merge-commit comment",
    );
  }

  {
    const rig = await landRig({ forge: "github" });
    const outcome = await rig.land({
      deps: {
        issueState: async () => "OPEN",
        closeIssue: async () => {
          throw new Error("issue close refused");
        },
      },
    });
    assert(
      outcome.kind === "merged" &&
        outcome.issueClose === "close-failed" &&
        outcome.issueCloseReason?.includes("issue close refused") === true,
      "a close failure does not turn the landed PR into a refusal",
    );
    assert(
      outcome.reason?.startsWith("merged PR #42") === true &&
        !outcome.reason.includes("close failed"),
      "the merge reason stays unchanged when the close fails",
    );
    assert(
      rig.forge.read().calls.filter((call) => call[1] === "pr" && call[2] === "merge").length === 1,
      "a close failure never attempts a rollback merge",
    );
  }

  for (const [name, state] of [
    ["read failure", undefined],
    ["unknown state", "SOMETHING-ELSE"],
  ] as const) {
    const rig = await landRig({ forge: "github" });
    let closes = 0;
    const outcome = await rig.land({
      deps: {
        issueState: async () => {
          if (state === undefined) throw new Error("issue state unavailable");
          return state as IssueState;
        },
        closeIssue: async () => {
          closes++;
        },
      },
    });
    assert(
      outcome.kind === "merged" &&
        outcome.issueClose === "close-failed" &&
        outcome.issueCloseReason?.includes(
          state === undefined ? "could not read issue" : "unreadable",
        ) === true &&
        closes === 0,
      `${name} is disclosed without closing the issue`,
    );
  }

  for (const forge of forges) {
    const rig = await landRig({ forge });
    let reads = 0;
    let closes = 0;
    const outcome = await rig.land({
      callerMerge: "never",
      deps: {
        issueState: async () => {
          reads++;
          return "OPEN";
        },
        closeIssue: async () => {
          closes++;
        },
      },
    });
    assert(
      outcome.kind === "refused" && reads === 0 && closes === 0,
      `${forge}: a refused landing never reads or closes the issue`,
    );
  }

  for (const forge of forges) {
    const rig = await landRig({ forge });
    rig.forge.patch({ issueState: "CLOSED" });
    const outcome = await rig.land();
    const state = rig.forge.read();
    assert(
      outcome.issueClose === "closed-by-keyword" && state.comments.length === 0,
      `${forge}: an already closed issue needs no second close or comment`,
    );
    assert(
      !state.calls.some((call) => call[1] === "issue" && call[2] === "close"),
      `${forge}: the already-closed arm never issued issue close`,
    );
  }

  for (const forge of forges) {
    const rig = await landRig({ forge });
    const previous = process.env.PI_ENSEMBLE_HANDOFF_CHANNEL;
    process.env.PI_ENSEMBLE_HANDOFF_CHANNEL = "host";
    let outcome: Outcome;
    try {
      outcome = await rig.land();
    } finally {
      if (previous === undefined)
        Reflect.deleteProperty(process.env, "PI_ENSEMBLE_HANDOFF_CHANNEL");
      else process.env.PI_ENSEMBLE_HANDOFF_CHANNEL = previous;
    }
    const state = rig.forge.read();
    assert(
      outcome.issueClose === "closed-by-landing" &&
        state.issueState === "CLOSED" &&
        state.comments.length === 0,
      `${forge}: host channel closes the issue without posting a comment`,
    );
  }










  const outcome = {
    kind: "merged",
    issueClose: "closed-by-landing",
    issueCloseReason: "merge commit unavailable; closed without a close comment",
  } as const;
  assert(
    outcomeProblem(outcome, "land") === undefined,
    "the land close disclosure is valid on land",
  );
  assert(
    buildOutcome(outcome, "land").issueClose === "closed-by-landing" &&
      buildOutcome(outcome, "land").issueCloseReason === outcome.issueCloseReason,
    "the close disclosure and its reason survive the state round-trip",
  );
  assert(
    outcomeProblem(outcome, "publish")?.includes("issueClose") === true,
    "another step cannot forge the land disclosure",
  );
  assert(
    outcomeProblem({ kind: "merged", issueClose: 1 }, "land") !== undefined &&
      outcomeProblem({ kind: "merged", issueClose: "other" }, "land") !== undefined,
    "the close disclosure must use its named outcomes",
  );
  const run = createRun({
    issue: 1,
    version: "1",
    models: {},
    baseSha: "",
    branch: "lean/issue-1",
  });
  run.state = "landed";
  run.steps = [
    {
      key: "1:land:0",
      state: "land",
      startedAt: 1,
      endedAt: 2,
      outcome: { ...outcome },
    },
  ];
  assert(
    leanIssueResult(run, 0).issueClose === "closed-by-landing" &&
      leanIssueResult(run, 0).issueCloseReason === outcome.issueCloseReason,
    "the headless result document carries the close disclosure and its reason",
  );
} finally {
  cleanupRigs();
  cleanupRoots();
}

process.exit(failures());
