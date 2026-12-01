#!/usr/bin/env bun
/**
 * A change that ADDS a smoke test is planned against the tree that holds it.
 *
 * The field shape: a cycle added one offline test, its develop round still ran the whole
 * suite, and on a loaded host the full suite hit the suite bound and the cycle died. The
 * cause is a tree mismatch, not a graph gap. `touchedPaths` is built per worktree
 * (`work-driver-verify-develop.ts` unions each worktree's status read with its committed
 * name-status against the base), so a test committed in a workstream's worktree reaches the
 * selector as a repo-relative path; the plan, though, hands the selector ONE tree —
 * `path.join(repoRoot, "extension")`, the checkout, not the worktree. `graph.nodes` is the
 * walk of the tree the selector was given, so the added name was absent from it and the
 * selector refused the whole round with `outside-graph:<name>`.
 *
 * So the plan reads the tree that holds the file it is asked about, and never reads a name
 * out of a tree that does not hold it: existence stays what the graph walk already decides
 * (`graph.nodes.has`), which is what keeps a deleted test falling back. Every row here
 * drives the production entry, `planDevelopVerify`, over real git trees it builds — a file
 * untracked in the checkout, committed in a worktree, or deleted in one.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { existsSync } from "node:fs";
import path from "node:path";
import { planDevelopVerify } from "../src/work-driver-verify-select-develop.ts";
import { selectVerifyTests } from "../src/work-driver-verify-select.ts";
import { assert, exit } from "./lib/assert-rig.ts";
import { withEnv } from "./lib/env-scope.ts";
import { gitTestEnv, trackedTempDir } from "./lib/git-test-env.ts";

const GIT = ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false"];

/** One git call in an isolated view, with a literal env so the child cannot inherit a location variable. */
function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", [...GIT, ...args], {
    cwd,
    encoding: "utf8",
    env: gitTestEnv(),
  }).trim();
}

const noopExec = (async () => ({ stdout: "", stderr: "" })) as never;

/** A repository shaped like this one enough for the plan to select against it. */
function makeRepo(): { root: string; put: (rel: string, text: string) => void } {
  const root = trackedTempDir("pi-verify-plan-tree-");
  const put = (rel: string, text: string) => {
    const file = path.join(root, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text, "utf8");
  };
  const pi = path.join(root, ".pi");
  mkdirSync(pi, { recursive: true });
  writeFileSync(path.join(pi, "verify-cmd"), "bash smoke-tests/lib/verify-loop.sh smoke-tests/test-x.ts\n");
  writeFileSync(path.join(pi, "verify-cmd-fast"), "node -e 0\n");
  writeFileSync(path.join(pi, "verify-select"), "");
  put("extension/src/a.ts", "export const a = 1;\n");
  put("extension/smoke-tests/test-a.ts", 'import { a } from "../src/a.ts";\nvoid a;\n');
  git(root, "init", "-q", "-b", "main");
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  return { root, put };
}

/** A second tree of the same repository, on its own branch — a workstream's worktree. */
function addWorktree(root: string, branch: string): string {
  const wt = trackedTempDir(`pi-verify-plan-tree-wt-${branch.replace(/\W/g, "")}-`);
  git(root, "worktree", "add", "-q", "-b", branch, wt);
  return wt;
}

/** The plan's decision for one touched-path list, as the develop gate sees it. */
async function plan(
  root: string,
  touched: string[],
  worktrees: Record<string, string> = {},
): Promise<{ mode: string; reason: string; selected: number; cmd: string }> {
  const notes: string[] = [];
  const p = await planDevelopVerify(
    { repoRoot: root } as never,
    touched,
    worktrees,
    undefined,
    noopExec,
    notes,
  );
  p.finish();
  return {
    mode: p.verdict?.mode ?? "-",
    reason: p.verdict?.fallbackReason ?? "-",
    selected: p.verdict?.selected ?? -1,
    cmd: p.cmd ?? "-",
  };
}

/** The added test's name, extension-relative (the selector's spelling). */
const ADDED = `smoke-tests/${"test"}-plan-tree-added.ts`;

// --- the field shape: the added test is committed in a worktree the checkout never held ---
{
  const { root, put } = makeRepo();
  const wt = addWorktree(root, "feature/added-test");
  writeFileSync(path.join(wt, "extension/src/a.ts"), "export const a = 2;\n", "utf8");
  writeFileSync(path.join(wt, "extension", ADDED), 'import { a } from "../src/a.ts";\nvoid a;\n', "utf8");
  git(wt, "add", "-A");
  git(wt, "commit", "-q", "-m", "feat: add a test for the module");
  assert(
    !existsSync(path.join(root, "extension", ADDED)) && existsSync(path.join(wt, "extension", ADDED)),
    "the added test is held by the worktree and not by the checkout (the field shape)",
  );
  const got = await plan(root, ["extension/src/a.ts", `extension/${ADDED}`], { a: wt });
  assert(
    got.mode === "selected" && got.selected === 2,
    `#2766 a change that adds a test in a worktree and edits a module it imports plans a selection, not the full suite (got ${got.mode}/${got.reason}/${got.selected})`,
  );
  assert(
    got.cmd.includes(`"$PWD/${ADDED}"`) && got.cmd.includes('"$PWD/smoke-tests/test-a.ts"'),
    `#2766 the planned command names the added test and the module's existing importer (got ${got.cmd.slice(0, 140)})`,
  );
  // The plan's answer is the tree's own answer, not a number the plan invented: the same
  // changed set through the selector on that tree is the same list of names.
  const direct = selectVerifyTests(path.join(wt, "extension"), ["src/a.ts", ADDED]);
  assert(
    direct.mode === "selected" &&
      got.selected === direct.tests.length &&
      direct.tests.every((t) => got.cmd.includes(`"$PWD/${t}"`)),
    `#2766 the planned command is exactly what the tree that holds the change selects (${direct.mode}/${direct.tests.length})`,
  );
}

// --- AC2: the change's ONLY file is a new test, untracked in the checkout -----------------
{
  const { root, put } = makeRepo();
  put(`extension/${ADDED}`, "export {};\n");
  const got = await plan(root, [`extension/${ADDED}`]);
  assert(
    got.mode === "selected" && got.selected === 1 && got.cmd.includes(`"$PWD/${ADDED}"`),
    `#2766 a change whose only file is a new offline test selects that file alone (got ${got.mode}/${got.reason}/${got.selected})`,
  );
}

// --- AC7: the off arm of PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS is untouched --------------
// The tree the plan reads is the plan's own decision; what the plan must not do is make the
// two arms of the changed-paths switch answer differently for one tree, which is the #2649
// promise this file's change could quietly break. So the off arm's command and verdict must
// be the on arm's, for the same touched paths and the same trees.
{
  const { root, put } = makeRepo();
  const wt = addWorktree(root, "feature/off-arm");
  writeFileSync(path.join(wt, "extension/src/a.ts"), "export const a = 2;\n", "utf8");
  writeFileSync(
    path.join(wt, "extension", ADDED),
    'import { a } from "../src/a.ts";\nvoid a;\n',
    "utf8",
  );
  git(wt, "add", "-A");
  git(wt, "commit", "-q", "-m", "feat: add a test");
  const touched = ["extension/src/a.ts", `extension/${ADDED}`];
  // A SECOND change, in the checkout rather than the worktree: `test-a.ts` reads the module the
  // worktree changed, but the file that names it as a reader lives in the checkout. So the
  // round is genuinely two trees' selections, and a merge that read only one of them would
  // answer it with half its tests — which is what the row below counts.
  const ownName = `smoke-tests/${"test"}-plan-tree-wt-own.ts`;
  put(`extension/${ownName}`, 'import { a } from "../src/a.ts";\nvoid a;\n');
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "test: a reader in the checkout");
  const both = await plan(root, [...touched, `extension/${ownName}`], { a: wt });
  assert(
    both.mode === "selected" &&
      both.selected === 3 &&
      both.cmd.includes(`"$PWD/${ADDED}"`) &&
      both.cmd.includes(`"$PWD/${ownName}"`) &&
      both.cmd.includes('"$PWD/smoke-tests/test-a.ts"'),
    `#2766 a round whose trees each hold their own change runs every tree's selection (got ${both.mode}/${both.reason}/${both.selected})`,
  );
  const on = await plan(root, touched, { a: wt });
  const off = await withEnv({ PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS: "0" }, () =>
    plan(root, touched, { a: wt }),
  );
  // The off arm's answer is each tree's own answer under the pre-#2649 rules. The reference is
  // per TREE, in the split the plan makes for this round — the worktree holds the module and the
  // new test, the checkout holds the second test — so a merged off-arm command must carry the
  // union of those two answers and nothing else. The on arm's command is the same bytes, since
  // a test the change adds has no classification for the switch to move.
  const offDirect = await withEnv({ PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS: "0" }, () => [
    ...selectVerifyTests(path.join(wt, "extension"), ["src/a.ts", ADDED]).tests,
    ...selectVerifyTests(path.join(root, "extension"), [ownName]).tests,
  ]);
  assert(
    off.cmd === on.cmd && off.mode === on.mode && off.selected === on.selected,
    `#2766 with PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS=0 the plan gives the same command and verdict as the on arm (off ${off.mode}/${off.selected} / on ${on.mode}/${on.selected})`,
  );
  const offAll = await withEnv({ PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS: "0" }, () =>
    plan(root, [...touched, `extension/${ownName}`], { a: wt }),
  );
  assert(
    offAll.cmd === both.cmd && offAll.mode === both.mode && offAll.selected === both.selected,
    `#2766 with PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS=0 the merged round gives the on arm's command and counts (off ${offAll.mode}/${offAll.selected} / on ${both.mode}/${both.selected})`,
  );
  assert(
    offDirect.length === 3 &&
      offAll.cmd.includes(`"$PWD/${ADDED}"`) &&
      offAll.cmd.includes(`"$PWD/${ownName}"`) &&
      offAll.cmd.includes('"$PWD/smoke-tests/test-a.ts"') &&
      offDirect.every((t) => offAll.cmd.includes(`"$PWD/${t}"`)) &&
      !offAll.cmd.includes("verify-loop.sh smoke-tests/test-x.ts"),
    `#2766 with the switch at 0 the plan runs every test the trees select, and only those names (${offDirect.length} name(s), ${offAll.cmd.slice(0, 70)})`,
  );
}

// --- AC4: a touched test NO read tree holds still falls back, and is never selected --------
{
  const { root, put } = makeRepo();
  // Both trees change at once — a workstream's test beside a shared module's test — and the
  // cycle then deletes one of them from BOTH working trees. So the round has real per-tree
  // selections to merge, and the deleted name is a path neither tree can produce a command for.
  const shared = `smoke-tests/${"test"}-plan-tree-shared.ts`;
  const gone = `smoke-tests/${"test"}-plan-tree-gone.ts`;
  put(`extension/${gone}`, "export {};\n");
  put("extension/smoke-tests/test-a.ts", 'import { a } from "../src/a.ts";\nvoid a;\n');
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base with the tests a later change deletes");
  const wt = addWorktree(root, "feature/delete-test");
  writeFileSync(path.join(wt, "extension", shared), 'import { a } from "../src/a.ts";\nvoid a;\n', "utf8");
  writeFileSync(path.join(wt, "extension/src/a.ts"), "export const a = 2;\n", "utf8");
  rmSync(path.join(wt, "extension", gone));
  git(wt, "add", "-A");
  git(wt, "commit", "-q", "-m", "feat: add a workstream test and delete another");
  rmSync(path.join(root, "extension", gone));
  assert(
    !existsSync(path.join(root, "extension", gone)) && !existsSync(path.join(wt, "extension", gone)),
    "the deleted test is held by neither tree, though both trees' history does (the deleted-test shape)",
  );
  const touched = [`extension/${shared}`, "extension/src/a.ts", `extension/${gone}`];
  const got = await plan(root, touched, { a: wt });
  assert(
    got.mode === "full" && got.reason === `outside-graph:${gone}` && got.selected === 0,
    `#2766 a deleted test keeps the full-suite fallback with the reason that names it (got ${got.mode}/${got.reason}/${got.selected})`,
  );
  assert(
    !got.cmd.includes(gone),
    "#2766 a test no read tree holds never reaches the verify command",
  );
}

// --- AC3: a new test whose reach the graph cannot judge keeps the untrusted-node reason -----
{
  const { root, put } = makeRepo();
  const wt = addWorktree(root, "feature/added-dyn");
  const mod = `src/${"dynload"}.ts`;
  put("extension/src/a.ts", "export const a = 2;\n");
  writeFileSync(path.join(wt, "extension", mod), "export async function load(s: string) {\n  return import(s);\n}\n", "utf8");
  writeFileSync(
    path.join(wt, "extension", ADDED),
    `import { load } from "../${mod}";\nvoid load;\n`,
    "utf8",
  );
  git(wt, "add", "-A");
  git(wt, "commit", "-q", "-m", "feat: a test over a computed import");
  const got = await plan(root, [`extension/${mod}`, `extension/${ADDED}`], { a: wt });
  assert(
    got.mode === "full" && got.reason === `non-literal-specifier:${mod}`,
    `#2766 a new test reaching a non-literal dynamic import falls back with the graph's own reason, naming the file (got ${got.mode}/${got.reason})`,
  );
}

console.log(exit === 0 ? "\nAll plan-tree checks passed." : "\nFAILED");
process.exit(exit);
