#!/usr/bin/env bun
/**
 * A detached workstream can be reviewed before handoff consolidates the same
 * tree onto its branch. The tool-path row must then describe the branch tip,
 * not refuse solely because the two commit OIDs differ.
 */

import { spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { adversarialPatchHeadEnabled } from "../src/adversarial-ledger-patch-head.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { committedPatchIdentity } from "../src/review-patch-identity.ts";
import {
  BRANCH,
  commitOnBranch,
  detachedWorktree,
  forgeExec,
  honestBinding,
  setupRepo,
  sh,
  toolArm,
} from "./lib/adversarial-ledger-harness.ts";
import { withEnv } from "./lib/env-scope.ts";
import { LIVE_INPUTS } from "./lib/headless-live-inputs.ts";

process.env.PI_ENSEMBLE_ALLOW_UNREVIEWED_MERGE = "";
process.env.PI_ENSEMBLE_REVIEW_LEDGER_FILE = "";
process.env.PI_ENSEMBLE_FORGE = "github";

let exit = 0;

// The switch is a call-time reader, and only the literal 0 turns it off.
for (const [value, want] of [
  [undefined, true],
  ["", true],
  ["1", true],
  ["false", true],
  ["0", false],
] as const) {
  await withEnv({ PI_ENSEMBLE_ADVERSARIAL_PATCH_HEAD: value }, async () => {
    assert(
      adversarialPatchHeadEnabled() === want,
      `switch truth table: ${JSON.stringify(value)} reads ${String(want)}`,
    );
  });
}
assert(
  HEADLESS_INPUTS.some((entry) => entry.name === "PI_ENSEMBLE_ADVERSARIAL_PATCH_HEAD"),
  "headless inputs: the switch is registered",
);
assert(
  LIVE_INPUTS.some(([name]) => name === "PI_ENSEMBLE_ADVERSARIAL_PATCH_HEAD"),
  "LIVE_INPUTS: the switch default is checked",
);
const configuration = readFileSync(
  path.resolve(import.meta.dirname, "..", "..", "docs", "configuration.md"),
  "utf8",
);
assert(
  configuration.includes("PI_ENSEMBLE_ADVERSARIAL_PATCH_HEAD"),
  "docs/configuration.md: the switch is documented",
);

function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

type Fixture = {
  repo: ReturnType<typeof setupRepo>;
  detached: string;
  oldTip: string;
  tip: string;
};

function fixture(change: "same-tree" | "different-tree"): Fixture {
  const repo = setupRepo();
  const detached = detachedWorktree(repo, repo.tip);
  const oldTip = repo.tip;
  if (change === "same-tree") {
    // An empty consolidation commit creates a new OID with the identical tree
    // and remains a fast-forward for the fixture's plain push.
    sh(repo.dir, "commit", "--allow-empty", "-qm", "Consolidated at handoff");
  } else {
    commitOnBranch(repo.dir, "b.txt", "b\nchanged after review\n", "Consolidated at handoff");
  }
  const tip = sh(repo.dir, "rev-parse", "HEAD");
  sh(repo.dir, "push", "-q", "origin", BRANCH);
  return { repo, detached, oldTip, tip };
}

async function review(f: Fixture) {
  const binding = await honestBinding(f.detached, f.repo.mergeBase, BRANCH);
  return toolArm(f.detached, {
    base: f.repo.mergeBase,
    head: BRANCH,
    binding: binding as never,
  });
}

try {
  // The reported shape: the detached OID and consolidated branch OID differ,
  // but their trees and merge-base patch ids do not.
  {
    const f = fixture("same-tree");
    try {
      assert(f.oldTip !== f.tip, "fixture: consolidation creates a different commit OID");
      const { row, block, reason } = await withEnv(
        { PI_ENSEMBLE_ADVERSARIAL_PATCH_HEAD: undefined },
        () => review(f),
      );
      assert(
        row.passed === true,
        `equivalent detached head: row passes (detail=${JSON.stringify(row.detail)})`,
      );
      assert(
        row.reviewedHead === f.tip,
        "equivalent detached head: reviewedHead is the branch tip",
      );
      assert(row.headSha === f.tip, "equivalent detached head: headSha is the branch tip");
      assert(block === false, `equivalent detached head: real guard allows (${reason})`);
    } finally {
      rmSync(path.dirname(f.repo.dir), { recursive: true, force: true });
    }
  }

  // The switch's off arm keeps the old refusal, including its full SHAs.
  {
    const f = fixture("same-tree");
    try {
      const { row, block, reason } = await withEnv(
        { PI_ENSEMBLE_ADVERSARIAL_PATCH_HEAD: "0" },
        () => review(f),
      );
      const oldDetail = `head-not-current: reviewed ${f.oldTip}, ${BRANCH} is ${f.tip}`;
      assert(
        row.passed === false && row.detail === oldDetail,
        "switch off: old head-not-current detail is byte-identical",
      );
      assert(
        block === true && reason.includes(oldDetail),
        "switch off: guard quotes the old refusal",
      );
    } finally {
      rmSync(path.dirname(f.repo.dir), { recursive: true, force: true });
    }
  }

  // A different merge-base patch id is a stale review, not an equivalent
  // head. The guard must report patch-changed rather than silently passing.
  {
    const f = fixture("different-tree");
    try {
      const { row, block, reason } = await withEnv(
        { PI_ENSEMBLE_ADVERSARIAL_PATCH_HEAD: undefined },
        () => review(f),
      );
      assert(
        row.patchId !== undefined,
        "different patch id: the reviewed row has its old identity",
      );
      assert(
        block === true && reason.includes("adversarial review is stale"),
        `different patch id: guard reports patch-changed (${reason})`,
      );
      assert(
        !reason.includes("head-not-current"),
        "different patch id: patch-changed is separate from head-not-current",
      );
    } finally {
      rmSync(path.dirname(f.repo.dir), { recursive: true, force: true });
    }
  }

  // An explicitly named non-tip head remains a binding refusal even when
  // its tree differs; it is not the detached/branch-tip equivalence case.
  {
    const repo = setupRepo();
    try {
      sh(repo.dir, "checkout", "-q", "-b", "old-tip", repo.mergeBase);
      const older = commitOnBranch(repo.dir, "other.txt", "other\n", "older head");
      sh(repo.dir, "checkout", "-q", BRANCH);
      const detached = detachedWorktree(repo, repo.tip);
      const binding = await honestBinding(detached, repo.mergeBase, older);
      const { row, block, reason } = await withEnv(
        { PI_ENSEMBLE_ADVERSARIAL_PATCH_HEAD: undefined },
        () =>
          toolArm(detached, {
            base: repo.mergeBase,
            head: older,
            binding: binding as never,
          }),
      );
      assert(
        row.passed === false && (row.detail ?? "").startsWith("head-not-current:"),
        "non-tip named head: head-not-current is retained",
      );
      assert(
        block === true && reason.includes("head-not-current"),
        "non-tip named head: guard quotes head-not-current",
      );
    } finally {
      rmSync(path.dirname(repo.dir), { recursive: true, force: true });
    }
  }

  // A stale ref on another remote is not the branch tip the guard fetches.
  // Even a patch-changed comparison must not turn it into a passing row.
  {
    const f = fixture("same-tree");
    try {
      sh(f.repo.dir, "checkout", "-q", "-b", "stale", f.repo.mergeBase);
      const stale = commitOnBranch(f.repo.dir, "stale.txt", "stale\n", "stale head");
      sh(f.repo.dir, "checkout", "-q", BRANCH);
      sh(f.repo.dir, "update-ref", "refs/remotes/upstream/feature/x", stale);
      const head = "upstream/feature/x";
      const binding = await honestBinding(f.detached, f.repo.mergeBase, head);
      const { row, block, reason } = await withEnv(
        { PI_ENSEMBLE_ADVERSARIAL_PATCH_HEAD: undefined },
        () =>
          toolArm(f.detached, {
            base: f.repo.mergeBase,
            head,
            binding: binding as never,
            resolveBranch: true,
          }),
      );
      assert(
        row.passed === false && (row.detail ?? "").startsWith("head-not-current:"),
        `stale non-target remote: row refuses (detail=${JSON.stringify(row.detail)})`,
      );
      assert(
        block === true && reason.includes("head-not-current"),
        `stale non-target remote: guard refuses (${reason})`,
      );
    } finally {
      rmSync(path.dirname(f.repo.dir), { recursive: true, force: true });
    }
  }

  // Equal patch ids are not enough when the named ref is not the guarded tip:
  // an empty-commit descendant has the reviewed tree, while the real tip has
  // a whitespace-only tree change with the same stable patch id.
  for (const remote of ["fork", "origin"] as const) {
    const repo = setupRepo();
    try {
      const detached = detachedWorktree(repo, repo.tip);
      const reviewed = repo.tip;
      commitOnBranch(repo.dir, "a.txt", "a \n", "Consolidated at handoff");
      const tip = sh(repo.dir, "rev-parse", "HEAD");
      sh(repo.dir, "push", "-q", "origin", BRANCH);
      sh(repo.dir, "checkout", "-q", "-b", "equivalent", reviewed);
      sh(repo.dir, "commit", "--allow-empty", "-qm", "equivalent empty commit");
      const equivalent = sh(repo.dir, "rev-parse", "HEAD");
      sh(repo.dir, "checkout", "-q", BRANCH);
      sh(repo.dir, "update-ref", `refs/remotes/${remote}/feature/x`, equivalent);
      const execFn = forgeExec(repo.dir, { comments: [] });
      const reviewedIdentity = await committedPatchIdentity(
        execFn,
        repo.dir,
        reviewed,
        "origin/main",
      );
      const tipIdentity = await committedPatchIdentity(execFn, repo.dir, tip, "origin/main");
      assert(
        reviewedIdentity.ok &&
          tipIdentity.ok &&
          reviewedIdentity.patchId === tipIdentity.patchId,
        "same-patch/different-tree fixture: stable patch ids match",
      );
      const head = `${remote}/feature/x`;
      const binding = await honestBinding(detached, repo.mergeBase, head);
      const { row, block, reason } = await withEnv(
        { PI_ENSEMBLE_ADVERSARIAL_PATCH_HEAD: undefined },
        () =>
          toolArm(detached, {
            base: repo.mergeBase,
            head,
            binding: binding as never,
            headOid: tip,
            resolveBranch: true,
          }),
      );
      assert(
        row.passed === false && (row.detail ?? "").startsWith("head-not-current:"),
        `non-tip equivalent commit: row refuses (${JSON.stringify(row.detail)})`,
      );
      assert(
        block === true && reason.includes("head-not-current"),
        `non-tip equivalent commit: guard refuses (${reason})`,
      );
    } finally {
      rmSync(path.dirname(repo.dir), { recursive: true, force: true });
    }
  }

  // The real loop path, with its range-diff seam supplying a non-empty diff.
  {
    const script = path.resolve(import.meta.dirname, "lib", "arms", "detached-head-loop.ts");
    const result = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      timeout: 180_000,
      env: { ...process.env, PI_ENSEMBLE_REVIEW_LEDGER_FILE: "" },
    });
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    assert(
      result.status === 0,
      `adversarial_loop detached-head arm exits 0${result.status === 0 ? "" : `\n${output}`}`,
    );
  }
} finally {
  // Each arm owns and removes its temporary clone.
}

console.log(`\nexit ${exit}`);
process.exit(exit);
