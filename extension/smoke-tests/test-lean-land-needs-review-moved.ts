#!/usr/bin/env bun
/**
 * lean/land — a run merges only a head its own review completed on (#2795): a review that threw, a head
 * that moved, a resume at `land`, a run with no grant and a draft write the forge refuses.
 */
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import { reviewOutcome } from "../src/lean/review.ts";
import { saveRun } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs, landRig, walk } from "./lib/lean-land-review-rig.ts";
import {
  BRANCH,
  blockingFinding,
  carriedLensRound,
  cleanupRoots,
  depsWith,
  fixerThatCommits,
  git,
  lensRoundWith,
  result,
} from "./lib/lean-review-fixtures.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { type Review, stopped, clean, merges, assertHeld } from "./lib/lean-land-needs-review-rig.ts";

const { assert, failures } = makeAssert();

// ── a review that throws never reached `land`, and still does not ──────────
const throwing: [string, Review][] = [
  ["errored", (ctx) => reviewOutcome(ctx, depsWith({ lens: () => Promise.reject(new Error("no")) }))],
  [
    "incomplete lens round",
    (ctx) => reviewOutcome(ctx, depsWith({ lens: async () => lensRoundWith("REVIEW_INCOMPLETE", []) })),
  ],
  [
    "unreadable verdict",
    (ctx) =>
      reviewOutcome(ctx, depsWith({ adversarial: async () => result({ loopOutcome: "infra-failure" }) })),
  ],
  [
    "carried blocking row",
    (ctx) =>
      reviewOutcome(
        ctx,
        depsWith({
          lens: async (a) =>
            a.wave === "fix"
              ? carriedLensRound(a, [blockingFinding()])
              : lensRoundWith("ISSUES_FOUND", [blockingFinding()]),
          dispatch: fixerThatCommits("carried"),
        }),
      ),
  ],
];
for (const [name, review] of throwing) {
  const rig = await landRig({ forge: "github", review });
  const r = await rig.drive();
  assert(
    !merges(rig) && r.state === "handed-back" && !r.run.steps.some((s) => s.state === "land"),
    `${name}: handed back before land (${walk(r.run)})`,
  );
}

// ── a head that moved between the review and the landing ───────────────────
{
  // A red CI buys a fix round: its head is verified and green, and no review read it.
  const rig = await landRig({ forge: "github", review: clean });
  let asked = 0;
  rig.handlers.ci = async () => ({ kind: asked++ === 0 ? "red" : "green", reason: "scripted" });
  let built = 0;
  rig.handlers.build = async () => {
    if (++built === 2) {
      put(rig.wt, "ci-fix.ts", "export const x = 1;\n");
      git(rig.wt, "add", "-A");
      git(rig.wt, "commit", "-q", "-m", "fix: ci");
    }
    return { kind: "ok" };
  };
  assertHeld(assert, "moved by a CI fix round", rig, await rig.drive(), /review judged [0-9a-f]{12}, not/);
}
{
  // Somebody else's push after CI: the PR's head is not the judged one.
  const rig = await landRig({ forge: "github", review: clean });
  rig.handlers.ci = async () => {
    put(rig.wt, "stranger.ts", "export const x = 1;\n");
    git(rig.wt, "add", "-A");
    git(rig.wt, "commit", "-q", "-m", "feat: a stranger");
    git(rig.wt, "push", "-q", "origin", `refs/heads/${BRANCH}`);
    return { kind: "green", reason: "scripted" };
  };
  const r = await rig.drive();
  assert(!merges(rig) && r.state === "handed-back", `moved by a push: nothing merged (${walk(r.run)})`);
}

// ── resumed at `land`: the rule is asked of the loaded record ──────────────
for (const [name, review, lands] of [
  ["complete", clean, true],
  ["stopped", stopped, false],
] as [string, Review, boolean][]) {
  const rig = await landRig({ forge: "github", review });
  // The process dies inside `land`: the write-ahead is the last thing on disk.
  rig.handlers.land = () => {
    throw Object.assign(new Error("killed"), { killed: true });
  };
  await rig.drive();
  const run = rig.stored();
  const { result: _stamp, ...rest } = run;
  saveRun(rig.repoRoot, {
    ...rest,
    state: "land",
    steps: run.steps.map((s) =>
      s.state === "land" ? { key: s.key, state: s.state, startedAt: s.startedAt } : s,
    ),
  });
  delete rig.handlers.land;
  const r = await rig.drive();
  const counted = r.run.steps.filter((s) => s.state === "review").length;
  assert(counted === 1, `resume, ${name}: the review is not run again (${walk(r.run)})`);
  if (lands) assert(merges(rig) && r.state === "landed", `resume, ${name}: lands (${r.run.result?.reason})`);
  else assertHeld(assert, `resume, ${name}`, rig, r, /review stopped/);
}

// ── no grant: nothing was going to merge, and the PR is left as it was ─────
{
  const rig = await landRig({ forge: "github", review: stopped, autoMerge: false });
  const r = await rig.drive();
  const doc = leanIssueResult(r.run, r.code);
  assert(
    !merges(rig) && !rig.forge.read().draft && doc.cap === "review-incomplete",
    `no grant, stopped: the ready PR keeps the review-incomplete cap (${String(doc.cap)} ${doc.prState})`,
  );
}

// ── a draft write the forge refuses never turns into a merge ───────────────
{
  const rig = await landRig({ forge: "github", review: stopped });
  rig.forge.patch({ draftFails: true });
  const r = await rig.drive();
  const doc = leanIssueResult(r.run, r.code);
  assert(
    !merges(rig) && doc.prState === "ready" && doc.cap === "review-incomplete",
    `draft refused: nothing merged, the host is told review-incomplete (${doc.prState} ${String(doc.cap)})`,
  );
  assert(
    /could not be put back to draft/.test(doc.failure?.message ?? ""),
    `draft refused: the record says so (${doc.failure?.message})`,
  );
}

cleanupRigs();
cleanupRoots();
process.exit(failures());
