/** Shell forms the deletion reader must not mistake for plain words. */

import path from "node:path";
import type { Word } from "./write-fence-bash-lex.ts";
import { stripPrefix } from "./write-fence-bash-split.ts";
import { isInside, safeResolve } from "./write-fence-path.ts";

/** The bodies of `alias NAME=BODY` definitions, with their dynamic flags intact. */
export function aliasBodies(args: Word[]): Word[] {
  const bodies: Word[] = [];
  for (const arg of args) {
    if (arg.text.startsWith("-")) continue;
    const equals = arg.text.indexOf("=");
    if (equals < 0) continue;
    bodies.push({ ...arg, text: arg.text.slice(equals + 1) });
  }
  return bodies;
}

/** The directory a wrapped command runs in after its own `env -C` options. */
export function commandDirectory(words: Word[], cwd: string): string {
  return stripPrefix(words).chdir.reduce(
    (dir, word) =>
      word.dyn ? dir : (safeResolve(path.resolve(dir, word.text)) ?? path.resolve(dir, word.text)),
    cwd,
  );
}

/** Whether a deletion name is the link or lies below a link created by this call. */
export function throughCreatedLink(target: string | undefined, links: readonly string[]): boolean {
  if (target === undefined) return false;
  const absolute = path.resolve(target);
  return links.some((link) => isInside(absolute, link));
}
