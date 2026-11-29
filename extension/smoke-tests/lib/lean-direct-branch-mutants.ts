/**
 * Mutants for the two tree-input refusals the `direct` fix added, each run against a scratch repo.
 *
 * A guard is a THROW in front of a call that would otherwise have run, and a row that only shows the throw
 * passing proves the throw is reachable, not that anything behind it was stopped. So each mutant removes
 * ONE guard from a COPY of the source and reports what the unguarded call did. The interesting mutant is
 * the one that lets the primitive reach git with a branch name of `""` — the state the shipped crash left
 * the run in — and the report is what git itself answers there.
 *
 * The mutants are edits to a copy. `extension/src` is loaded by jiti straight from disk and there is no
 * build to mutate, so "mutate the bytes" here means copying `extension/src` (plus `package.json` and
 * `tsconfig.json`) into the scratch tree with `node_modules` symlinked, and editing the copy. Nothing here
 * can reach the checked-out source: every write is below `dir`, and every git call carries the isolated
 * view (`gitTestEnv`) so a fixture cannot be changed by what the machine running it has installed.
 */

import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { gitTestEnv } from "./git-test-env.ts";
import type { makeAssert } from "./lean-engine-fixtures.ts";
import { ensureSpecifyWorktreeWithProvision } from "../../src/lean/specify-tree.ts";

/** The source file the mutants cut their copy of the primitive from, relative to the copied extension root. */
const TREE = "src/lean/specify-tree.ts";

/** The file the two refusals live in, relocated out of the capped `lean/` tree. */
const GUARDS = "src/lean-tree-inputs.ts";

/** The primitive's two refusals, as they stand in the source. */
const BASE_GUARD = '  if (opts.fromRef.trim() === "")';
const BRANCH_GUARD = '  if (opts.branch.trim() === "")';

/** This module's own extension root — the source the copies are cut from. */
const EXTENSION = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The two mutants, each removing exactly one of the primitive's refusals. */
const MUTANTS: Record<string, { base: boolean; branch: boolean }> = {
  // The base refusal gone, the branch input valid, so the refusal that is missing is the only reason to stop.
  "primitive-base": { base: true, branch: false },
  // The branch refusal gone, the base valid: what git does with a name of "" is the finding here.
  "primitive-branch": { base: false, branch: true },
};

/**
 * The primitive UNMUTATED, asked for the tree a branch-less fresh run would have wanted.
 *
 * The shipped-code half of the mutant evidence: it must refuse, name which input was missing, and leave no
 * tree and no exclude entry behind. Read with the mutant reports it is the pair that shows the refusal is
 * doing the work rather than git happening to fail.
 */
export async function primitiveUnmutated(dir: string): Promise<string> {
  const root = scratchRepo(dir, "repo-clean", { "src/a.ts": "export const a = 1;\n" });
  return runPrimitive(await loadPrimitive(dir, { base: false, branch: false }), root, 2783, "", "");
}

/** Import the primitive from a copy of the source, with the named refusals removed. */
async function loadPrimitive(
  dir: string,
  drop: { base: boolean; branch: boolean },
): Promise<{
  ensureSpecifyWorktreeWithProvision: (
    exec: unknown,
    opts: { repoRoot: string; issue: number; fromRef: string; branch: string },
  ) => Promise<unknown>;
}> {
  const ext = copyExtension(dir, drop.base, drop.branch);
  return (await Promise.all([
    import(join(ext, TREE)),
    import(join(ext, GUARDS)),
  ])).reduce((tree, mod) => Object.assign(tree, mod), {}) as never;
}

/** Ask one primitive for one tree, and report what happened in terms a reader can check. */
async function runPrimitive(
  tree: Awaited<ReturnType<typeof loadPrimitive>>,
  root: string,
  issue: number,
  fromRef: string,
  branch: string,
): Promise<string> {
  const seen: string[] = [];
  let observed: string;
  try {
    await tree.ensureSpecifyWorktreeWithProvision(
      async (
        cmd: string,
        opts: { argv?: string[]; cwd?: string; env?: Record<string, string> } = {},
      ) => {
        seen.push(opts.argv ? `${cmd} ${opts.argv.join(" ")}` : cmd);
        const env = { ...gitEnv(), ...(opts.env ?? {}) };
        const r = opts.argv
          ? spawnSync(cmd, opts.argv, { cwd: opts.cwd ?? root, encoding: "utf8", env })
          : spawnSync("/bin/sh", ["-c", cmd], { cwd: opts.cwd ?? root, encoding: "utf8", env });
        const code = r.status ?? -1;
        const out = (r.stdout ?? "").trim();
        const errText = (r.stderr ?? "").trim();
        if (code !== 0) {
          throw Object.assign(new Error(errText || `${cmd} exited ${code}`), {
            code,
            stdout: out,
            stderr: errText,
          });
        }
        return { stdout: out, stderr: errText, code: 0 };
      },
      { repoRoot: root, issue, fromRef, branch },
    );
    observed = "resolved without throwing";
  } catch (err) {
    observed = `threw: ${String((err as Error)?.message ?? err).slice(0, 220)}`;
  }
  const wt = join(root, ".worktrees", `lean-${String(issue)}`);
  const named = existsSync(wt)
    ? git(root, ["-C", wt, "symbolic-ref", "--short", "-q", "HEAD"]).out
    : "";
  const head = existsSync(wt) ? git(root, ["-C", wt, "rev-parse", "--short", "HEAD"]).out : "";
  const ignored = git(root, ["check-ignore", "-q", ".worktrees/probe"]).code === 0;
  return (
    `${observed} | git calls: ${String(seen.length)} (${seen.slice(0, 3).join(" ; ")})` +
    ` | tree: ${existsSync(wt) ? "created" : "absent"}` +
    ` | branch named: ${named === "" ? "<none>" : named}` +
    ` | head: ${head === "" ? "<unreadable>" : head}` +
    ` | exclude written: ${String(ignored)}`
  );
}

/** The env every git here runs under: the isolated view plus an identity, so `git commit` answers. */
function gitEnv(): Record<string, string> {
  return {
    ...gitTestEnv(),
    GIT_AUTHOR_NAME: "lean-mutant-test",
    GIT_AUTHOR_EMAIL: "lean-mutant-test@invalid",
    GIT_COMMITTER_NAME: "lean-mutant-test",
    GIT_COMMITTER_EMAIL: "lean-mutant-test@invalid",
  };
}

/** `git <args>` in `dir`; the reply, never a throw — a mutant row's answer IS git's failure. */
function git(
  dir: string,
  args: string[],
  env: Record<string, string> = gitEnv(),
): { code: number; out: string; err: string } {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env });
  return { code: r.status ?? -1, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}

/** A repo with one commit on `main`, its own identity, and nothing else — the fresh state. */
function scratchRepo(dir: string, name: string, files: Record<string, string>): string {
  const root = join(dir, name);
  mkdirSync(join(root, ".pi"), { recursive: true });
  writeFileSync(join(root, "README.md"), "# mutant fixture\n");
  writeFileSync(join(root, ".pi", "work.json"), JSON.stringify({ version: 1 }));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, ".."), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  for (const argv of [
    ["init", "-q", "-b", "main"],
    ["add", "-A"],
    ["commit", "-q", "-m", "seed"],
  ]) {
    const r = git(root, argv);
    if (r.code !== 0) throw new Error(`fixture git ${argv.join(" ")}: ${r.err}`);
  }
  return root;
}

/** Copy `extension/src` next to `dir` and return the copied extension's root. */
function copyExtension(dir: string, dropBase = false, dropBranch = false): string {
  const suffix = `${dropBase ? "b" : ""}${dropBranch ? "r" : ""}`;
  const ext = join(dir, `ext-${suffix === "" ? "clean" : suffix}`);
  mkdirSync(ext, { recursive: true });
  cpSync(join(EXTENSION, "src"), join(ext, "src"), { recursive: true });
  for (const f of ["package.json", "tsconfig.json"]) {
    cpSync(join(EXTENSION, f), join(ext, f));
  }
  // `realpathSync` because a relative symlink inside a tree bun resolves as a module root lands the
  // copy's imports outside the copy.
  symlinkSync(realpathSync(join(EXTENSION, "node_modules")), join(ext, "node_modules"), "dir");
  if (dropBase) {
    mutate(
      join(ext, GUARDS),
      BASE_GUARD,
      '  if (false && opts.fromRef.trim() === "")',
      "primitive base",
    );
  }
  if (dropBranch) {
    mutate(
      join(ext, GUARDS),
      BRANCH_GUARD,
      '  if (false && opts.branch.trim() === "")',
      "primitive branch",
    );
  }
  return ext;
}

/** Replace one exact string in a copied file, refusing a copy that no longer holds it. */
function mutate(file: string, from: string, to: string, label: string): void {
  const src = readFileSync(file, "utf8");
  if (!src.includes(from)) {
    throw new Error(`mutant ${label}: ${file} no longer holds ${JSON.stringify(from)}`);
  }
  writeFileSync(file, src.replace(from, to), "utf8");
}

/**
 * The primitive with its refusals removed, asked for the tree a branch-less run would have wanted.
 *
 * The primitive's job is to refuse BEFORE it writes its exclude entry and touches git, so the evidence a
 * mutant row needs is git's own answer to the call the guard was standing in front of. Two facts are read
 * out of the tree afterwards, both from git rather than from the step's account of itself: which branch the
 * tree names (`symbolic-ref` — empty for a detached HEAD, which is what an empty branch means to
 * `resetWorktreeToBase`) and what HEAD points at.
 */
export async function primitiveWithMutants(dir: string): Promise<Record<string, string>> {
  const reports: Record<string, string> = {};
  for (const [key, drop] of Object.entries(MUTANTS)) {
    const root = scratchRepo(dir, `repo-${key}`, { "src/a.ts": "export const a = 1;\n" });
    const tree = await loadPrimitive(dir, drop);
    reports[key] = await runPrimitive(
      tree,
      root,
      2782,
      key === "primitive-base" ? "" : git(root, ["rev-parse", "main"]).out,
      key === "primitive-branch" ? "" : "lean/issue-2782",
    );
  }
  return reports;
}

/**
 * The assertions the mutant rows make, so the caller's runner reports failures its own way. The control
 * row is asserted by the caller (it comes from `primitiveUnmutated`), not here.
 */
export function assertMutantsBehave(
  reports: Record<string, string>,
  assert: ReturnType<typeof makeAssert>["assert"],
): void {
  // The empty BASE with the branch guard intact: the shipped failure's own words, because this is the call
  // the crash made — git's ref guard, not the primitive's named refusal.
  const base = reports["primitive-base"] ?? "";
  assert(
    base.includes('base ref "" is not a valid ref name') && base.includes("tree: absent"),
    `(m1) an unguarded empty base must die at git's ref guard with no tree (${base})`,
  );
  // The empty BRANCH: git happily builds the tree and detaches its HEAD — a tree whose head no later step
  // can name, which is the state the fix's refusal prevents.
  const branch = reports["primitive-branch"] ?? "";
  assert(
    branch.includes("resolved without throwing") &&
      branch.includes("tree: created") &&
      branch.includes("branch named: <none>"),
    `(m2) without the guard an empty branch builds a tree whose HEAD names no branch (${branch})`,
  );
}

/** Read the report lines back for the console, so a run shows its evidence rather than a bare pass. */
export function reportLines(reports: Record<string, string>): string[] {
  return Object.entries(reports).map(([k, v]) => `  · ${k}: ${v}`);
}
