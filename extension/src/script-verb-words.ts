/**
 * script-verb-words — the word-level helpers a script operand is read with (#2359).
 *
 * `script-publish-verbs.ts` reads an interpreter's operand and asks it the commit
 * question; `public-hygiene-publish-shapes.ts` owns that question. The three helpers
 * here are the vocabulary both need — how to strip a run's delimiting quotes, what
 * counts as a runner prefix, and where git reads its verb — and they sit in their own
 * leaf module because the shapes module cannot import the shared segmenter:
 * `public-hygiene-plumbing.ts` reaches the shapes through the commit-flag reader, so
 * importing that way round would close an import cycle.
 */

import { isGitProgramWord } from "./public-hygiene-target.ts";

/**
 * The process wrappers `unwrap` (`bash-destructive-write.ts`) strips, as a
 * text-level skip list — the same boundary the scan's argv readers see, asked of
 * text that may never have become argv.
 */
const WRAPPER_WORDS = new Set([
  "sudo",
  "env",
  "timeout",
  "nohup",
  "watch",
  "xargs",
  "exec",
  "nice",
  "command",
]);

/** A process wrapper or runner prefix word (`sudo`, `env`, `oo`, `KEY=value`). */
export function isPrefixWord(w: string): boolean {
  if (w === "oo") return true;
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) return true;
  return WRAPPER_WORDS.has(w.split("/").pop() ?? "");
}

/**
 * The quotes DELIMITING a run, if the word is one — otherwise the word itself.
 *
 * `stripQuotedSegments` (`bash-command-parser.ts`) is the sibling that DELETES
 * quoted runs, and deleting is right for a matcher that must not read prose as a
 * verb — wrong for this one, whose whole job is to tell `commit` as git's verb
 * from `commit` inside a message. Here a quoted run keeps its content: the word
 * still carries the space the shell would have removed, which is what makes
 * `… -m "commit the wip"` an operand and not the verb.
 */
export function stripQuotes(w: string): string {
  const c = w[0];
  if ((c !== "'" && c !== '"') || w.length < 2) return w;
  return w.endsWith(c) ? w.slice(1, -1) : w;
}
