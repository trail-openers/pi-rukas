/**
 * The protected checkout's main worktree, its linked worktrees, or another
 * repository. This is the location answer the root-commit guard needs; the
 * shared-config resolver's three-valued answer deliberately keeps main and
 * linked worktrees together.
 *
 * The directory and git questions are the same ones used by
 * `git-config-target.ts`: `targetDirectory` applies every `-C` and git-dir
 * override. These questions omit the discovery ceiling because the process may
 * be in a nested directory, where a ceiling at its parent would hide the
 * checkout root. A named git-dir is mapped to its worktree through
 * `rev-parse --git-dir`, rather than treating the admin directory's parent as a
 * worktree (linked worktrees keep theirs below the main `.git` directory).
 */

import path from "node:path";
import {
  GIT_TARGET_TIMEOUT_MS,
  type GitAsk,
  type GuardContext,
  askToplevel,
  namedAskEnv,
  real,
  targetDirectory,
} from "./git-config-target.ts";
import type { GitCallFound } from "./git-config-write-classify.ts";
import { isInside } from "./write-fence-path.ts";

/** The four location answers, including the main/linked distinction. */
export type CheckoutLocationAnswer = "main" | "linked" | "outside" | "unresolved";

/** A resolved repository and, when it could be read, its checked-out branches. */
export interface CheckoutLocationResolution {
  answer: CheckoutLocationAnswer;
  toplevel?: string;
  why?: string;
  /** Branch names from `git worktree list --porcelain`, without refs/heads/. */
  branches?: string[];
  /** The same records, so callers can track which worktree currently holds a branch. */
  worktrees?: WorktreeRecord[];
}

export interface WorktreeRecord {
  path: string;
  branch?: string;
}

function branchName(ref: string): string {
  return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
}

/** Read the protected checkout's worktree paths and checked-out branch names. */
async function worktrees(ask: GitAsk, dir: string): Promise<WorktreeRecord[] | undefined> {
  let stdout: string;
  try {
    const result = await ask("git", {
      argv: ["worktree", "list", "--porcelain"],
      cwd: dir,
      env: namedAskEnv(),
      timeout: GIT_TARGET_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    stdout = result.stdout;
  } catch {
    return undefined;
  }
  const records: WorktreeRecord[] = [];
  let current: WorktreeRecord | undefined;
  for (const line of stdout.split("\n")) {
    if (line.startsWith("worktree ")) {
      const resolved = real(line.slice("worktree ".length).trim());
      if (resolved === undefined) return undefined;
      current = { path: resolved };
      records.push(current);
    } else if (current !== undefined && line.startsWith("branch ")) {
      current.branch = branchName(line.slice("branch ".length).trim());
    }
  }
  return records.length === 0 ? undefined : records;
}

/** Ask git for the admin directory named by --git-dir/GIT_DIR. */
async function askGitDir(ask: GitAsk, dir: string): Promise<string | undefined> {
  try {
    const result = await ask("git", {
      argv: ["rev-parse", "--git-dir"],
      cwd: dir,
      env: namedAskEnv(),
      timeout: GIT_TARGET_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    const answer = result.stdout.trim();
    if (answer === "") return undefined;
    return real(path.isAbsolute(answer) ? path.normalize(answer) : path.resolve(dir, answer));
  } catch {
    return undefined;
  }
}

/** The admin directory of one worktree, used to identify a named git-dir. */
async function worktreeGitDir(ask: GitAsk, record: WorktreeRecord): Promise<string | undefined> {
  return askGitDir(ask, record.path);
}

function unresolved(why: string): CheckoutLocationResolution {
  return { answer: "unresolved", why };
}

/**
 * Resolve one git invocation to main, linked, outside, or unresolved.
 *
 * A discovered repository is identified by its toplevel. A repository named
 * with --git-dir/GIT_DIR is identified by its admin directory and the matching
 * worktree record. The protected root may itself be a linked worktree: the
 * worktree listing still names the repository's main checkout first, and that
 * main checkout is the one protected here.
 */
export async function resolveCheckoutLocation(
  call: GitCallFound,
  cwd: string,
  ask: GitAsk,
  env: NodeJS.ProcessEnv = process.env,
  context: GuardContext = { protectedRoot: () => process.cwd() },
): Promise<CheckoutLocationResolution> {
  const located = targetDirectory(call, cwd, env);
  if (located.dir === undefined)
    return unresolved(located.why ?? "the target directory is unknown");
  const target = real(located.dir);
  if (target === undefined) return unresolved("the target directory could not be resolved");
  const protectedRoot = real(context.protectedRoot());
  if (protectedRoot === undefined || protectedRoot === "") {
    return unresolved("the protected checkout could not be located");
  }

  const records = await worktrees(ask, protectedRoot);
  if (records === undefined) return unresolved("the checkout's worktree list could not be read");
  const branches = records.flatMap((record) =>
    record.branch === undefined ? [] : [record.branch],
  );

  if (located.named === true) {
    const admin = await askGitDir(ask, target);
    if (admin === undefined) return unresolved("git named no repository for that directory");
    for (const [index, record] of records.entries()) {
      const gitdir = await worktreeGitDir(ask, record);
      if (gitdir === undefined) return unresolved("a worktree's git directory could not be read");
      if (admin === gitdir) {
        return {
          answer: index === 0 ? "main" : "linked",
          toplevel: record.path,
          branches,
          worktrees: records,
        };
      }
    }
    return { answer: "outside", toplevel: path.dirname(admin), branches, worktrees: records };
  }

  const asked = await askToplevel(ask, target, false, namedAskEnv());
  if (asked.toplevel === undefined) {
    return unresolved(asked.why ?? "git named no repository");
  }
  const top = real(asked.toplevel);
  if (top === undefined) return unresolved("the repository git named could not be resolved");
  // Match the repository toplevel, not a path prefix. A plain subdirectory of
  // the main checkout resolves to the main toplevel; a separate clone nested
  // below it (the proof reviewer's scratch layout) resolves to its own toplevel
  // and is outside the protected checkout. Linked worktrees may themselves be
  // nested below the main checkout, so their records must be matched too.
  const matched = records.find((record) => top === record.path);
  if (matched !== undefined) {
    return {
      answer: matched === records[0] ? "main" : "linked",
      toplevel: top,
      branches,
      worktrees: records,
    };
  }
  return { answer: "outside", toplevel: top, branches, worktrees: records };
}

/** Whether an index override writes inside the protected MAIN worktree. */
export function indexOverrideTargetsMain(
  call: GitCallFound,
  cwd: string,
  env: NodeJS.ProcessEnv,
  location: CheckoutLocationResolution,
): boolean {
  const index =
    call.env.GIT_INDEX_FILE ??
    (env.GIT_INDEX_FILE === undefined ? undefined : { text: env.GIT_INDEX_FILE, dyn: false });
  if (index === undefined || (index.text === "" && !index.dyn)) return false;
  if (index.dyn || index.glob) return true;
  const located = targetDirectory(call, cwd, env);
  const main = location.worktrees?.[0];
  if (located.runDir === undefined || main === undefined) return true;
  const mainPath = real(main.path);
  const indexPath = real(
    path.isAbsolute(index.text)
      ? path.normalize(index.text)
      : path.resolve(located.runDir, index.text),
  );
  if (mainPath === undefined || indexPath === undefined) return true;
  return isInside(indexPath, mainPath);
}

/** Resolve a directory itself, for dispatch-time cwd checks. */
export async function resolveDirectoryLocation(
  cwd: string,
  ask: GitAsk,
  env: NodeJS.ProcessEnv = process.env,
  context: GuardContext = { protectedRoot: () => process.cwd() },
): Promise<CheckoutLocationResolution> {
  const call: GitCallFound = {
    args: [],
    chdir: [],
    env: {},
    dyn: false,
    unlexable: false,
  };
  return resolveCheckoutLocation(call, cwd, ask, env, context);
}
