/**
 * Mutants for the two guards #2676 added, each run against a scratch repo.
 *
 * A guard is a THROW in front of a call that would otherwise have run, and a row that only shows the throw
 * passing proves the throw is reachable, not that anything behind it was stopped. So each mutant removes
 * ONE guard from a COPY of the source and reports what the unguarded call did. The interesting mutant is
 * the one that removes both refusals and lets the primitive reach git with a branch name of `""` — the
 * state the shipped crash left the run in — and the report is what git itself answers there.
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
import { runDirectAttempt } from "../../src/lean-direct-step.ts";
import { ensureSpecifyWorktreeWithProvision } from "../../src/lean/specify-tree.ts";
import type { PiSpec } from "../../src/lean/spec.ts";
import type { DispatchResult, DispatchSpec } from "../../src/types.ts";

/** The source file the mutants cut their copy of the primitive from, relative to the copied extension root. */
const TREE = "src/lean/specify-tree.ts";

/** The step file whose fold call the raw-branch mutant edits. */
const STEP = "src/lean-direct-step.ts";

/** The file the two refusals live in, relocated out of the capped `lean/` tree. */
const GUARDS = "src/lean-tree-inputs.ts";

/** The primitive's two refusals, as they stand in the source. */
const BASE_GUARD = '  if (opts.fromRef.trim() === "")';
const BRANCH_GUARD = '  if (opts.branch.trim() === "")';

/** This module's own extension root — the source the copies are cut from. */
const EXTENSION = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The step's fold call as it stands in the source — the one line the raw-branch mutant reverts. */
const FOLD_BRANCH_ARG = "    // The DERIVED branch, never the raw record field. See `DirectCtx.run`.\n    branch: ctx.run.branch,";

/** A seat that writes one source file and answers — the shape `runDirectAttempt`'s child leaves. */
function seatResult(spec: DispatchSpec, writes: (cwd: string) => void): DispatchResult {
  writes(spec.cwd ?? "");
  return {
    role: spec.role,
    ok: true,
    text: "done",
    toolUses: [],
    ms: 1,
    exitCode: 0,
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
  };
}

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
function copyExtension(
  dir: string,
  dropBase = false,
  dropBranch = false,
  rawFoldBranch = false,
  tag = "",
): string {
  const suffix = tag !== "" ? tag : `${dropBase ? "b" : ""}${dropBranch ? "r" : ""}${rawFoldBranch ? "f" : ""}`;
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
  if (rawFoldBranch) {
    // The shipped fold argument, comment and all, replaced by the bare record read — the defect the row
    // is about. The comment is part of the token on purpose: the mutant names the whole shipped
    // expression, so a source that lost the comment fails here rather than leaving a mutant that mutates
    // nothing. `tag` makes the copy's bytes unique, so bun cannot serve one shape's compiled module to
    // the other (`driveFold`'s header).
    mutate(
      join(ext, STEP),
      FOLD_BRANCH_ARG,
      `    // MUTANT-${tag}: the raw record field, the shape this finding is about.\n    branch: ctx.run.branch,`,
      "fold branch",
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

/** What the fold left behind, read off git rather than off the step's account of itself. */
interface FoldWitness {
  /** The branch the tree names (`""` for a detached HEAD), or `<absent>` with no tree. */
  on: string;
  /** Does the run's OWN branch hold the seat's commit (`yes`), or is it still at the base (`no`)? */
  has: "yes" | "no" | "absent";
  /** The fold's verdict kind. */
  kind: string;
}

/**
 * The raw-branch pair: the shipped fold, then the same fold asked with the raw record field.
 *
 * The other mutants here guard the tree primitive; this one is about the step's own fold call, the fifth
 * and last reader of the raw field. Both halves run over the same scratch repo, whose tree the real
 * provisioning primitive put on the DERIVED branch, and both go through `runDirectAttempt` — the shipped
 * call site, so the branch travels the expression under review. The second half passes what the RECORD
 * holds (`""`, a fresh run) where the first passes what the HANDLER derives (`specifyBranch("", issue)`);
 * that single value is the whole difference, and `mutantIsRawRead` pins that the two halves really do
 * differ by it — a mutant whose expression came back identical would report the shipped result and pass.
 *
 * Both halves are witnessed off git, never off the step's account of itself, because the step swallows a
 * fold throw into a fall-through: `on` is what the tree names (`symbolic-ref`, empty for a detached HEAD)
 * and `has` is whether the run's OWN branch holds the seat's commit.
 */
export async function foldMutated(
  dir: string,
  opts: {
    issue: number;
    srcRel: string;
    bytes: string;
    spec: PiSpec;
    workJson: object;
  },
): Promise<string> {
  const root = scratchRepo(dir, "fold-pair", {
    [opts.srcRel]: "export const retry = () => {\n  throw new Error('x');\n};\n",
  });
  writeFileSync(join(root, ".pi", "work.json"), JSON.stringify(opts.workJson), "utf8");
  spawnGit(root, ["add", "-A"]);
  spawnGit(root, ["commit", "-q", "-m", "base carries the config"]);
  const base = spawnGit(root, ["rev-parse", "HEAD"]);
  const seen: string[][] = [];
  // One spawn path for both forms the executor is asked for. `worktreeCreate` issues the SHELL form — a
  // `git rev-parse …^{tree}` probe — and an executor that returned without running it would answer that
  // probe with success for a ref that does not exist, which is how a bad base gets past the create guard.
  const exec = (async (cmd: string, o: Record<string, unknown> = {}) => {
    const argv = ((o.argv as string[]) ?? []).map(String);
    seen.push(argv.length > 0 ? argv : [cmd]);
    const r = o.argv
      ? spawnSync(cmd, argv, { cwd: (o.cwd as string) ?? root, encoding: "utf8", env: gitEnv() })
      : spawnSync(cmd, {
          cwd: (o.cwd as string) ?? root,
          encoding: "utf8",
          env: gitEnv(),
          shell: true,
        });
    if ((r.status ?? -1) !== 0) throw new Error((r.stderr ?? "").trim() || `${cmd} exited`);
    return { stdout: (r.stdout ?? "").trim(), stderr: (r.stderr ?? "").trim() };
  }) as unknown as (cmd: string, o?: Record<string, unknown>) => Promise<unknown>;
  const branch = `lean/issue-${String(opts.issue)}`;
  const made = await ensureSpecifyWorktreeWithProvision(exec, {
    repoRoot: root,
    issue: opts.issue,
    fromRef: base,
    branch,
  });
  // The seat's bytes, written ONCE, and each half folds what is on the tree at the commit its visit
  // starts from. The first fold keeps them on the branch; the second finds the tree already carrying
  // them at its own base and so keeps nothing new — the `fell-through` its own report says. What that
  // second visit's reset did is still the finding: it moved HEAD off the branch and back to the base.
  mkdirSync(join(made.wt, dirname(opts.srcRel)), { recursive: true });
  writeFileSync(join(made.wt, opts.srcRel), opts.bytes);
  const deps = {
    dispatch: async (spec: DispatchSpec) => seatResult(spec, () => undefined),
    exec,
    configure: async () => ({
      verify: ((opts.workJson as { verify?: object }).verify ?? {}) as Record<string, never>,
    }),
    arm: () => ({ opts: {}, fired: () => undefined }),
    buildAttempts: 1,
    ensureTree: async (o: unknown) =>
      (await ensureSpecifyWorktreeWithProvision(exec, o as never)) as never,
    maxBuildAttempts: 4,
  };
  const witness = async (branchArg: string): Promise<FoldWitness> => {
    const kind = (await runDirectAttempt(
      { repoRoot: root, issue: opts.issue, exec, run: { branch: branchArg, baseSha: base } },
      deps,
      made.wt,
      spawnGit(made.wt, ["rev-parse", "HEAD"]),
      opts.spec,
    )).kind;
    return {
      on: spawnGitOr(made.wt, ["symbolic-ref", "--short", "-q", "HEAD"]),
      has: branchHoldsCommit(root, branch, opts.srcRel, opts.bytes),
      kind,
    };
  };
  // Shipped first: the handler's derived value, which is what `directOutcome` puts on the attempt ctx.
  const shipped = await witness(branch);
  // Then the reading the finding is about — what the step would pass if it read `ctx.run.branch` on a
  // record that never got one, which is every fresh run's record. The tree is at the shipped visit's
  // head, so this half's own base is that head and its reset is the only mutation it makes.
  const mutant = await witness("");
  // `kind` says what the step reported and `on` what git ended up with. `on` is the load-bearing half:
  // a fold that reset to the base leaves the tree detached whatever the step chose to call its verdict.
  return (
    `shipped: kind=${shipped.kind} on=${shipped.on === "" ? "<none>" : shipped.on} branch-holds=${shipped.has} | ` +
    `mutant: kind=${mutant.kind} on=${mutant.on === "" ? "<none>" : mutant.on} branch-holds=${mutant.has}`
  );
}

/**
 * The one token this finding is about, and the only thing the two halves of {@link foldMutated} differ by.
 *
 * `lean-direct-handler.ts` puts `specifyBranch(ctx.run.branch, issue)` on the attempt ctx and
 * `lean-direct-step.ts`'s fold reads that value. Reverting the fold to the record field — what it read
 * before this fix — is the mutation `foldMutated`'s second half models, and it is the shape of every
 * other reader on the direct route before the derivations landed.
 */
export const mutantIsRawRead = { stepFoldArg: "ctx.run.branch", handler: "specifyBranch(ctx.run.branch, issue)" };

/** Does `branch` itself hold a commit whose `srcRel` is exactly `bytes`? Git's answer, one word. */
function branchHoldsCommit(
  root: string,
  branch: string,
  srcRel: string,
  bytes: string,
): "yes" | "no" {
  const r = spawnSync("git", ["show", `${branch}:${srcRel}`], {
    cwd: root,
    encoding: "utf8",
    env: gitEnv(),
  });
  if ((r.status ?? -1) !== 0) return "no";
  return (r.stdout ?? "").trimEnd() === bytes.trimEnd() ? "yes" : "no";
}

/** `git <args>` in `dir`, or "" on a non-zero exit — `symbolic-ref` exits 1 for a detached HEAD. */
function spawnGitOr(dir: string, args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: gitEnv() });
  return (r.stdout ?? "").trim();
}

/** `git <args>` in `dir`, throwing — the fixture's own writes must not fail quietly. */
function spawnGit(dir: string, args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8", env: gitEnv() });
  if ((r.status ?? -1) !== 0) throw new Error(`git ${args.join(" ")}: ${(r.stderr ?? "").trim()}`);
  return (r.stdout ?? "").trim();
}
