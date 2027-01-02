/** Bounded inspection of links that a recursive search may follow. */

import { lstatSync, readdirSync } from "node:fs";
import path from "node:path";
import { isInside, resolveLikeOs } from "./write-fence-path.ts";

const MAX_DEPTH = 32;
const MAX_ENTRIES = 4096;

function realPath(raw: string): string | undefined {
  try {
    return resolveLikeOs(raw);
  } catch {
    return undefined;
  }
}

/** Whether a traversal can leave the allowed roots through a nested symlink. */
export function traversalEscapes(
  root: string,
  allowed: readonly string[],
  isRefused: (target: string) => boolean,
): boolean {
  let entries = 0;
  const visited = new Set<string>();
  const walk = (current: string, depth: number, start = false): boolean => {
    if (depth > MAX_DEPTH || entries > MAX_ENTRIES) return true;
    let stat: ReturnType<typeof lstatSync>;
    try {
      stat = lstatSync(current);
    } catch {
      return !start;
    }
    if (stat.isSymbolicLink()) {
      const target = realPath(current);
      if (target === undefined || isRefused(target)) return true;
      if (!allowed.some((allowedRoot) => isInside(target, allowedRoot))) return true;
      // The target is allowed, but its own subtree can contain another escaping link.
      return walk(target, depth + 1);
    }
    if (!stat.isDirectory()) return false;
    const real = realPath(current);
    if (real === undefined) return true;
    if (visited.has(real)) return false;
    visited.add(real);
    let names: string[];
    try {
      names = readdirSync(current);
    } catch {
      return true;
    }
    for (const name of names) {
      entries++;
      if (walk(path.join(current, name), depth + 1)) return true;
    }
    return false;
  };
  return walk(root, 0, true);
}
