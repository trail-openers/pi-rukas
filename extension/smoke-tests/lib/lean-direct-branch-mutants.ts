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
 *
 * Each copy is loaded by a CHILD process through a runner script written into the copy, never by an
 * `import(variable)` in this file — see {@link runInSubprocess} for why that distinction is load-bearing.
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

/** The file the two refusals live in, relocated out of the capped `lean/` tree. */
const GUARDS = "src/lean-tree-inputs.ts";

/**
 * The runner written at the copy's root — the only module the child imports, so both its specifiers are
 * literals that resolve INSIDE the copy (never in the checked-out source). The refusals the mutants gut
 * live in `lean-tree-inputs.ts`; `lean-tree-inputs.ts` is imported too so a copy that lost either module
 * fails loudly in the child rather than answering the row with a missing export.
 */
const RUNNER =
  'import { ensureSpecifyWorktreeWithProvision } from "./src/lean/specify-tree.ts";\n' +
  'import { assertLeanTreeInputs } from "./src/lean-tree-inputs.ts";\n' +
  "const call = JSON.parse(process.argv[2] ?? \"{}\");\n" +
  "const reply = { threw: undefined, git: [] };\n" +
  "try {\n" +
  "  await ensureSpecifyWorktreeWithProvision(\n" +
  "    async (cmd, opts) => {\n" +
  "      const argv = opts && opts.argv ? opts.argv.map(String) : [cmd];\n" +
  "      reply.git.push(argv);\n" +
  "      const env = { ...process.env, ...(opts && opts.env ? opts.env : {}) };\n" +
  "      const r = opts && opts.argv\n" +
  "        ? Bun.spawnSync([cmd, ...argv], { cwd: (opts && opts.cwd) || call.repoRoot, env })\n" +
  "        : Bun.spawnSync([\"/bin/sh\", \"-c\", cmd], { cwd: (opts && opts.cwd) || call.repoRoot, env });\n" +
  "      const text = (b) => new TextDecoder().decode(b ?? new Uint8Array());\n" +
  "      const out = text(r.stdout).trim();\n" +
  "      const errText = text(r.stderr).trim();\n" +
  "      if ((r.exitCode ?? -1) !== 0) throw new Error(errText || cmd + \" exited \" + String(r.exitCode));\n" +
  "      return { stdout: out, stderr: errText, code: 0 };\n" +
  "    },\n" +
  "    { repoRoot: call.repoRoot, issue: call.issue, fromRef: call.fromRef, branch: call.branch },\n" +
  "  );\n" +
  "} catch (err) {\n" +
  "  reply.threw = String((err && err.message) || err).slice(0, 220);\n" +
  "}\n" +
  "void assertLeanTreeInputs;\n" +
  'process.stdout.write("\\u0000REPLY\\u0000\" + JSON.stringify(reply));\n';

/** The reply the child writes on stdout, delimited so a stray log line cannot be mistaken for it. */
const REPLY_MARK = "\u0000REPLY\u0000";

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
  return runPrimitive(dir, { base: false, branch: false }, root, 2783, "", "");
}

/** What the child reported for one call: the thrown message, and the argv of every git it issued. */
interface ChildReply {
  threw?: string;
  git: string[][];
}

/**
 * Ask a `bun` child to run one primitive call out of a copy of the source.
 *
 * The child exists because the copy's path is built at run time: an `import(variable)` here — even a
 * literal-prefix one — makes this file unlexable to the changed-paths selector, and the driver then falls
 * back to the FULL suite for every change in the repository (`work-driver-verify-trust`:
 * `non-literal-specifier`). A literal `spawnSync(process.execPath, [runner, call])` carries no specifier
 * at all, so the selector sees an ordinary child process. The reply is read off stdout behind a mark, and
 * a child that died before writing it is reported as the child's own failure, never as a primitive that
 * resolved.
 */
async function runInSubprocess(
  dir: string,
  drop: { base: boolean; branch: boolean },
  call: { repoRoot: string; issue: number; fromRef: string; branch: string },
): Promise<ChildReply> {
  const ext = copyExtension(dir, drop.base, drop.branch);
  const runner = join(ext, "mutant-runner.ts");
  writeFileSync(runner, RUNNER, "utf8");
  const r = spawnSync(process.execPath, [runner, JSON.stringify(call)], {
    cwd: ext,
    encoding: "utf8",
    env: gitEnv(),
  });
  const out = r.stdout ?? "";
  const at = out.lastIndexOf(REPLY_MARK);
  if (at < 0) {
    const why = (r.stderr ?? "").trim() || `child exited ${String(r.status ?? -1)}`;
    return { threw: `mutant child produced no reply: ${why.slice(0, 200)}`, git: [] };
  }
  try {
    const parsed = JSON.parse(out.slice(at + REPLY_MARK.length)) as ChildReply;
    return { threw: parsed.threw, git: parsed.git ?? [] };
  } catch (err) {
    return { threw: `mutant child replied unreadably: ${String((err as Error).message)}`, git: [] };
  }
}

/** Ask one primitive for one tree, and report what happened in terms a reader can check. */
async function runPrimitive(
  dir: string,
  drop: { base: boolean; branch: boolean },
  root: string,
  issue: number,
  fromRef: string,
  branch: string,
): Promise<string> {
  const reply = await runInSubprocess(dir, drop, { repoRoot: root, issue, fromRef, branch });
  const seen = reply.git.map((argv) => argv.join(" "));
  const observed = reply.threw === undefined ? "resolved without throwing" : `threw: ${reply.threw}`;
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
    reports[key] = await runPrimitive(
      dir,
      drop,
      root,
      2782,
      key === "primitive-base" ? "" : git(root, ["rev-parse", "main"]).out,
      key === "primitive-branch" ? "" : "lean/issue-2782",
    );
  }
  return reports;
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
