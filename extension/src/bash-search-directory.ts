/**
 * bash-search-directory — directory and token-walk helpers for the search reader.
 *
 * These helpers keep the shell reading Pi-free: a directory is known only when
 * it can be resolved without guessing at a run-time expansion.
 */

import path from "node:path";
import type { Tok, Word } from "./write-fence-bash-lex.ts";
import { resolveLikeOs } from "./write-fence-path.ts";

/** Whether a simple command changes the directory environment at runtime. */
export function changesDirectoryEnvironment(words: Word[]): boolean {
  return words.some((word) => /^(?:HOME|CDPATH)=/.test(word.text));
}

/** Resolve a directory word without guessing at a dynamic expansion. */
export function directoryOf(
  word: Word,
  dir: string | undefined,
  env: NodeJS.ProcessEnv,
): string | undefined {
  if (word.dyn) return undefined;
  const text = word.text;
  if (!path.isAbsolute(text) && dir === undefined) return undefined;
  const base = dir ?? path.sep;
  const absolute = path.isAbsolute(text)
    ? text
    : base.endsWith(path.sep)
      ? base + text
      : `${base}${path.sep}${text}`;
  try {
    return resolveLikeOs(absolute);
  } catch {
    return undefined;
  }
}

/** The simple-command step containing a substitution's token. */
export function substitutionStep(toks: Tok[], target: number): number {
  let step = 0;
  for (let i = 0; i < target; i++) {
    const token = toks[i];
    if (token?.kind === "op" && ![">", "<", "dup", "<<", "<<<"].includes(token.text)) step += 2;
  }
  return step;
}
