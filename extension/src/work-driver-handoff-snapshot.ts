/**
 * work-driver-handoff-snapshot — the scrubber every printed verdict passes
 * through: text written at park time (cap evidence, git errors) must never
 * name a worktree the handoff teardown removed.
 */

import type { WorkState } from "./workflow-state.ts";

/** The handoff teardown removed the tree recorded at `path`. */
export const removedAtHandoff = (ps: WorkState["pipelineState"], path: string | undefined) =>
  path !== undefined && ps.handoffSnapshot?.removedWorktrees?.includes(path) === true;

/**
 * `text` with each recorded path the handoff teardown removed replaced, so text
 * written at park time (cap evidence, git errors) never names a tree that is gone.
 */
export function withoutRemovedTrees(ps: WorkState["pipelineState"], text: string): string {
  let out = text;
  for (const p of ps.handoffSnapshot?.removedWorktrees ?? []) {
    // Whole paths only: a removed `issue-9-a` must not rewrite a retained `issue-9-ab`.
    const whole = new RegExp(`${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "g");
    out = out.replace(whole, "(a worktree the handoff removed)");
  }
  return out;
}

/** One line for the trace: stderr when git gave it, else the error's own message. */
export function readError(err: unknown): string {
  const e = err as Error & { stderr?: string };
  const text = `${e.stderr ?? ""}`.trim() || e.message || "unknown error";
  return text.replace(/\s+/g, " ").slice(0, 160);
}
