/**
 * lean-land-grant — may this run merge, and which paths a person merges anyway (#2676).
 *
 * Three sources, read at the run's base commit or on the run record, never from the branch:
 *
 *   1. the caller (`lean-caller-merge.ts`), from the run record;
 *   2. `.pi/work.json` `autoMerge`: true is yes, false is no, no key or no file says nothing;
 *   3. the project's prose in root AGENTS.md / CLAUDE.md, through the `/work` driver's judge
 *      (`askPolicy`), asked only when 1 and 2 say nothing and such a file exists.
 *
 * A "no" from any source that is asked wins. A source that exists and cannot be read refuses; one that is
 * not there says nothing. Nothing stated is no merge. `resolveMergeAuthority` is deliberately not called:
 * it answers yes to `PI_ENSEMBLE_MERGE_AUTHORITY=0`, which grants nothing here.
 *
 * A grant permits the merge and nothing more: the review, CI, head and author checks in `lean/land.ts`
 * still apply, and {@link landHold} holds for a person a change to the rules themselves, and a PR that does not
 * merge this repository's branch into the mainline.
 */
import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { isFullCommitSha } from "./commit-sha.ts";
import { execp, withCooperativeSignal } from "./exec.ts";
import type { CallerMerge } from "./lean-caller-merge.ts";
import { inert } from "./lean-derive-inert.ts";
import { replyPublishProblem } from "./lean-derive-publish.ts";
import { WORK_CONFIG_FILE, loadWorkConfig, protectedPathsOf } from "./lean/config.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { LandDeps } from "./lean/land-deps.ts";
import { protectedGlobMatches } from "./lean/protected-globs.ts";
import { leanStateFile } from "./lean/state.ts";
import { LOCAL_GIT_TIMEOUT_MS } from "./review-patch-identity.ts";
import { flattenAndClip } from "./text-flatten.ts";
import { trace } from "./trace.ts";
import { isProtectedPath, protectedPathKey } from "./work-driver-doctrine.ts";
import type { MergeEvidence } from "./work-driver-merge-evidence.ts";
import {
  DOCTRINE_FILES,
  type DoctrineDoc,
  MERGE_POLICY_QUESTION,
  askPolicy,
} from "./work-driver-policy.ts";

/** What every sentence of this module starts with, so the handback comment can tell it apart. */
const SUBJECT = "merge permission:";
const PROSE_MAX = 400;

/** What `.pi/work.json` at the base says. No `autoMerge`: it says nothing about merging. */
export interface LandConfig {
  autoMerge?: boolean;
  protectedPaths?: readonly string[];
}
type Grant = { ok: boolean; why: string; protectedPaths: readonly string[] };
type Ctx = Pick<HandlerCtx, "repoRoot" | "issue" | "run">;

const messageOf = (err: unknown): string => (err as Error)?.message ?? String(err);

/** Text the project wrote, as the run may record and publish it: inert, or the one sentence of a withheld text. */
async function published(repoRoot: string, text: string): Promise<string> {
  const problem = await replyPublishProblem(repoRoot, text);
  return problem === undefined ? flattenAndClip(inert(text), PROSE_MAX) : `(${problem})`;
}

async function git(cwd: string, argv: string[], signal?: AbortSignal): Promise<string> {
  try {
    const opts = { argv, cwd, timeout: LOCAL_GIT_TIMEOUT_MS, maxBuffer: 1024 * 1024 };
    return (await withCooperativeSignal(execp, signal)("git", opts)).stdout;
  } catch (err) {
    // Not git's own words: they name this host's paths.
    const { code } = err as { code?: unknown };
    throw Object.assign(new Error(`git ${argv[0]} failed (exit ${String(code)})`), { code });
  }
}

/** One file at the base commit; `undefined` only when git answered that the commit does not hold it. */
async function readAtBase(
  repoRoot: string,
  base: string,
  file: string,
  signal?: AbortSignal,
): Promise<{ text: string; link: boolean } | undefined> {
  if (!isFullCommitSha(base)) throw new Error("the run recorded no base commit");
  const row = await git(repoRoot, ["ls-tree", "-z", "--full-tree", base, "--", file], signal);
  if (row === "") return undefined;
  const [, mode, oid] = /^(\d{6}) blob ([0-9a-f]+)\t/.exec(row) ?? [];
  if (oid === undefined) throw new Error(`${file} is not a file`);
  return { text: await git(repoRoot, ["cat-file", "blob", oid], signal), link: mode === "120000" };
}

/** `.pi/work.json` at the base, judged by lean's own loader, with "no key" kept apart from `false`. */
export async function landConfig(
  repoRoot: string,
  baseSha: string,
  signal?: AbortSignal,
): Promise<LandConfig> {
  const raw = await readAtBase(repoRoot, baseSha, WORK_CONFIG_FILE, signal);
  if (raw === undefined) return {};
  const config = await loadWorkConfig(withCooperativeSignal(execp, signal), repoRoot, baseSha);
  const { autoMerge } = JSON.parse(raw.text) as { autoMerge?: unknown };
  if (autoMerge !== undefined && typeof autoMerge !== "boolean")
    throw new Error(`${WORK_CONFIG_FILE} autoMerge must be a boolean`);
  return { autoMerge, protectedPaths: protectedPathsOf(config) };
}

async function doctrineAtBase(repoRoot: string, base: string): Promise<DoctrineDoc[]> {
  const docs: DoctrineDoc[] = [];
  for (const file of DOCTRINE_FILES) {
    const read = await readAtBase(repoRoot, base, file);
    if (read === undefined) continue;
    if (!read.link) docs.push({ file, text: read.text });
    // One of the pair linked to the other is one document. Any other link is prose nobody read.
    else if (!DOCTRINE_FILES.some((f) => f !== file && f === read.text))
      throw new Error(`${file} is a symbolic link`);
  }
  return docs;
}

/** "; project prose not consulted" when a root document stands at the base; a read that fails claims nothing. */
async function proseUnread(repoRoot: string, base: string): Promise<string> {
  const argv = ["ls-tree", "-z", "--full-tree", base, "--", ...DOCTRINE_FILES];
  const rows = isFullCommitSha(base) ? await git(repoRoot, argv).catch(() => "") : "";
  return / blob /.test(rows) ? "; project prose not consulted" : "";
}

/** Is there a `.git`, of any kind, in this directory or above it? */
function underGit(dir: string): boolean {
  if (lstatSync(path.join(dir, ".git"), { throwIfNoEntry: false }) !== undefined) return true;
  const up = path.dirname(dir);
  return up !== dir && underGit(up);
}

/** Did the repository ship this run's record? Then what it stores is the project's word, not a caller's. */
export async function recordIsTracked({
  repoRoot,
  issue,
}: Pick<Ctx, "repoRoot" | "issue">): Promise<boolean> {
  let file: string;
  try {
    file = realpathSync(leanStateFile(repoRoot, issue));
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return false;
    throw err;
  }
  // Asked where the file really is, so a linked directory or a submodule answers for itself.
  const dir = path.dirname(file);
  try {
    return (await git(dir, ["ls-files", "-z", "--", path.basename(file)])) !== "";
  } catch (err) {
    // 128 is git's answer for "no repository" and for a broken one; only the first has no `.git` above it.
    if ((err as { code?: unknown }).code === 128 && !underGit(dir)) return false;
    throw err;
  }
}

async function decide(ctx: Ctx, deps: Pick<LandDeps, "loadConfig" | "judge">): Promise<Grant> {
  const { repoRoot, issue, run } = ctx;
  const caller: CallerMerge | undefined = run.callerMerge;
  let protectedPaths: readonly string[] = [];
  // What to do comes first: the result clips the end of a long sentence, and quoted prose can be long.
  const no = (why: string, next = ""): Grant => ({
    ok: false,
    why: `a person merges this run's PR${next}: ${why}`,
    protectedPaths,
  });
  const yes = (why: string): Grant => ({ ok: true, why, protectedPaths });
  const base = run.baseSha.slice(0, 12);
  if (caller === "never") return no("the caller said --merge never");
  let config: LandConfig;
  try {
    config = await deps.loadConfig(repoRoot, run.baseSha);
  } catch (err) {
    const why = await published(repoRoot, messageOf(err));
    return no(
      `${WORK_CONFIG_FILE} at the run's base could not be read (${why}), which is NOT the same as the project declining`,
    );
  }
  protectedPaths = config.protectedPaths ?? [];
  if (config.autoMerge === false) return no(`${WORK_CONFIG_FILE} at ${base} sets autoMerge: false`);
  if (caller === "allowed") {
    try {
      if (!(await recordIsTracked(ctx)))
        return yes(
          `the caller started this run with --merge allowed${await proseUnread(repoRoot, run.baseSha)}`,
        );
    } catch (err) {
      return no(
        `whether the repository ships this run record could not be read (${await published(repoRoot, messageOf(err))})`,
      );
    }
    return no("the repository ships this run record, so the grant in it is not a caller's");
  }
  if (config.autoMerge === true)
    return yes(
      `${WORK_CONFIG_FILE} at ${base} sets autoMerge: true${await proseUnread(repoRoot, run.baseSha)}`,
    );
  let docs: DoctrineDoc[];
  try {
    docs = await doctrineAtBase(repoRoot, run.baseSha);
  } catch (err) {
    return no(
      `the project's documents at the run's base could not be read (${await published(repoRoot, messageOf(err))})`,
    );
  }
  // This run keeps its answer, so the option is named for a new run only.
  const how = ` (a new run may merge if started with --merge allowed, or with autoMerge: true in ${WORK_CONFIG_FILE} at its base)`;
  if (docs.length === 0) return no("nothing states that this run may merge", how);
  const asked = { repoRoot, issues: [issue] };
  const verdict = await askPolicy(deps.judge(repoRoot), MERGE_POLICY_QUESTION, docs, asked);
  const said = await published(repoRoot, verdict.reason);
  return verdict.permitted ? yes(said) : no(said, how);
}

/** The permission, with the sentence that names its source. Never throws: a failure is a "no". */
export async function landGrant(
  ctx: Ctx,
  deps: Pick<LandDeps, "loadConfig" | "judge">,
): Promise<Grant> {
  const grant = await decide(ctx, deps).catch(
    (): Grant => ({ ok: false, why: "it could not be established", protectedPaths: [] }),
  );
  trace(`lean #${String(ctx.issue)} land: ${SUBJECT} ${grant.ok ? "yes" : "no"}, ${grant.why}`);
  return { ...grant, why: `${SUBJECT} ${grant.why}` };
}

/** Is this one of the two root documents the permission is read from, in any spelling of its case? */
const isRootDoctrine = (file: string): boolean =>
  DOCTRINE_FILES.some((f) => f.toLowerCase() === protectedPathKey(file).toLowerCase());

/** Where a root document that is a link at the base leads: a change to that file changes the rules too. */
async function linkedDoctrine(repoRoot: string, base: string): Promise<string[]> {
  const read = await Promise.all(DOCTRINE_FILES.map((f) => readAtBase(repoRoot, base, f)));
  return read.flatMap((doc) => (doc?.link ? [path.posix.normalize(doc.text).toLowerCase()] : []));
}

/** Why this PR is not known to be a branch of this repository, or `undefined`. */
export function sourceProblem(ev: MergeEvidence): string | undefined {
  if (ev.crossRepository === undefined) return "the forge did not say which repository it is from";
  return ev.crossRepository ? "it comes from another repository" : undefined;
}

/** Why this PR is not a merge into `want`, which is the run's mainline or its own base, or `undefined`. */
function targetProblem(
  ev: MergeEvidence,
  want: string | undefined,
  what: "mainline" | "base" = "mainline",
): string | undefined {
  if (!ev.baseBranch) return "the forge named no target branch for it";
  return ev.baseBranch === want
    ? undefined
    : `it targets ${ev.baseBranch}, and this run's ${what} is ${want ?? "not known"}`;
}

/** What the person who merges is told of another target than the run's base, or `undefined`. */
export async function otherTarget(
  { repoRoot, run }: Ctx,
  branch: string,
  head: string,
  ev: MergeEvidence,
  deps: Pick<LandDeps, "changedPaths">,
): Promise<string | undefined> {
  let target: string | undefined;
  if (run.callerBase !== undefined) target = targetProblem(ev, run.callerBase, "base");
  else {
    const read = await deps.changedPaths(repoRoot, branch, head).catch(() => undefined);
    target = targetProblem(ev, read?.ok === true ? read.mainline : undefined);
  }
  return target === undefined ? undefined : await published(repoRoot, target);
}

/**
 * Which of `paths` a person has to merge: the documents and the files that define permission, review
 * and verification, or a path the project protects. Throws when the root documents cannot be read.
 */
export async function personMergedPaths(
  repoRoot: string,
  baseSha: string,
  paths: readonly string[],
  protectedPaths: readonly string[],
): Promise<string[]> {
  const linked = await linkedDoctrine(repoRoot, baseSha);
  return paths.filter(
    (p) =>
      isRootDoctrine(p) ||
      linked.includes(p.toLowerCase()) ||
      // The second spelling is the protected directory itself, replaced by a file or a link.
      isProtectedPath(p) ||
      isProtectedPath(`${p}/x`) ||
      // In any case, as the two above: here a match holds a merge and reverts nothing.
      protectedPaths.some(
        (glob) =>
          protectedGlobMatches(glob, p) ||
          protectedGlobMatches(glob.toLowerCase(), p.toLowerCase()),
      ),
  );
}

/**
 * Why a person merges this change whatever was granted, or `undefined`: the PR does not merge this
 * repository's branch into the mainline, or it touches the documents or the files that define permission,
 * review and verification, or a path the project protects. The mainline is the branch the changed paths
 * were compared with, so both answers are about one branch.
 */
export async function landHold(
  { repoRoot, run }: Ctx,
  branch: string,
  head: string,
  ev: MergeEvidence,
  protectedPaths: readonly string[],
  deps: Pick<LandDeps, "changedPaths">,
): Promise<string | undefined> {
  const hold = (why: string): string => {
    trace(`lean ${branch} land: held, ${why}`);
    return `${SUBJECT} ${why}`;
  };
  const read = await deps.changedPaths(repoRoot, branch, head);
  // A run with a base of its own is held against that first: its PR can have been moved to the mainline.
  const moved =
    run.callerBase === undefined ? undefined : targetProblem(ev, run.callerBase, "base");
  const target = moved ?? (read.ok ? targetProblem(ev, read.mainline) : undefined);
  if (target !== undefined)
    return hold(`a person merges this PR: ${await published(repoRoot, target)}`);
  let held: string[];
  try {
    held = await personMergedPaths(
      repoRoot,
      run.baseSha,
      read.ok ? read.paths : [],
      protectedPaths,
    );
  } catch (err) {
    return hold(
      `a person merges this PR: the root documents at the run's base could not be read (${messageOf(err)})`,
    );
  }
  if (read.ok && held.length === 0) return undefined;
  const what = await published(
    repoRoot,
    read.ok ? [...new Set(held)].sort().join(", ") : read.unreadable,
  );
  return hold(
    read.ok
      ? `a person merges a change to ${what}, whatever grants the run`
      : `the paths this change touches could not be read (${what})`,
  );
}
