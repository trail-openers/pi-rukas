import type { ForgeType } from "./forge-detect.ts";

/**
 * The ONE author reader for a forge reply row.
 *
 * `forge-overflow.ts` owns it because `forge-overflow.ts` and `forge-issue-text.ts` share it: the overflow read is the only reader whose
 * answer depends on who wrote a row: the body is the author's, the overflow comment
 * is ours, and "ours" is decided by what the FORGE says about the note's author, not
 * by the note's text. Both sides of the read — the issue's own row and the thread's
 * rows — ask this one function, so the comparison can never be made against an
 * author one reader spelled one way and the other reader spelled another.
 *
 * The per-forge field names are the shape, not a choice: GitHub answers `login`,
 * GitLab answers `username`. A plain string is tolerated on either forge because a
 * view row and a note row do not always spell the author the same way, and a row
 * whose author cannot be read contributes nothing rather than guessing.
 */
export function authorNameOf(forge: ForgeType, row: unknown): string | undefined {
  if (typeof row !== "object" || row === null) return undefined;
  const a = (row as Record<string, unknown>).author;
  const key = forge === "github" ? "login" : "username";
  if (typeof a === "string") return a === "" ? undefined : a;
  if (typeof a !== "object" || a === null) return undefined;
  const named = (a as Record<string, unknown>)[key];
  return typeof named === "string" && named !== "" ? named : undefined;
}
