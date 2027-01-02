#!/usr/bin/env bun
/** lean/land — replay and issue-association safeguards for the close backstop. */

import { setLeanCommentPoster } from "../src/lean/io.ts";
import { landDeps } from "../src/lean/land-deps.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ISSUE, cleanupRigs, landRig } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const forges = ["github", "gitlab"] as const;

try {
  for (const forge of forges) {
    const rig = await landRig({ forge });
    const deps = landDeps(true);
    const comment = "<!-- replay-marker -->\nclosed by the landing";
    await rig.within(async () => {
      await deps.closeIssue(rig.repoRoot, ISSUE, comment);
    });
    await rig.within(async () => {
      await deps.closeIssue(rig.repoRoot, ISSUE, comment);
    });
    assert(
      rig.forge.read().comments.length === 1,
      `${forge}: replaying the marked close comment posts it only once`,
    );
  }

  {
    const rig = await landRig({ forge: "github" });
    const outcome = await rig.land();
    const state = rig.forge.read();
    const comment = state.comments[0] ?? "";
    assert(
      outcome.kind === "merged" &&
        state.mergedAt !== undefined &&
        state.mergeCommitOid !== undefined &&
        state.mergeCommitOid !== null &&
        comment.includes(state.mergeCommitOid) &&
        !comment.includes(state.mergedAt),
      "the close comment names the merge commit, not the source head",
    );
  }

  for (const prBody of [
    "Closes #8",
    "Closes the review findings on and the issue number 8",
  ]) {
    const rig = await landRig({ forge: "github" });
    rig.forge.patch({ prBody });
    let reads = 0;
    let closes = 0;
    const outcome = await rig.land({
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
      outcome.kind === "merged" && reads === 0 && closes === 0,
      `a reused PR associated with another issue never reads or closes this run's issue (${prBody})`,
    );
  }

  {
    const rig = await landRig({ forge: "github" });
    rig.forge.patch({ mergeCommitOid: null });
    const outcome = await rig.land({
      deps: { mergeCommitAfter: async () => undefined },
    });
    const state = rig.forge.read();
    assert(
      outcome.kind === "merged" &&
        outcome.issueClose === "close-failed" &&
        state.issueState === "OPEN" &&
        state.comments.length === 0 &&
        outcome.issueCloseReason?.includes("merge commit") === true,
      "an unreadable merge commit leaves the issue open for a retry instead of closing it commentless",
    );
  }

  {
    const rig = await landRig({ forge: "github" });
    const outcome = await rig.land({
      deps: {
        mergeCommitAfter: async () => {
          throw new Error("merge commit unavailable");
        },
      },
    });
    const state = rig.forge.read();
    assert(
      outcome.kind === "merged" &&
        outcome.issueClose === "close-failed" &&
        state.issueState === "OPEN" &&
        state.comments.length === 0 &&
        outcome.issueCloseReason?.includes("merge commit unavailable") === true,
      "a merge-commit read failure leaves the issue open and retryable",
    );
  }

  {
    const rig = await landRig({ forge: "github" });
    rig.forge.patch({
      prBody: "<!-- work-lean v1 -->\nCloses #7\n\n## Acceptance criteria\n```pi-spec v1\nCloses #8\n```",
    });
    const outcome = await rig.land();
    assert(
      outcome.issueClose === "closed-by-landing" && rig.forge.read().issueState === "CLOSED",
      "a closing reference inside the spec block is not another issue association",
    );
  }

  {
    const rig = await landRig({ forge: "github" });
    rig.forge.patch({ prBody: "Closes pull request #7" });
    let reads = 0;
    let closes = 0;
    const outcome = await rig.land({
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
      outcome.issueClose === "close-failed" &&
        reads === 0 &&
        closes === 0 &&
        rig.forge.read().issueState === "OPEN",
      "a pull-request reference is not an issue association",
    );
  }

  for (const forge of forges) {
    const rig = await landRig({ forge });
    rig.forge.patch({ issueCloseFails: true });
    const first = await rig.land();
    assert(first.kind === "merged", `${forge}: the first close failure stays a merged outcome`);
    const mergeCount = () =>
      rig.forge
        .read()
        .calls.filter(
          (call) =>
            (call[0] === "gh" && call[1] === "pr" && call[2] === "merge") ||
            (call[0] === "glab" && call[1] === "mr" && call[2] === "merge"),
        ).length;
    rig.forge.patch({ issueCloseFails: false });
    const second = await rig.land();
    const state = rig.forge.read();
    assert(
      second.kind === "merged" &&
        second.issueClose === "closed-by-landing" &&
        state.issueState === "CLOSED" &&
        state.comments.length === 1 &&
        mergeCount() === 1,
      `${forge}: replay retries only the backstop and does not duplicate its comment`,
    );
  }

  {
    const rig = await landRig({ forge: "github" });
    rig.forge.patch({ merged: true });
    let reads = 0;
    let closes = 0;
    const outcome = await rig.land({
      deps: {
        mergedPr: async () => {
          throw new Error("merged PR read unavailable");
        },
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
      outcome.kind === "refused" &&
        outcome.reason?.includes("could not read the recorded merged PR") === true &&
        !outcome.reason.includes("forge refused the pinned merge") &&
        reads === 0 &&
        closes === 0,
      "a replay read failure is disclosed as a read failure, not as a refused merge",
    );
  }

  for (const forge of forges) {
    const rig = await landRig({ forge });
    rig.forge.patch({
      merged: true,
      row: forge === "github" ? { headRefOid: "e".repeat(40) } : { sha: "e".repeat(40) },
    });
    let reads = 0;
    let closes = 0;
    const outcome = await rig.land({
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
      `${forge}: replay refuses a merged PR at a different head without touching the issue`,
    );
  }

  {
    const rig = await landRig({ forge: "github" });
    rig.forge.patch({ prBody: "Closes the review findings on and the issue number 7" });
    const outcome = await rig.land();
    assert(
      outcome.issueClose === "closed-by-landing" && rig.forge.read().issueState === "CLOSED",
      "a hand-finished prose closing reference backstops its issue",
    );
  }

  {
    const rig = await landRig({ forge: "github" });
    rig.forge.patch({
      prBody: "hand-written body without a closing reference",
      row: { title: "work-lean #7: fix: the work" },
    });
    const outcome = await rig.land();
    assert(
      outcome.issueClose === "closed-by-landing" && rig.forge.read().issueState === "CLOSED",
      "a hand-finished lean title backstops a body with no closing reference",
    );
  }

  {
    const rig = await landRig({ forge: "github" });
    const body = "<!-- replay-marker -->\nclosed by the landing";
    rig.forge.patch({ comments: [body] });
    const deps = landDeps(true);
    await rig.within(async () => {
      await deps.closeIssue(rig.repoRoot, ISSUE, body);
    });
    const state = rig.forge.read();
    assert(
      state.comments.length === 1 && state.issueState === "CLOSED",
      "a marker already on the forge suppresses the comment but not the close",
    );
  }

  {
    const posted: string[] = [];
    const undo = setLeanCommentPoster(async (_issue, body) => {
      posted.push(body);
    });
    try {
      const rig = await landRig({ forge: "github" });
      rig.forge.patch({ issueCloseFails: true });
      const first = await rig.land();
      assert(first.issueClose === "close-failed" && posted.length === 1, "the custom poster receives the first marked close comment");
      rig.forge.patch({ issueCloseFails: false });
      const second = await rig.land();
      assert(
        second.issueClose === "closed-by-landing" &&
          posted.length === 1 &&
          posted[0]?.includes("PR #42") === true &&
          rig.forge.read().issueState === "CLOSED",
        "a replay uses the custom poster's dedupe marker and only retries the close",
      );
    } finally {
      undo();
    }
  }
} finally {
  cleanupRigs();
  cleanupRoots();
}

process.exit(failures());
