#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
/**
 * #2929 AC1/AC5 — the salvage reference is an ACCEPTED adoption input, through real git.
 *
 * A stopped run leaves its work on `refs/pi-rukas/stop-salvage/issue-<N>/<tree>/<sha>` (the stop
 * teardown) — bytes that exist in the object store on no branch. The adoption input is a rev, so
 * the ref the handoff names is exactly what a host pastes back, and an adoption that refused it
 * would leave the one salvageable head unadoptable.
 *
 * AC4 is checked at the same seam as it is checked in production: the entry precheck over the
 * clone's own object store, with real git as its only dependency. Each row states the refusal it
 * demands and reads the refusal it got.
 *
 *   (1) a stop-salvage ref whose commit descends from the base: accepted, and the resolved head is
 *       the 40-hex oid the ref points at — the record is seeded with a sha, never a ref name;
 *   (2) an ordinary local branch name: accepted the same way;
 *   (3) a ref that points outside history — a commit on no ancestry from base: refused as the
 *       non-descendant it is;
 *   (4) a ref the clone does not hold: refused as an unknown head, with the ref named;
 *   (5) a rev that resolves to something that is NOT a commit (a blob's oid): refused;
 *   (6) the same refs after the tree was removed — the ref alone still resolves, because the ref
 *       IS the salvage, and adoption still works from it.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adoptPrecheck } from "../src/lean/adopt.ts";
import type { AdoptCheckDeps } from "../src/lean/adopt.ts";
import { writeStopSalvageRef } from "../src/worktree-salvage.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const SELF = "test-lean-adopt-salvage-ref.ts";
const check = (cond: boolean, msg: string): void => assert(cond, `${SELF}: ${msg}`);

const scratch = mkdtempSync(join(tmpdir(), "lean-adopt-salvage-"));
const repo = join(scratch, "repo");
mkdirSync(repo, { recursive: true });

function git(args: string[], cwd = repo): string {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...gitTestEnv(),
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@t",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@t",
    },
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${(r.stderr ?? "").trim()}`);
  return (r.stdout ?? "").trim();
}

// The production deps: the check's reads are real git in this clone.
const deps: AdoptCheckDeps = {
  exists: async (rev) =>
    spawnSync("git", ["cat-file", "-e", "--end-of-options", `${rev}^{commit}`], {
      cwd: repo,
      env: gitTestEnv(),
    }).status === 0,
  resolveRev: async (rev) => {
    const r = spawnSync("git", ["rev-parse", "--verify", "--end-of-options", `${rev}^{commit}`], {
      cwd: repo,
      encoding: "utf8",
      env: gitTestEnv(),
    });
    return r.status === 0 ? r.stdout.trim() : "";
  },
  descends: async (ancestor, descendant) => {
    const r = spawnSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], {
      cwd: repo,
      env: gitTestEnv(),
    });
    if (r.status === 0) return true;
    if (r.status === 1) return false;
    throw new Error(`merge-base could not answer: ${r.stderr}`);
  },
  touched: async (base, head) =>
    git(["diff", "--name-only", "-z", `${base}...${head}`])
      .split("\0")
      .filter((s) => s !== ""),
  dirty: async () => git(["status", "--porcelain", "--untracked-files=all"]),
};

try {
  git(["init", "-q", "-b", "main"]);
  writeFileSync(join(repo, "a.ts"), "export const a = 1;\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "base"]);
  const baseSha = git(["rev-parse", "HEAD"]);

  // The salvaged commits: two commits on no branch, kept the way the stop teardown keeps them.
  writeFileSync(join(repo, "a.ts"), "export const a = 2;\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "adopted work"]);
  const work1 = git(["rev-parse", "HEAD"]);
  writeFileSync(join(repo, "b.ts"), "export const b = 1;\n");
  git(["add", "-A"]);
  git(["commit", "-q", "-m", "more work"]);
  const workHead = git(["rev-parse", "HEAD"]);
  // Rewind the branch so the work lives on no branch at all, then write the stop-salvage ref the
  // way the teardown writes it, and remove the tree that held the bytes.
  git(["update-ref", "-d", "refs/heads/main"]);
  git(["update-ref", "refs/heads/main", baseSha]);
  const ref = await writeStopSalvageRef(
    async (_cmd, o) => {
      const argv = (o?.argv ?? []) as string[];
      const r = spawnSync("git", argv, { cwd: repo, encoding: "utf8", env: gitTestEnv() });
      if (r.status !== 0) throw new Error(`git ${argv.join(" ")}: ${r.stderr}`);
      return { stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    },
    repo,
    9,
    "issue-9-default",
    workHead,
  );
  check(
    ref === `refs/pi-rukas/stop-salvage/issue-9/issue-9-default/${workHead}`,
    `(setup) the teardown wrote the ref it names (${ref})`,
  );

  const pre = (rev: string) =>
    adoptPrecheck(
      { repoRoot: repo, issue: 9, baseSha, rev },
      {
        ...deps,
        // The check reads ONE tree's dirt — the run's own worktree — and this fixture's work is held
        // on the ref precisely so no tree needs to exist. A tree the clone does not hold holds no
        // dirt; the rows that stage dirt pass their own `dirty` seam.
        dirty: async () => "",
      },
    );

  // (1) The salvage ref is accepted, and the head that reaches the record is the RESOLVED oid.
  {
    const r = await pre(ref);
    check(
      r.ok === true,
      `(1) the stop-salvage ref is accepted as an adoption input (${JSON.stringify(r).slice(0, 200)})`,
    );
    check(
      r.ok && r.head === workHead,
      `(1) the accepted head is the 40-hex oid the ref points at, not the ref (${r.ok ? r.head : "?"})`,
    );
  }

  // (2) An ordinary branch is accepted the same way. The branch name is data here, so it is
  // refused when it is not a commit — the rev, not the word, decides.
  {
    git(["switch", "-qc", "adopt-me"]);
    const branch = "adopt-me";
    const branchHead = git(["rev-parse", "HEAD"]);
    const r = await pre(branch);
    check(
      r.ok === true && r.head === branchHead,
      `(2) a local branch name is accepted and resolved (${JSON.stringify(r).slice(0, 160)})`,
    );
  }

  // (3) A commit off the base's history: the detached side branch a bad rebase leaves.
  {
    git(["checkout", "-q", "--detach", baseSha]);
    writeFileSync(join(repo, "c.ts"), "export const c = 1;\n");
    git(["add", "-A"]);
    git(["commit", "-q", "--allow-empty", "-m", "orphan"]);
    const orphan = git(["rev-parse", "HEAD"]);
    // Make it a true non-descendant: a root commit, unrelated history.
    const root = git(["commit-tree", git(["write-tree"]), "-m", "unrelated"]);
    const r = await pre(root);
    check(
      r.ok === false && r.kind === "not-descendant",
      `(3) a commit that does not descend from base is refused (${JSON.stringify(r).slice(0, 200)})`,
    );
    check(orphan !== "", "(3) the orphan commit exists (sanity)");
  }

  // (4) A ref the clone does not hold.
  {
    const r = await pre(`refs/pi-rukas/stop-salvage/issue-9/nope/${"0".repeat(40)}`);
    check(
      r.ok === false && r.kind === "unknown-head",
      `(4) a ref nothing resolves is refused as an unknown head (${JSON.stringify(r).slice(0, 200)})`,
    );
    check(
      !r.ok && r.message.includes("refs/pi-rukas"),
      `(4) the refusal names the ref the host pasted (${!r.ok ? r.message.slice(0, 160) : ""})`,
    );
  }

  // (5) An oid that names a blob, not a commit.
  {
    const blob = git(["hash-object", "-w", "--stdin"], repo);
    const r = await pre(blob);
    check(
      r.ok === false && r.kind === "unknown-head",
      `(5) an oid that names no COMMIT is refused (${JSON.stringify(r).slice(0, 200)})`,
    );
    void blob;
  }

  // (6) The work's commits held ONLY by the ref, after every tree that ever held them is gone:
  // `gc` would prune them loose, but the ref keeps them reachable — the check still resolves it.
  {
    git(["update-ref", "-d", "refs/heads/adopt-me"]);
    const r = await pre(ref);
    check(
      r.ok === true && r.head === workHead,
      `(6) with no branch and no tree, the ref alone still adopts (${JSON.stringify(r).slice(0, 160)})`,
    );
  }

  // (6b) And a sha typed directly (a host that copied the oid off the handoff) works identically.
  {
    const r = await pre(workHead);
    check(
      r.ok === true && r.head === workHead,
      `(6b) the oid itself adopts the same head (${JSON.stringify(r).slice(0, 160)})`,
    );
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

process.exit(failures.length > 0 ? 1 : 0);
