/** Resolve a git target to the protected main worktree, a linked worktree, or elsewhere. */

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
import type { Word } from "./write-fence-bash-lex.ts";
import { isInside } from "./write-fence-path.ts";

export type CheckoutLocationAnswer = "main" | "linked" | "outside" | "unresolved";

export interface WorktreeRecord {
  path: string;
  branch?: string;
}

export interface CheckoutLocationResolution {
  answer: CheckoutLocationAnswer;
  toplevel?: string;
  why?: string;
  /** Main checkout first, followed by linked worktrees in git's listing order. */
  worktrees?: WorktreeRecord[];
  branches?: string[];
}

function branchName(ref: string): string {
  return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
}

async function readWorktrees(ask: GitAsk, dir: string): Promise<WorktreeRecord[] | undefined> {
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

async function askGitDir(ask: GitAsk, cwd: string, named?: string): Promise<string | undefined> {
  try {
    const result = await ask("git", {
      argv: ["rev-parse", "--git-dir"],
      cwd,
      env: named === undefined ? namedAskEnv() : { ...namedAskEnv(), GIT_DIR: named },
      timeout: GIT_TARGET_TIMEOUT_MS,
      maxBuffer: 1024 * 1024,
    });
    const answer = result.stdout.trim();
    if (answer === "") return undefined;
    return real(path.isAbsolute(answer) ? path.normalize(answer) : path.resolve(cwd, answer));
  } catch {
    return undefined;
  }
}

function unresolved(why: string): CheckoutLocationResolution {
  return { answer: "unresolved", why };
}

function withRecords(
  answer: CheckoutLocationAnswer,
  toplevel: string,
  records: WorktreeRecord[],
): CheckoutLocationResolution {
  return {
    answer,
    toplevel,
    worktrees: records,
    branches: records.flatMap((record) => (record.branch === undefined ? [] : [record.branch])),
  };
}

/** Resolve one invocation without collapsing the main checkout and its linked worktrees. */
export async function resolveCheckoutLocation(
  call: GitCallFound,
  cwd: string,
  ask: GitAsk,
  env: NodeJS.ProcessEnv = process.env,
  context: GuardContext = { protectedRoot: () => process.cwd() },
): Promise<CheckoutLocationResolution> {
  const located = targetDirectory(call, cwd, env);
  if (located.dir === undefined) {
    return unresolved(located.why ?? "the target directory is unknown");
  }
  const target = real(located.dir);
  if (target === undefined) return unresolved("the target directory could not be resolved");
  const protectedRootValue = context.protectedRoot();
  const protectedRoot = protectedRootValue === "" ? undefined : real(protectedRootValue);
  if (protectedRoot === undefined || protectedRoot === "") {
    return unresolved("the protected checkout could not be located");
  }
  const records = await readWorktrees(ask, protectedRoot);
  if (records === undefined) return unresolved("the checkout's worktree list could not be read");

  if (located.named === true) {
    const admin = target;
    // A named git-dir is validated before it can be called outside. In
    // particular, a plain directory is not evidence of a scratch repository.
    const namedAdmin = await askGitDir(ask, located.runDir ?? cwd, admin);
    if (namedAdmin === undefined) return unresolved("git named no repository for that directory");
    for (const [index, record] of records.entries()) {
      const gitdir = await askGitDir(ask, record.path);
      if (gitdir === undefined) return unresolved("a worktree's git directory could not be read");
      if (gitdir === namedAdmin) {
        return withRecords(index === 0 ? "main" : "linked", record.path, records);
      }
    }
    return withRecords("outside", path.dirname(namedAdmin), records);
  }

  // Do not apply the shared-config discovery ceiling here. The protected root
  // itself is often the directory git is asked about, and a ceiling at its
  // parent would make that question fail instead of identifying the main tree.
  const asked = await askToplevel(ask, target, false, namedAskEnv());
  if (asked.toplevel === undefined) {
    return unresolved(asked.why ?? "git named no repository");
  }
  const top = real(asked.toplevel);
  if (top === undefined) return unresolved("the repository git named could not be resolved");
  const matched = records.find((record) => record.path === top);
  if (matched !== undefined) {
    return withRecords(matched === records[0] ? "main" : "linked", top, records);
  }
  // A .git file can make git report a different toplevel while using one of
  // the checkout's administrative directories. Compare those directories too;
  // a path-only match would call such a write outside.
  const admin = await askGitDir(ask, target);
  if (admin === undefined) return unresolved("git named no administrative directory");
  for (const [index, record] of records.entries()) {
    const gitdir = await askGitDir(ask, record.path);
    if (gitdir === undefined) return unresolved("a worktree's git directory could not be read");
    if (gitdir === admin) {
      return withRecords(index === 0 ? "main" : "linked", record.path, records);
    }
  }
  return withRecords("outside", top, records);
}

function optionValue(call: GitCallFound, name: string): Word | undefined {
  let value: Word | undefined;
  for (let i = 0; i < call.args.length; i++) {
    const word = call.args[i];
    if (word === undefined) continue;
    if (word.text === name) value = call.args[i + 1];
    if (word.text.startsWith(`${name}=`)) {
      value = { ...word, text: word.text.slice(name.length + 1) };
    }
  }
  return value;
}

/** Whether an index or work-tree override makes an add/commit write into main. */
export function indexOverrideTargetsMain(
  call: GitCallFound,
  cwd: string,
  env: NodeJS.ProcessEnv,
  location: CheckoutLocationResolution,
): boolean {
  const main = location.worktrees?.[0];
  const located = targetDirectory(call, cwd, env);
  if (main === undefined || located.runDir === undefined) return true;
  const mainPath = real(main.path);
  if (mainPath === undefined) return true;
  const insideMain = (word: Word | undefined): boolean => {
    if (word === undefined || (word.text === "" && !word.dyn)) return false;
    if (word.dyn || word.glob === true) return true;
    const resolved = real(
      path.isAbsolute(word.text)
        ? path.normalize(word.text)
        : path.resolve(located.runDir ?? cwd, word.text),
    );
    return resolved === undefined || isInside(resolved, mainPath);
  };
  // The scanner has already applied env -i/-u and command-local assignments.
  // Falling back to the ambient value here would resurrect an override that the
  // command explicitly cleared.
  const index = call.env.GIT_INDEX_FILE;
  if (insideMain(index)) return true;
  const workTree = call.env.GIT_WORK_TREE ?? optionValue(call, "--work-tree");
  return insideMain(workTree);
}

/** Resolve a directory itself, for dispatch-time cwd checks. */
export async function resolveDirectoryLocation(
  cwd: string,
  ask: GitAsk,
  env: NodeJS.ProcessEnv = process.env,
  context: GuardContext = { protectedRoot: () => process.cwd() },
): Promise<CheckoutLocationResolution> {
  return resolveCheckoutLocation(
    { args: [], chdir: [], env: {}, dyn: false, unlexable: false },
    cwd,
    ask,
    env,
    context,
  );
}
