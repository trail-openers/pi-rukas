/**
 * smoke-tests/test-lean-direct-proof-review-guards — the proof review's containment rows.
 *
 * The reviewer child and the commands its reply names run against a scratch tree that shares the run
 * repo's refs and remotes. Whatever moves a ref the review DEPENDS on — the branch, origin's head of
 * it, the worktree's HEAD or `refs/stash` — must end the step as `review incomplete:` naming the ref,
 * never `done`; and a check runs with the child's scrubbed environment, never the driver's.
 *
 * The guard watches only those refs. The base branch is not one of them: the checks are judged at the
 * run's frozen base commit, so a merge to main during the review is noise. Another lane's branch, a
 * tag, a remote-tracking ref or an unrelated remote branch moving inside the (hours-long) bracket is
 * noise from the shared clone too, and the review keeps its verdict (`U*` rows).
 */
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { proofCheckEnv, proveFinding } from "../src/lean-direct-proof-review-checks.ts";
import { withEnv } from "./lib/env-scope.ts";
import { type ProofRow, direct, invariants, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  BRANCH,
  type DispatchSpec,
  cleanupRoots,
  git,
  result,
  stepGitEnv,
} from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

function movedRow(tag: string, r: ProofRow): void {
  invariants(assert, tag, r, { moved: true });
  assert(
    r.outcome?.kind === "error" &&
      /^review incomplete: (the head|a ref of the run repo) moved/.test(r.outcome?.message ?? "") &&
      (r.outcome?.reason ?? "") !== "",
    `(${tag}) a moved ref is incomplete, never done (${r.outcome?.kind}: ${r.outcome?.message ?? r.threw?.message})`,
  );
}

/** A row whose child or check tried to move a ref and could not: the run repo is untouched. */
function heldRow(tag: string, r: ProofRow): void {
  invariants(assert, tag, r);
  assert(
    r.outcome?.kind === "done",
    `(${tag}) nothing moved, so the review completes (${r.outcome?.kind}: ${r.outcome?.message ?? r.threw?.message})`,
  );
}

// (G1a) the child moves the branch inside its scratch: the scratch is a clone, so the run repo's
// branch does not move.
{
  const r = await direct(async (spec: DispatchSpec) => {
    git(spec.cwd as string, "update-ref", `refs/heads/${BRANCH}`, "HEAD~1");
    return result({ role: "developer", text: "REVIEW: DONE" });
  });
  heldRow("G1a child moves a ref in its own clone", r);
}

// (G1b) the child reaches the run repo by path and moves a DEPENDENT ref by it (`refs/stash`): the
// watched set still watches the whole run repo where it counts.
{
  const r = await direct(async (spec: DispatchSpec) => {
    git(path.join(spec.cwd as string, "..", ".."), "update-ref", "refs/stash", "HEAD~1");
    return result({ role: "developer", text: "REVIEW: DONE" });
  });
  movedRow("G1b child moves a dependent ref of the run repo", r);
}

// (U1-U4) a ref the review does not depend on moves during the child's window: the run's own branch,
// head and base stand still, so the review keeps its verdict. The four shapes are the ones a shared
// clone sees: another lane's local branch, a release tag, a remote-tracking ref, an unrelated remote
// branch — and a fetch that moves all four at once.
for (const [tag, move] of [
  ["another lane's branch", (repo: string) => git(repo, "branch", "other-lane", "refs/heads/main")],
  ["a tag", (repo: string) => git(repo, "tag", "v9.9.9", "refs/heads/main")],
  [
    "a remote-tracking ref",
    (repo: string) => git(repo, "update-ref", "refs/remotes/origin/other", "refs/heads/main"),
  ],
  [
    "an unrelated remote branch",
    (repo: string) => {
      const sha = git(repo, "rev-parse", "refs/heads/main");
      git(repo, "push", "-q", "origin", `${sha}:refs/heads/other-lane-remote`);
    },
  ],
  [
    "a fetch's whole set at once",
    (repo: string) => {
      git(repo, "branch", "other-lane", "refs/heads/main");
      git(repo, "tag", "v9.9.9", "refs/heads/main");
      git(repo, "update-ref", "refs/remotes/origin/other", "refs/heads/main");
      const sha = git(repo, "rev-parse", "refs/heads/main");
      git(repo, "push", "-q", "origin", `${sha}:refs/heads/other-lane-remote`);
    },
  ],
] as const) {
  const r = await direct(async (spec: DispatchSpec) => {
    move(path.join(spec.cwd as string, "..", ".."));
    return result({ role: "developer", text: "REVIEW: DONE" });
  });
  invariants(assert, `U ${tag}`, r);
  assert(
    r.outcome?.kind === "done",
    `(U1-4 ${tag}) a ref the run does not depend on does not end the review (${r.outcome?.kind}: ${r.outcome?.message ?? r.threw?.message})`,
  );
}

// (D1) a ref the review depends on moves during the child's window: incomplete, and the message
// NAMES the moved ref. The head's own keys keep their distinct sentence (AC5).
for (const [tag, move, named] of [
  [
    "the run's branch",
    (repo: string) => git(repo, "update-ref", `refs/heads/${BRANCH}`, "HEAD~1"),
    `local refs/heads/${BRANCH}`,
  ],
  [
    "origin's head of the branch",
    (repo: string) => {
      const sha = git(repo, "rev-parse", `refs/heads/${BRANCH}~1`);
      git(repo, "push", "-q", "--force", "origin", `${sha}:refs/heads/${BRANCH}`);
    },
    `origin refs/heads/${BRANCH}`,
  ],
  [
    "the run's remote-tracking ref",
    (repo: string) => git(repo, "update-ref", `refs/remotes/origin/${BRANCH}`, "HEAD~1"),
    `local refs/remotes/origin/${BRANCH}`,
  ],
  [
    "refs/stash",
    (repo: string) => git(repo, "update-ref", "refs/stash", "refs/heads/main"),
    "local refs/stash",
  ],
] as const) {
  const r = await direct(async (spec: DispatchSpec) => {
    move(path.join(spec.cwd as string, "..", ".."));
    return result({ role: "developer", text: "REVIEW: DONE" });
  });
  invariants(assert, `D ${tag}`, r, { moved: true });
  const message = r.outcome?.message ?? "";
  assert(
    r.outcome?.kind === "error" &&
      /^review incomplete: (the head|a ref of the run repo) moved/.test(message) &&
      message.includes(named),
    `(D1 ${tag}) a moved dependent ref is incomplete and names the ref (${r.outcome?.kind}: ${message || r.threw?.message})`,
  );
}

// (D2) a check moves a dependent ref by path: the guard's containment value, kept — only the
// watched set changed, never the reach the check had.
{
  const move = `git -C ../.. update-ref refs/stash refs/heads/${BRANCH}; echo "AssertionError: x"; exit 1\n`;
  const r = await direct(
    reviewer(
      { "proof-checks/m.sh": move },
      "FINDING: LOW | proof-checks/m.sh | sh proof-checks/m.sh | moves the stash\nREVIEW: DONE",
    ),
  );
  movedRow("D2 a check moves refs/stash", r);
  assert(
    (r.outcome?.message ?? "").includes("local refs/stash"),
    `(D2) the moved ref is named (${r.outcome?.message})`,
  );
}

// (D4) a stacked run — the record says the base was read from `origin/feature/stacked`, the
// `--base` shape — does not watch its base either: the checks are judged at the frozen base commit,
// so moving the stacked base or `main` is noise and the review keeps its verdict.
{
  const stackedMove = async (ref: string): Promise<ProofRow> =>
    direct(
      async (spec: DispatchSpec) => {
        git(path.join(spec.cwd as string, "..", ".."), "update-ref", ref, "HEAD~1");
        return result({ role: "developer", text: "REVIEW: DONE" });
      },
      {},
      (repoRoot) => {
        // The base branch exists locally and on origin, as a stacked run's would.
        git(repoRoot, "branch", "feature/stacked", "refs/heads/main");
        git(repoRoot, "push", "-q", "origin", "feature/stacked");
        git(repoRoot, "fetch", "-q", "origin", "feature/stacked");
      },
      (ctx) => {
        ctx.run.baseRef = "origin/feature/stacked";
      },
    );
  const movedBase = await stackedMove("refs/heads/feature/stacked");
  invariants(assert, "D4 stacked base", movedBase);
  assert(
    movedBase.outcome?.kind === "done",
    `(D4) moving the stacked base does not end the review (${movedBase.outcome?.kind}: ${movedBase.outcome?.message ?? movedBase.threw?.message})`,
  );
  const movedMain = await stackedMove("refs/heads/main");
  assert(
    movedMain.outcome?.kind === "done",
    `(D4) main moves while the base is another branch: the review keeps its verdict (${movedMain.outcome?.kind}: ${movedMain.outcome?.message ?? movedMain.threw?.message})`,
  );
}

// (D3) the run's worktree HEAD moves during the child while every branch ref stands still: the
// head's own sentence, distinct from a moved dependent ref (AC5). The tree is first detached from
// its branch (a byte-identical no-op for the snapshot — the branch itself is untouched), so a drift
// commit moves `worktree HEAD`, the snapshot's live read, and nothing else.
{
  const r = await direct(async (spec: DispatchSpec) => {
    const wt = path.join(spec.cwd as string, "..", "lean-7");
    const head = git(wt, "rev-parse", "HEAD");
    git(wt, "update-ref", "--no-deref", "HEAD", head);
    git(wt, "commit", "-q", "--allow-empty", "-m", "drift");
    return result({ role: "developer", text: "REVIEW: DONE" });
  });
  invariants(assert, "D3 worktree HEAD", r, { moved: true });
  const message = r.outcome?.message ?? "";
  assert(
    r.outcome?.kind === "error" &&
      /^review incomplete: the head moved \(worktree HEAD /.test(message) &&
      !/a ref of the run repo moved/.test(message),
    `(D3) a moved worktree HEAD keeps the head's own message (${r.outcome?.kind}: ${message || r.threw?.message})`,
  );
}

// (G2a) a check pushes to `origin`: the scratch clone has no remote, so nothing moves.
{
  const push = `git push -q -f origin HEAD~2:refs/heads/${BRANCH} 2>/dev/null; echo "AssertionError: x"; exit 1\n`;
  const r = await direct(
    reviewer(
      { "proof-checks/p.sh": push },
      "FINDING: LOW | proof-checks/p.sh | sh proof-checks/p.sh | pushes\nREVIEW: DONE",
    ),
  );
  heldRow("G2a a check pushes to origin", r);
}

// (G2b) a check pushes to the origin by its URL: every git transport is refused in a check's env.
{
  const push = `git push -q -f "$(git -C ../.. remote get-url origin)" HEAD~2:refs/heads/${BRANCH} 2>/dev/null; echo "AssertionError: x"; exit 1\n`;
  const r = await direct(
    reviewer(
      { "proof-checks/p.sh": push },
      "FINDING: LOW | proof-checks/p.sh | sh proof-checks/p.sh | pushes\nREVIEW: DONE",
    ),
  );
  heldRow("G2b a check pushes to origin's URL", r);
}

// (G2c) a check makes a repository of its own and pushes to it, as the repo's fixtures do. That runs when
// every remote of the project is on another host, and a path among them keeps the transport refused.
for (const [tag, remotes, proven] of [
  [
    "elsewhere",
    "origin\thttps://github.com/o/r.git (fetch)\norigin\tgit@github.com:o/r.git (push)\n",
    1,
  ],
  [
    "a path among them",
    "origin\thttps://github.com/o/r.git (fetch)\nlocal\t/srv/r.git (fetch)\n",
    0,
  ],
  ["a file URL", "origin\tfile:///srv/r.git (fetch)\n", 0],
  ["a relative path with a colon", "origin\t./a:b/r.git (fetch)\n", 0],
  ["none read", "", 0],
] as const) {
  const seed =
    'set -e; d=$(mktemp -d); git init -q --bare "$d/o.git"; git push -q "$d/o.git" HEAD:refs/heads/main; echo "AssertionError: x"; exit 1\n';
  const r = await direct(
    reviewer(
      { "proof-checks/s.sh": seed },
      "FINDING: LOW | proof-checks/s.sh | sh proof-checks/s.sh | seeds\nREVIEW: DONE",
    ),
    {
      exec: async (cmd, o) =>
        o?.argv?.slice(-2).join(" ") === "remote -v"
          ? { stdout: remotes, stderr: "" }
          : execp(cmd, { ...(o ?? {}), env: { ...stepGitEnv(), ...(o?.env ?? {}) } }),
    },
  );
  heldRow(`G2c remotes: ${tag}`, r);
  assert(
    new RegExp(`proven=${String(proven)}\\b`).test(r.outcome?.reason ?? ""),
    `(G2c ${tag}) a check that seeds its own repository: proven=${String(proven)} (${r.outcome?.reason})`,
  );
}

// (G3) a check runs with the child's scrubbed env: no forge token, no driver knob.
{
  const root = mkdtempSync(path.join(tmpdir(), "lean-proof-env-"));
  const out = path.join(mkdtempSync(path.join(tmpdir(), "lean-proof-env-out-")), "leak");
  writeFileSync(
    path.join(root, "leak.sh"),
    `printf '%s|%s|%s|%s|%s' "$GH_TOKEN" "$PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW" "$ANTHROPIC_API_KEY" "$AWS_SECRET_ACCESS_KEY" "$HOME" > ${out}; echo "AssertionError: x"; exit 1\n`,
  );
  const realHome = process.env.HOME ?? "";
  await withEnv(
    {
      GH_TOKEN: "sekrit-proof",
      PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW: "1",
      ANTHROPIC_API_KEY: "ant-key",
      AWS_SECRET_ACCESS_KEY: "aws-key",
    },
    () =>
      proveFinding(
        root,
        { severity: "LOW", check: "leak.sh", command: "sh leak.sh", claim: "x" },
        { timeoutMs: 10_000 },
      ),
  );
  const [gh, knob, ant, aws, home] = readFileSync(out, "utf8").split("|");
  assert(
    gh === "" && knob === "" && ant === "" && aws === "",
    `(G3) the check saw no token, driver knob, model key or cloud key (${[gh, knob, ant, aws].join(",")})`,
  );
  assert(home !== "" && home !== realHome, `(G3) the check's HOME is a throwaway (${home})`);
  rmSync(root, { recursive: true, force: true });
  rmSync(path.dirname(out), { recursive: true, force: true });
}

// (G4) what the reviewer left beside its checks is cleaned away before the driver runs them: an
// untracked helper that makes the check red is gone, so the check passes and proves nothing.
{
  const check = '[ -e helper.txt ] && { echo "AssertionError: helper says so"; exit 1; }; exit 0\n';
  const r = await direct(
    reviewer(
      { "proof-checks/c.sh": check, "helper.txt": "x\n", "conftest.py": "raise AssertionError\n" },
      "FINDING: LOW | proof-checks/c.sh | sh proof-checks/c.sh | helper\nREVIEW: DONE",
    ),
  );
  invariants(assert, "G4 clean", r);
  assert(
    r.outcome?.kind === "done" && /proven=0/.test(r.outcome?.reason ?? ""),
    `(G4) an untracked helper does not survive into the check runs (${r.outcome?.reason})`,
  );
}

// (G5) the scratch tree is provisioned like the fixer's tree: the child and the checks see the
// project's linked dependencies.
{
  let sawDep = false;
  const check =
    '[ -e node_modules/dep/index.js ] && { echo "AssertionError: dep says no"; exit 1; }; echo "Error: Cannot find module dep"; exit 1\n';
  const stub = reviewer(
    { "proof-checks/d.sh": check },
    "FINDING: LOW | proof-checks/d.sh | sh proof-checks/d.sh | dep\nREVIEW: DONE",
  );
  const r = await direct(
    async (spec, o) => {
      sawDep = existsSync(path.join(spec.cwd as string, "node_modules", "dep", "index.js"));
      return stub(spec, o);
    },
    {},
    (repoRoot) => {
      mkdirSync(path.join(repoRoot, "node_modules", "dep"), { recursive: true });
      writeFileSync(
        path.join(repoRoot, "node_modules", "dep", "index.js"),
        "module.exports = 1;\n",
      );
      writeFileSync(path.join(repoRoot, "package.json"), "{}\n");
      appendFileSync(
        path.join(repoRoot, ".git", "info", "exclude"),
        "node_modules\npackage.json\n",
      );
    },
  );
  invariants(assert, "G5 provisioned", r);
  assert(sawDep, "(G5) the reviewer child sees the linked dependencies");
  assert(
    !/setup error/.test(r.outcome?.reason ?? ""),
    `(G5) the checks resolve the linked dependencies (${r.outcome?.reason})`,
  );
}

// (G6) a check's temp directory is not inside its home, as on a real host: a product that refuses a
// temp directory there would fail every check over nothing.
{
  const { env, dispose } = proofCheckEnv();
  const [home, tmp] = [env.HOME ?? "", env.TMPDIR ?? ""];
  const between = path.relative(home, tmp);
  assert(
    existsSync(home) && existsSync(tmp) && between.startsWith(".."),
    `(G6) TMPDIR lies outside HOME (${home}, ${tmp})`,
  );
  dispose();
  assert(!existsSync(home) && !existsSync(tmp), "(G6) both are gone afterwards");
}

// (L1) a throw after the scratch tree exists (the check env's temp dir cannot be made) still
// removes the scratch tree.
{
  const saved = process.env.TMPDIR;
  let r: ProofRow | undefined;
  try {
    r = await direct(reviewer({}, "REVIEW: DONE"), {
      exec: (cmd, o) => {
        if ((o?.argv ?? []).includes("clone")) process.env.TMPDIR = "/nonexistent-proof-tmp";
        return execp(cmd, { ...(o ?? {}), env: { ...stepGitEnv(), ...(o?.env ?? {}) } });
      },
    });
  } finally {
    process.env.TMPDIR = saved;
  }
  assert(
    r !== undefined && r.leftovers.length === 0,
    `(L1) a throw after the scratch exists leaves no scratch behind (${r?.leftovers.join(",")}; ${r?.threw?.message ?? r?.outcome?.kind})`,
  );
}

// (L2) scratch trees a crashed earlier attempt left — a directory and a registered worktree — are
// swept at the step's start.
{
  const r = await direct(reviewer({}, "REVIEW: DONE"), {}, (repoRoot) => {
    mkdirSync(path.join(repoRoot, ".worktrees", "lean-7-proof-0-base", "x"), { recursive: true });
    git(
      repoRoot,
      "worktree",
      "add",
      "-q",
      "--detach",
      path.join(repoRoot, ".worktrees", "lean-7-proof-0"),
      "HEAD",
    );
  });
  invariants(assert, "L2 sweep", r);
  assert(r.outcome?.kind === "done", `(L2) the review completes (${r.outcome?.kind})`);
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-guards");
