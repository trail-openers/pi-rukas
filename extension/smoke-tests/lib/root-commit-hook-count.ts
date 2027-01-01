/** Count hooks relative to the set that does not carry the root-commit rule.
 * Also supplies a scratch repository for hook rows unrelated to that rule. */

import { execFileSync } from "node:child_process";
import { gitTestEnv, trackedTempDir } from "./git-test-env.ts";

export type CountHandler = (event: unknown, ctx: unknown) => unknown;

let scratch: string | undefined;

/** A real repository outside the protected checkout for unrelated hook rows. */
export function scratchRepoRoot(): string {
  if (scratch !== undefined) return scratch;
  const dir = trackedTempDir("pi-ens-root-commit-scratch-");
  execFileSync("git", ["init", "-q", "--initial-branch=main"], {
    cwd: dir,
    env: gitTestEnv(),
  });
  scratch = dir;
  return scratch;
}

function protectedMainRoot(): string {
  const listing = execFileSync("git", ["worktree", "list", "--porcelain"], {
    cwd: process.cwd(),
    encoding: "utf8",
    env: gitTestEnv(),
  });
  const root = listing
    .split("\n")
    .find((line) => line.startsWith("worktree "))
    ?.slice("worktree ".length);
  if (root === undefined || root === "") throw new Error("the checkout has no main worktree");
  return root;
}

/** Handlers which do not identify themselves as the root-checkout commit guard. */
export async function rootCommitGuardBaseline(
  handlers: readonly CountHandler[],
): Promise<CountHandler[]> {
  const cwd = protectedMainRoot();
  const command = "git add -A";
  const scratchKeys = ["PI_ENSEMBLE_WRITE_SCRATCH", "PI_ENSEMBLE_CHILD_TMP"] as const;
  const saved = new Map<string, string | undefined>();
  for (const key of scratchKeys) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  const previousLoop = process.env.PI_ENSEMBLE_REFUSAL_LOOP;
  process.env.PI_ENSEMBLE_REFUSAL_LOOP = "0";
  try {
    const kept: CountHandler[] = [];
    for (const handler of handlers) {
      let reason = "";
      try {
        const result = (await handler(
          { toolName: "bash", toolCallId: "count", input: { command } },
          { cwd },
        )) as { reason?: unknown } | undefined;
        reason = typeof result?.reason === "string" ? result.reason : "";
      } catch {
        // A throwing non-root handler still belongs to the baseline.
      }
      if (!reason.includes("root-checkout commit guard")) kept.push(handler);
    }
    return kept;
  } finally {
    if (previousLoop === undefined) delete process.env.PI_ENSEMBLE_REFUSAL_LOOP;
    else process.env.PI_ENSEMBLE_REFUSAL_LOOP = previousLoop;
    for (const key of scratchKeys) {
      const value = saved.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}
