import { closesFenceLine } from "./lean/spec.ts";

/**
 * The fence shapes the `pi-spec v1` renamer recognises, kept out of the module
 * under test. The closing rule is `lean/spec.ts`'s, imported rather than restated.
 */
const SP = String.fromCharCode(32);
const BT = String.fromCharCode(96);
const TI = String.fromCharCode(126);

/** Leading spaces, at most 3 (CommonMark still reads the line as a fence). */
function fenceIndent(line: string): number {
  let n = 0;
  while (n < 3 && line[n] === SP) n++;
  return n;
}

/** The run of `c` starting at `at`, or "" when the line does not start a run. */
function fenceRunAt(line: string, at: number): string {
  const c = line[at];
  if (c !== BT && c !== TI) return "";
  let n = at;
  while (n < line.length && line[n] === c) n++;
  return line.slice(at, n);
}

/** The info string of an opening fence line, trimmed; "" when it is not one. */
function openingFence(line: string): { run: string; indent: number; rest: string } | undefined {
  const indent = fenceIndent(line);
  const run = fenceRunAt(line, indent);
  if (run.length < 3) return undefined;
  return { run, indent, rest: line.slice(indent + run.length).trim() };
}

/** True when `line` is an opening fence whose info string is exactly `info`. */
export function opensFenceWith(line: string, info: string): boolean {
  const f = openingFence(line);
  return f !== undefined && f.rest === info;
}

/** An opening fence line's prefix up to and including its run, for rewriting. */
export function fencePrefix(line: string): string {
  const f = openingFence(line);
  return f === undefined ? line : line.slice(0, f.indent + f.run.length);
}

/**
 * For each line, whether it stands at depth 0: outside every fence's content. The
 * fence state is tracked the way `lean/spec.ts`'s `fencedBlocks` tracks it (any opener
 * at depth 0 opens, {@link closesFenceLine} closes), so a line this calls nested is
 * quoted text to every reader. An opener is at depth 0; its content and closer are not.
 *
 * The callers split on a bare LF to keep every byte, so a CRLF body hands in lines that
 * end in CR. The readers split on CRLF and never see it, so one trailing CR is dropped
 * before the fence tests: without that a closer never closes and the two disagree.
 *
 * A fence left open runs to the end of the body, as it does for the readers.
 */
export function depthZeroLines(lines: readonly string[]): boolean[] {
  let open: { char: string; len: number } | undefined;
  return lines.map((raw) => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (open) {
      if (closesFenceLine(line, open.char, open.len)) open = undefined;
      return false;
    }
    const f = openingFence(line);
    if (f !== undefined) open = { char: f.run[0] as string, len: f.run.length };
    return true;
  });
}

/**
 * The body with every line that OPENS a fence of info `from` relabelled to `to`. With
 * `withArgs`, an info string that is `from` followed by a space and more is relabelled
 * too, and what follows `from` is kept.
 *
 * Fence-aware: only an opener at depth 0 ({@link depthZeroLines}) is rewritten, so a
 * `from` line quoted INSIDE another fence's content passes through verbatim, inert as
 * the readers already see it. A closing fence and every other byte are kept verbatim.
 */
export function neutraliseFenceInfo(
  body: string,
  from: string,
  to: string,
  withArgs = false,
): string {
  const lines = body.split("\n");
  const top = depthZeroLines(lines);
  return lines
    .map((line, i) => {
      if (top[i] !== true) return line;
      const rest = openingFence(line)?.rest;
      if (rest === undefined) return line;
      const opens = rest === from || (withArgs && rest.startsWith(`${from}${SP}`));
      return opens ? `${fencePrefix(line)}${to}${rest.slice(from.length)}` : line;
    })
    .join("\n");
}
