/**
 * smoke-tests/test-lean-direct-proof-review-guards — the proof review's containment rows.
 *
 * The reviewer child and the commands its reply names run against a scratch tree that shares the run
 * repo's refs and remotes. Whatever moves the branch — the child or a check — must end the step as
 * `review incomplete: the head moved`, never `done`; and a check runs with the child's scrubbed
 * environment, never the driver's.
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
import { proveFinding } from "../src/lean-direct-proof-review-checks.ts";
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
  }, undefined);
  heldRow("G1a child moves a ref in its own clone", r);
}

// (G1b) the child reaches the run repo by path and moves ANOTHER ref: any ref is watched.
{
  const r = await direct(async (spec: DispatchSpec) => {
    git(path.join(spec.cwd as string, "..", ".."), "update-ref", "refs/heads/pwned", "HEAD");
    return result({ role: "developer", text: "REVIEW: DONE" });
  }, undefined);
  movedRow("G1b child moves another ref of the run repo", r);
}

// (G2a) a check pushes to `origin`: the scratch clone has no remote, so nothing moves.
{
  const push = `git push -q -f origin HEAD~2:refs/heads/${BRANCH} 2>/dev/null; echo "AssertionError: x"; exit 1\n`;
  const r = await direct(
    reviewer(
      { "proof-checks/p.sh": push },
      "FINDING: LOW | proof-checks/p.sh | sh proof-checks/p.sh | pushes\nREVIEW: DONE",
    ),
    undefined,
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
    undefined,
  );
  heldRow("G2b a check pushes to origin's URL", r);
}

// (G6) a check moves another local ref of the run repo by path: incomplete, never done.
{
  const move = `git -C ../.. update-ref refs/heads/main refs/heads/${BRANCH}; echo "AssertionError: x"; exit 1\n`;
  const r = await direct(
    reviewer(
      { "proof-checks/m.sh": move },
      "FINDING: LOW | proof-checks/m.sh | sh proof-checks/m.sh | moves main\nREVIEW: DONE",
    ),
    undefined,
  );
  movedRow("G6 a check moves main", r);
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
    undefined,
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
    undefined,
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

// (L1) a throw after the scratch tree exists (the check env's temp dir cannot be made) still
// removes the scratch tree.
{
  const saved = process.env.TMPDIR;
  let r: ProofRow | undefined;
  try {
    r = await direct(reviewer({}, "REVIEW: DONE"), undefined, {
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
  const r = await direct(reviewer({}, "REVIEW: DONE"), undefined, {}, (repoRoot) => {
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
