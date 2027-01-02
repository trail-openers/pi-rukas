/** Filesystem expansion for the unquoted glob segments in a search root. */

import { readdirSync } from "node:fs";
import path from "node:path";

const GLOB = /[*?[]/;

function hasGlob(segment: string): boolean {
  return GLOB.test(segment);
}

function escapeRegex(text: string): string {
  return text.replace(/[\\^$.|+(){}?]/g, "\\$&");
}

/** Translate one path segment; undefined means its pattern cannot be judged. */
function segmentRegex(segment: string): RegExp | undefined {
  let out = "^";
  for (let i = 0; i < segment.length; i++) {
    const char = segment[i] ?? "";
    if (char === "*") out += ".*";
    else if (char === "?") out += ".";
    else if (char === "[") {
      const end = segment.indexOf("]", i + 1);
      if (end < 0) return undefined;
      let content = segment.slice(i + 1, end);
      if (content.startsWith("!")) content = `^${content.slice(1)}`;
      out += `[${content.replace(/\\/g, "\\\\")}]`;
      i = end;
    } else out += escapeRegex(char);
  }
  try {
    return new RegExp(`${out}$`);
  } catch {
    return undefined;
  }
}

/**
 * Expand slash-separated glob segments. The caller resolves every resulting
 * path with safeResolve. Undefined means the pattern could not be read; an
 * empty array means no match.
 */
export function globMatches(pattern: string, cwd: string): string[] | undefined {
  const absolute = path.isAbsolute(pattern);
  let bases = [absolute ? path.sep : path.resolve(cwd)];
  for (const segment of pattern.split(path.sep)) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      bases = bases.map((base) => path.dirname(base));
      continue;
    }
    if (segment.includes("**")) return undefined;
    if (!hasGlob(segment)) {
      bases = bases.map((base) => path.join(base, segment));
      continue;
    }
    const regex = segmentRegex(segment);
    if (regex === undefined) return undefined;
    const next: string[] = [];
    for (const base of bases) {
      let entries: string[];
      try {
        entries = readdirSync(base);
      } catch {
        return undefined;
      }
      for (const entry of entries) {
        if (entry.startsWith(".") && !segment.startsWith(".")) continue;
        if (regex.test(entry)) next.push(path.join(base, entry));
      }
    }
    bases = next;
  }
  return bases;
}
