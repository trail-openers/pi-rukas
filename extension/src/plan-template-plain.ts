/**
 * The escapers behind `plan --template` (plan-template.ts): a contract's caller text
 * written as one plain paragraph (`plainLine`), and drafted prose with every `<` outside
 * code written as `&lt;` (`escapeProse`), read through the fences GitHub sees (`proseFences`).
 */
import { closesFenceLine, normalizeProse } from "./lean/spec.ts";

/**
 * Format characters (`\p{Cf}`: bidi, zero-width, joiners, the BOM, tag characters), the
 * line and paragraph separators and NUL, as the template parser refuses them. A joiner goes
 * too, so an emoji ZWJ sequence is shown as the emoji it joins, one after the other.
 */
const HIDDEN = /[\p{Cf}\u2028\u2029]/gu;

/**
 * Text without its hidden characters (`HIDDEN`). Drafted prose is read so (plan-template.ts),
 * fenced code too: a U+2028 is no line end on GitHub, yet JS's `.` stops at it, and a
 * format character can stand where a reader looks for a space or a backtick.
 */
export function stripHidden(text: string): string {
  return text.replace(HIDDEN, "").replaceAll("\u0000", "");
}

/**
 * Caller text as one plain paragraph, the hidden characters (`HIDDEN`) stripped first:
 * every `&` and `<` as an entity, inside code spans too (where they show as `&amp;` and
 * `&lt;`), and a line-start marker escaped, so it opens no heading, list,
 * quote, fence or link definition and opens or closes no fold or comment.
 */
export function plainLine(text: string): string {
  return normalizeProse(stripHidden(text))
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replace(/^(\d{1,9})([.)])/, "$1\\$2")
    .replace(/^([#>+\-*_=|[]|`{3,}|~{3,})/, "\\$1");
}

/**
 * A fence opener: up to three spaces, a run, and (for backticks) an info string without a
 * backtick. The lookahead reads the whole rest of the line (the `s` flag: without it `.`
 * stops at U+2028 and U+2029, where GitHub does not end a line).
 */
const FENCE_OPEN = /^( {0,3})(`{3,}(?!.*`)|~{3,})/s;

/**
 * A fence run this reading does not follow: after list markers or quote prefixes (a
 * fence inside that list item or quote), or indented four columns or more (perhaps a
 * deeper list item's). Its lookahead reads the whole line too (the `s` flag).
 */
const CONTAINED_RUN = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+|>[ \t]*)*(?:`{3,}(?!.*`)|~{3,})/s;

/** The prose's fences as GitHub reads them: the fenced lines, and a fence left open or read two ways. */
export interface ProseFences {
  fenced: boolean[];
  /** The 1-based line of a fence that never closes. */
  open?: number;
  /**
   * The 1-based line of an indented fence (perhaps a list item's) that holds a line
   * indented less, or a fence run indented four or more, or whose closer is indented
   * less: a list can end it there, or close it, where this reading does not.
   */
  ambiguous?: number;
  /**
   * The 1-based line, outside fenced code, of a fence run on a list item's or a quote's
   * line, or indented four columns or more: a fence this reading does not follow.
   */
  contained?: number;
}

/** Leading spaces of a line. */
const indentOf = (line: string) => /^ */.exec(line)?.[0].length ?? 0;

/**
 * Read the fences in `lines`: an opener (no more than three spaces in) and its closer
 * (same character, as long or longer) are fenced. Every other fence run outside them is
 * `contained`, and the first one wins.
 */
export function proseFences(lines: readonly string[]): ProseFences {
  const fenced = lines.map(() => false);
  let ambiguous: number | undefined;
  let contained: number | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const m = FENCE_OPEN.exec(line);
    if (!m) {
      if (CONTAINED_RUN.test(line)) contained ??= i + 1;
      continue;
    }
    const indent = (m[1] as string).length;
    const run = m[2] as string;
    const close = lines.findIndex(
      (l, j) => j > i && closesFenceLine(l, run[0] as string, run.length),
    );
    const end = close < 0 ? lines.length - 1 : close;
    for (let j = i; j <= end; j++) fenced[j] = true;
    const inner = lines.slice(i + 1, close < 0 ? undefined : close);
    const odd =
      (close >= 0 && indentOf(lines[close] as string) < indent) ||
      inner.some(
        (l) => (l.trim() !== "" && indentOf(l) < indent) || /^ {4,}(`{3,}|~{3,}) *$/.test(l),
      );
    if (indent > 0 && odd) ambiguous ??= i + 1;
    if (close < 0) return { fenced, open: i + 1, ambiguous, contained };
    i = close;
  }
  return { fenced, ambiguous, contained };
}

/**
 * Drafted prose with every `<` outside fenced code written as `&lt;`, code spans
 * included (where it shows as `&lt;`), so no HTML block, comment, fold or tag forms from
 * it and no HTML block hides a fence. `&` stays as written: with no `<` left an entity
 * only ever shows a character. A fence's lines stay as written. CR is LF already
 * (plan-template.ts reads the prose so).
 */
export function escapeProse(text: string): string {
  const lines = text.split("\n");
  const { fenced } = proseFences(lines);
  return lines.map((l, i) => (fenced[i] ? l : l.replaceAll("<", "&lt;"))).join("\n");
}
