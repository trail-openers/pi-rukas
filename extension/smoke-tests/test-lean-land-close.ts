#!/usr/bin/env bun
/** lean landing closes an issue only after the merge read-back. */
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import { setLeanCommentPoster } from "../src/lean/io.ts";
import { createRun } from "../src/lean/state.ts";
import { buildOutcome } from "../src/lean/state-outcome.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs, landRig } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const MERGE_COMMIT = "d".repeat(40);
const { assert, failures } = makeAssert();

for (const forge of ["github", "gitlab"] as const) {
  const opened = await landRig({ forge });
  const head = git(opened.wt, "rev-parse", "HEAD");
  assert(head !== MERGE_COMMIT, `${forge}: the fixture has distinct source and merge commits`);
  const outcome = await opened.land();
  const f = opened.forge.read();
  assert(
    outcome.kind === "merged" && outcome.issueClose === "closed-by-landing",
    `${forge}: an open issue is closed by landing (${JSON.stringify(outcome)})`,
  );
  assert(f.closed === true, `${forge}: the fake forge reports the issue closed`);
  assert(
    f.comments.some(
      (body) =>
        body.includes("<!-- pi-rukas:land-closed") &&
        body.includes("PR #42") &&
        body.includes(MERGE_COMMIT),
    ),
    `${forge}: the close comment is dedupe-marked and names the PR and merge commit`,
  );

  const closed = await landRig({ forge });
  closed.forge.patch({ closed: true });
  const already = await closed.land();
  const before = closed.forge.read();
  assert(
    already.kind === "merged" && already.issueClose === "closed-by-keyword",
    `${forge}: an already closed issue is not closed again (${JSON.stringify(already)})`,
  );
  assert(
    !before.calls.some((call) => call.includes("issue close")),
    `${forge}: the closed arm makes no second close call`,
  );
}

for (const forge of ["github", "gitlab"] as const) {
  const reused = await landRig({ forge });
  reused.forge.patch({ prBody: "Closes #8" });
  let issueReads = 0;
  let issueCloses = 0;
  const outcome = await reused.land({
    deps: {
      issueState: async () => {
        issueReads++;
        return "OPEN" as const;
      },
      closeIssue: async () => {
        issueCloses++;
      },
    },
  });
  assert(
    outcome.kind === "merged" &&
      outcome.issueClose === "close-failed" &&
      outcome.issueCloseReason?.includes("associated") === true &&
      issueReads === 0 &&
      issueCloses === 0,
    `${forge}: a reused PR for another issue never reads or closes this run's issue (${JSON.stringify(outcome)})`,
  );
}

{
  const handFinished = await landRig({ forge: "github" });
  handFinished.forge.patch({
    prBody: "work-lean: issue #7 is handed back with a hand-written body",
    row: { title: "work-lean #7: fix: the work" },
  });
  const outcome = await handFinished.land();
  assert(
    outcome.kind === "merged" &&
      outcome.issueClose === "closed-by-landing" &&
      handFinished.forge.read().closed === true,
    `a hand-finished PR with a verified lean title is still backstopped (${JSON.stringify(outcome)})`,
  );
}

for (const forge of ["github", "gitlab"] as const) {
  const refused = await landRig({ forge });
  let issueReads = 0;
  let issueCloses = 0;
  const refusal = await refused.land({
    callerMerge: "never",
    deps: {
      issueState: async () => {
        issueReads++;
        return "OPEN" as const;
      },
      closeIssue: async () => {
        issueCloses++;
      },
    },
  });
  assert(
    refusal.kind === "refused" && issueReads === 0 && issueCloses === 0,
    `${forge}: a refused landing never reads or closes the issue (${JSON.stringify(refusal)})`,
  );
}

const failed = await landRig({ forge: "github" });
const failedOutcome = await failed.land({
  deps: {
    issueState: async () => "OPEN" as const,
    closeIssue: async () => {
      throw new Error("close refused");
    },
  },
});
assert(
  failedOutcome.kind === "merged" &&
    failedOutcome.issueClose === "close-failed" &&
    failedOutcome.issueCloseReason?.includes("close refused") &&
    failedOutcome.reason?.startsWith("merged PR #42"),
  `a close failure is disclosed without turning the merge into a refusal (${JSON.stringify(failedOutcome)})`,
);

const unreadable = await landRig({ forge: "github" });
let unreadableCloses = 0;
const unreadableOutcome = await unreadable.land({
  deps: {
    issueState: async () => "OPEN " as never,
    closeIssue: async () => {
      unreadableCloses++;
    },
  },
});
assert(
  unreadableOutcome.kind === "merged" &&
    unreadableOutcome.issueClose === "close-failed" &&
    unreadableCloses === 0,
  `an unreadable issue state never reads as closed (${JSON.stringify(unreadableOutcome)})`,
);

{
  const readFailed = await landRig({ forge: "github" });
  let closes = 0;
  const outcome = await readFailed.land({
    deps: {
      issueState: async () => {
        throw new Error("issue state refused");
      },
      closeIssue: async () => {
        closes++;
      },
    },
  });
  assert(
    outcome.kind === "merged" &&
      outcome.issueClose === "close-failed" &&
      outcome.issueCloseReason?.includes("issue state refused") === true &&
      closes === 0,
    `an unreadable issue read is disclosed without closing or refusing the merge (${JSON.stringify(outcome)})`,
  );
}

{
  const missingCommit = await landRig({ forge: "github" });
  let closes = 0;
  const outcome = await missingCommit.land({
    deps: {
      issueState: async () => "OPEN" as const,
      mergeCommitAfter: async () => undefined,
      closeIssue: async () => {
        closes++;
      },
    },
  });
  assert(
    outcome.kind === "merged" &&
      outcome.issueClose === "close-failed" &&
      outcome.issueCloseReason?.includes("merge commit") === true &&
      closes === 0,
    `a missing merge commit is disclosed instead of naming the source head (${JSON.stringify(outcome)})`,
  );
}

for (const forge of ["github", "gitlab"] as const) {
  const replay = await landRig({ forge });
  replay.forge.patch({ ownComments: true, issueCloseFails: true });
  const first = await replay.land();
  assert(
    first.issueClose === "close-failed" && replay.forge.read().comments.length === 1,
    `${forge}: the first close attempt posts its marked comment once`,
  );
  replay.forge.patch({ merged: false, issueCloseFails: false });
  const second = await replay.land();
  const after = replay.forge.read();
  assert(
    second.issueClose === "closed-by-landing" && after.closed === true && after.comments.length === 1,
    `${forge}: a replay closes without posting the marked comment twice`,
  );
}

{
  const posted: string[] = [];
  const undo = setLeanCommentPoster(async (_issue, body) => {
    posted.push(body);
  });
  try {
    const rig = await landRig({ forge: "github" });
    rig.forge.patch({ ownComments: true, issueCloseFails: true });
    const first = await rig.land();
    assert(
      first.issueClose === "close-failed" && posted.length === 1,
      "the first close attempt uses the lean comment seam once",
    );
    rig.forge.patch({ merged: false, issueCloseFails: false, comments: [...posted] });
    const second = await rig.land();
    assert(
      second.issueClose === "closed-by-landing" &&
        posted.length === 1 &&
        posted[0]?.includes("PR #42") === true &&
        posted[0]?.includes("<!-- pi-rukas:land-closed") === true &&
        rig.forge.read().closed === true,
      "a replay finds the poster's marked comment and does not post it twice",
    );
  } finally {
    undo();
  }
}

const previousChannel = process.env.PI_ENSEMBLE_HANDOFF_CHANNEL;
process.env.PI_ENSEMBLE_HANDOFF_CHANNEL = "host";
try {
  const host = await landRig({ forge: "github" });
  const hostOutcome = await host.land({
    deps: {
      mergeCommitAfter: async () => {
        throw new Error("merge commit unavailable");
      },
    },
  });
  const hostForge = host.forge.read();
  assert(
    hostOutcome.kind === "merged" &&
      hostOutcome.issueClose === "closed-by-landing" &&
      hostForge.closed === true &&
      hostForge.comments.length === 0,
    `the host channel closes without posting a comment (${JSON.stringify(hostOutcome)})`,
  );
} finally {
  if (previousChannel === undefined) delete process.env.PI_ENSEMBLE_HANDOFF_CHANNEL;
  else process.env.PI_ENSEMBLE_HANDOFF_CHANNEL = previousChannel;
}

{
  const rebuilt = buildOutcome(
    { kind: "merged", issueClose: "close-failed", issueCloseReason: "close refused" },
    "land",
  );
  const run = {
    ...createRun({
      issue: 7,
      version: "test",
      models: {},
      baseSha: "a".repeat(40),
      branch: "lean/issue-7",
    }),
    state: "landed" as const,
    steps: [
      {
        key: "7:land:0",
        state: "land" as const,
        startedAt: 1,
        outcome: rebuilt,
      },
    ],
  };
  const projected = leanIssueResult(run, 0, "/tmp");
  assert(
    rebuilt.issueClose === "close-failed" &&
      projected.issueClose === "close-failed" &&
      projected.issueCloseReason === "close refused",
    "the close disclosure survives the durable outcome and the host result projection",
  );
}

cleanupRigs();
cleanupRoots();
process.exit(failures());
