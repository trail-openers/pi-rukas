#!/usr/bin/env bun
/**
 * test-lean-direct-fresh-worktree — a FRESH direct-first run provisions its own worktree.
 *
 * The defect these rows pin: `directOutcome` asked for `.worktrees/lean-<issue>` and threw when it was
 * not there, but the ONLY creator of that path is `ensureSpecifyWorktreeWithProvision`, wired for
 * `specify`, `challenge` and `repair`. The machine routes `ready + ok` to `direct` past all three, so a
 * run that had never visited `specify` had no tree, and the step handed back at exit 10 before a
 * developer child was ever dispatched. Every #2676 row that existed pre-seeded the tree
 * (`lib/lean-direct-on-arm.ts` runs `git worktree add` before driving), so none of them reached the real
 * start path.
 *
 * The rows, and the claim each can only make here:
 *
 *   (1) a FRESH run whose record holds no tree DISPATCHES a child and delivers, with the tree the step
 *       made itself — the step's own `directHead`, and a tree `assertSpecifyWorktreeOwned` accepts at
 *       that head;
 *   (2) a FRESH run whose direct attempt kept NOTHING falls through to `specify`, and the production
 *       `specify` step runs on the tree the direct step created, committing its frozen test on the run's
 *       branch above the base;
 *   (3a) a leftover tree the run owns is reset to the base and used, not refused;
 *   (3b) a path at the worktree's location that is not this repository's worktree is refused as
 *       infrastructure — the step never resets a tree it does not own;
 *   (4) the DELIVERED path from a fresh tree reaches `review` with `directHead` recorded, and `publish` —
 *       the step that reads the same tree — finds it clean, on the run's branch, at exactly that head.
 *
 * (1) and (2) run the `direct` step over the fixture's recording dispatch; (2) runs the production
 * `specify` too. The leaf row, in `test-lean-direct-fresh-worktree-leaf.ts`, goes through the
 * PRODUCTION `directDeps` — real `ensureSpecifyWorktreeWithProvision`, real `provisionWorktree` over a
 * real scratch repo — so nothing above the spawn seam is a fixture's invention.
 */
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { listTree, spawnGit } from "./lib/lean-direct-git.ts";
import {
  FRESH_FROZEN_REL,
  FRESH_IMPLEMENTED,
  FRESH_PR_URL,
  runForeignTreeCase,
  runFreshCase,
  rowOf,
  stepsOf,
} from "./lib/lean-direct-fresh.ts";
import { withEnv } from "./lib/env-scope.ts";

/** The switch these rows run under: the mode is on, the roster off so no project tier decides. */
const ON: Record<string, string | undefined> = {
  PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
  PI_ENSEMBLE_LEAN_DIRECT_PAIR: "0",
  PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
};

const { assert, failures } = makeAssert();

// ── (1) a fresh run with NO pre-existing tree dispatches a child and delivers.
{
  const c = await withEnv(ON, () =>
    runFreshCase({ turns: [{ writes: { "src/retry.ts": FRESH_IMPLEMENTED } }] }),
  );
  try {
    assert(
      c.result.run.steps.some((s) => s.state === "ready" && s.outcome?.kind === "ok"),
      "(1) the run got a green ready, so it really was routed onward",
    );
    assert(
      c.prompts.length === 1,
      `(1) the direct step dispatched a developer child (${String(c.prompts.length)} dispatches)`,
    );
    assert(
      c.prompts[0] !== undefined && c.prompts[0].includes("retries a transient failure twice"),
      "(1) the child was asked about the issue's criterion, so the dispatch is the direct seat's",
    );
    assert(c.cwds[0] === c.wt, `(1) the child ran in the run's worktree (got ${String(c.cwds[0])})`);
    assert(existsSync(c.wt), "(1) the tree exists when the visit ends, and the fixture never made it");
    const direct = rowOf(c, "direct");
    assert(
      direct?.outcome?.kind === "delivered",
      `(1) a fresh run's direct attempt DELIVERS rather than crashing (${String(direct?.outcome?.kind)}: ${String(direct?.outcome?.reason)})`,
    );
    assert(
      /^[0-9a-f]{40}$/.test(String(direct?.outcome?.directHead ?? "")),
      "(1) the row names the commit the step's fold made",
    );
    assert(
      direct?.outcome?.directHead === c.head,
      "(1) the delivered head is the commit the branch actually holds",
    );
    assert(
      direct?.outcome?.directHead !== c.baseSha,
      "(1) a delivered head is a commit ABOVE the base, not the base itself",
    );
    await c
      .owned(c.head)
      .then(
        () => assert(true, "(1) the tree the step created is one the run owns at its head"),
        (err: unknown) =>
          assert(false, `(1) ownership of the step's own tree: ${(err as Error).message}`),
      );
    const tree = await listTree(c.wt);
    assert(
      tree.includes("src/retry.ts"),
      "(1) the fold kept the child's source file on the delivered head",
    );
    assert(
      tree.includes(FRESH_FROZEN_REL) === false,
      "(1) the delivered head carries no test file",
    );
    assert(
      stepsOf(c).includes("specify") === false,
      "(1) a delivered head never went through specify, so the tree cannot have come from there",
    );
    console.log("  ✓ (1) a fresh run with no tree provisions one, dispatches, and delivers");
  } finally {
    c.dispose();
  }
}

// ── (2) a fresh run whose attempt kept NOTHING falls through to the PRODUCTION specify, which runs on
// the tree the direct step created and freezes its test on the run's branch.
{
  const c = await withEnv(ON, () =>
    runFreshCase({
      turns: [{ writes: {} }, { frozen: true, submit: true }],
      realSpecify: true,
    }),
  );
  try {
    const walked = stepsOf(c);
    assert(
      walked.includes("specify") && walked.indexOf("direct") < walked.indexOf("specify"),
      `(2) the dispatched step sequence goes ready -> direct -> specify (${walked.join(", ")})`,
    );
    assert(
      walked.indexOf("build") > walked.indexOf("specify"),
      `(2) the spec route carried the run on to a build (${walked.join(", ")})`,
    );
    const direct = rowOf(c, "direct");
    assert(
      direct?.outcome?.kind === "fell-through",
      `(2) an attempt that kept nothing falls through (${String(direct?.outcome?.kind)}: ${String(direct?.outcome?.reason)})`,
    );
    assert(
      c.prompts.filter((p) => p !== "").length === 2,
      `(2) one direct child and one specify child (${String(c.prompts.length)} dispatches)`,
    );
    assert(
      c.cwds.every((w) => w === c.wt),
      "(2) both seats ran in the SAME tree, the one the direct step created",
    );
    const specify = rowOf(c, "specify");
    assert(
      specify?.outcome?.kind === "ok",
      `(2) the production specify step froze on the tree direct created (${String(specify?.outcome?.kind)}: ${String(specify?.outcome?.reason ?? JSON.stringify(specify?.outcome?.failedRules ?? ""))})`,
    );
    assert(
      Object.keys(specify?.outcome?.frozen ?? {}).includes(FRESH_FROZEN_REL),
      "(2) the frozen map names the file the specify child wrote",
    );
    // The frozen commit sits on the run's branch above the base, which is what the direct step's
    // provisioning must leave behind: a tree at the base, on the branch, and clean.
    const commits = spawnGit(
      c.repoRoot,
      "log",
      "--format=%H",
      `${c.baseSha}..${c.branch}`,
      "--",
      FRESH_FROZEN_REL,
    );
    assert(commits !== "", "(2) the frozen test is a commit on the run's branch above the base");
    const dirty = spawnGit(c.wt, "status", "--porcelain", "--untracked-files=all");
    assert(dirty === "", `(2) the tree is clean after the freeze (${JSON.stringify(dirty)})`);
    await c.owned(c.head).then(
      () => assert(true, "(2) specify accepted the tree the direct step made"),
      (err: unknown) =>
        assert(false, `(2) specify's ownership of the direct step's tree: ${(err as Error).message}`),
    );
    console.log("  ✓ (2) an empty attempt falls through and specify runs on the tree direct made");
  } finally {
    c.dispose();
  }
}

// ── (3a) a leftover tree the run owns is reset to the base and used.
//
// The shape is a run that made its tree, delivered, and is driven a second time with the last visit's
// undecided row dropped — a re-entry into `direct` over a tree that already sits ABOVE the base. The
// provisioning must put that tree back at the base (`allowAheadOfBase` is what lets the step adopt it in
// the first place) rather than fold on top of the previous visit's commit.
{
  const made = await withEnv(ON, () =>
    runFreshCase({ turns: [{ writes: { "src/retry.ts": FRESH_IMPLEMENTED } }] }),
  );
  let again;
  try {
    again = await withEnv(ON, () =>
      runFreshCase({
        // A second visit over the record the first left, RE-ENTERING `direct`: the drive is handed the
        // bytes a visit that died inside the step left (its own undecided write-ahead row on top of the
        // prefix, the snapshot rewound to the step's entry edge, no stamped result), and the tree on disk
        // is the first visit's delivered head — above the base, on the run's branch, owned.
        resumeFrom: made,
        crashedIn: "direct",
        scripted: {
          ready: { kind: "ok" },
          publish: { kind: "ok", prUrl: "https://forge.invalid/o/r/pull/9" },
          review: { kind: "done", reason: "reviewed" },
          ci: { kind: "green" },
          land: { kind: "merged" },
        },
        turns: [{ writes: { "src/backoff.ts": "export const backoff = 2;\n" } }],
      }),
    );
    const first = rowOf(made, "direct");
    const second = rowOf(again, "direct");
    assert(first?.outcome?.kind === "delivered", "(3a) the visit that made the tree delivered");
    assert(
      again.prompts.length === 1,
      `(3a) the re-entry dispatched its own child on the leftover tree (${String(again.prompts.length)})`,
    );
    assert(
      second?.outcome?.kind === "delivered",
      `(3a) a leftover tree is provisioned, not a crash (${String(second?.outcome?.kind)}: ${String(second?.outcome?.reason)})`,
    );
    assert(
      again.head !== first?.outcome?.directHead,
      "(3a) the re-entry's fold made its own commit over the reset base",
    );
    const tree = await listTree(again.wt);
    // The reset's evidence is the HEAD's content, stated in the terms the fold actually works in: the
    // leftover visit MODIFIED `src/retry.ts` (the base already carries that path), so the reset must put
    // the base's bytes back, and this visit's NEW file must be the only addition on top of the base.
    const firstImpl = spawnGit(made.wt, "show", `${String(first?.outcome?.directHead)}:src/retry.ts`);
    const atHead = spawnGit(again.wt, "show", `${String(again.head)}:src/retry.ts`);
    assert(
      tree.includes("src/backoff.ts") &&
        atHead === spawnGit(again.repoRoot, "show", `${again.baseSha}:src/retry.ts`) &&
        firstImpl !== atHead,
      `(3a) the leftover visit's edit was reset away and only this visit's work is on the head (${JSON.stringify(atHead)} vs ${JSON.stringify(firstImpl)})`,
    );
    await again.owned(again.head).then(
      () => assert(true, "(3a) the leftover tree is still the run's own at its new head"),
      (err: unknown) => assert(false, `(3a) ownership after the re-entry: ${(err as Error).message}`),
    );
    console.log("  ✓ (3a) a leftover tree the run owns is reset and used, not refused");
  } finally {
    again?.dispose();
    made.dispose();
  }
}

// ── (3b) a path at the worktree's location that is not this repository's worktree is refused as
// infrastructure, and the bytes there are left alone. A missing tree is created; a FOREIGN tree is
// never reset.
{
  const foreign = await runForeignTreeCase();
  try {
    assert(
      foreign.outcome?.kind === "error" &&
        /not a worktree of this repository|refusing to reset/.test(foreign.reason),
      `(3b) a foreign tree is refused as infrastructure (${String(foreign.outcome?.kind)}: ${foreign.reason.slice(0, 160)})`,
    );
    assert(
      existsSync(path.join(foreign.wt, "keep-me.txt")),
      "(3b) the refused tree's bytes were left alone — no reset ran on a tree the step does not own",
    );
    assert(
      foreign.dispatched === 0,
      `(3b) the refusal came before any child was paid for (${String(foreign.dispatched)} dispatches)`,
    );
    console.log("  ✓ (3b) a foreign directory at the worktree path is refused, never reset");
  } finally {
    foreign.dispose();
  }
}

// ── (4) the delivered path from a fresh tree reaches review, and publish reads the same tree.
{
  const c = await withEnv(ON, () =>
    runFreshCase({ turns: [{ writes: { "src/retry.ts": FRESH_IMPLEMENTED } }] }),
  );
  try {
    const direct = rowOf(c, "direct");
    assert(direct?.outcome?.kind === "delivered", "(4) the fresh attempt delivered");
    assert(
      c.result.run.steps.some((s) => s.state === "review" && s.outcome?.kind === "done"),
      "(4) the next step was review, and it ran",
    );
    // Publish's claim is the head it put on origin and put in the PR, read off the RECORD the step
    // wrote. The stub forge answers a `prList` with one open row on the run's branch, which is what puts
    // the step on its REUSE arm — it updates the PR the forge already reports instead of opening a
    // second — so the assertion is what publish RECORDED, not whether it called `prCreate`.
    const published = c.result.run.steps
      .filter((s) => s.state === "publish")
      .pop()?.outcome;
    assert(
      typeof direct?.outcome?.directHead === "string" &&
        published?.publishedHead === direct?.outcome?.directHead,
      `(4) publish pushed the head the direct step recorded (${String(published?.publishedHead)} vs ${String(direct?.outcome?.directHead)})`,
    );
    assert(
      published?.prUrl === FRESH_PR_URL,
      `(4) publish carried the run's PR (${String(published?.prUrl)})`,
    );
    assert(
      c.result.run.counters.draft === true,
      "(4) a head no gate judged still ships as a draft",
    );
    const on = spawnGit(c.wt, "symbolic-ref", "--short", "-q", "HEAD");
    assert(on === c.branch, `(4) publish found the tree on the run's branch (got ${on})`);
    const dirty = spawnGit(c.wt, "status", "--porcelain", "--untracked-files=all");
    assert(dirty === "", `(4) publish found the tree clean (${JSON.stringify(dirty)})`);
    const head = spawnGit(c.wt, "rev-parse", "HEAD");
    assert(head === direct?.outcome?.directHead, "(4) and at the delivered head");
    console.log("  ✓ (4) the delivered path from a fresh tree reaches review with its head recorded");
  } finally {
    c.dispose();
  }
}

console.log(failures() === 0 ? "All fresh direct-worktree checks passed." : "FAILURES");
process.exit(failures());
