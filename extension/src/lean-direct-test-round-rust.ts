/**
 * lean-direct-test-round-rust — which Rust source changes a test round may keep. In a Rust project most
 * tests live inline, in `#[cfg(test)]` items of the `src` files, so a test round that adds a test there
 * changes a source file. Such a change is a test change when every hunk of it lies inside a
 * `#[cfg(test)]` item on both sides (the span finder of `lean-direct-parts-rust.ts`, the one that
 * refuses breaks inside test code), or when the file is loaded only by a `#[cfg(test)] mod x;`. Any hunk
 * outside such an item is product code, and the round is dropped as before.
 */
import { loadsAsTest, moduleParents, testSpans } from "./lean-direct-parts-rust.ts";
import { gitQuiet } from "./lean/specify-reset.ts";
import type { ExecFn } from "./worktree.ts";

/** One hunk of a `-U0` diff: the changed lines on each side, 1-based, with their counts. */
export interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
}

/** The hunks of a zero context diff of one file. */
export function zeroContextHunks(diff: string): Hunk[] {
  const out: Hunk[] = [];
  for (const m of diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const n = (v: string | undefined, dflt: number) => (v === undefined ? dflt : Number(v));
    out.push({
      ...{ oldStart: n(m[1], 0), oldCount: n(m[2], 1) },
      ...{ newStart: n(m[3], 0), newCount: n(m[4], 1) },
    });
  }
  return out;
}

/**
 * Whether every line of `text` from line `start` (1-based), `count` lines, lies inside a `#[cfg(test)]`
 * item. A blank line changes no token and is let through; no lines at all is inside.
 */
export function linesInTests(text: string, start: number, count: number): boolean {
  if (count === 0) return true;
  const spans = testSpans(text).filter((s) => s.kind === "test");
  const lines = text.split("\n");
  let offset = 0;
  for (let i = 0; i < start - 1; i++) offset += (lines[i] ?? "").length + 1;
  for (let k = 0; k < count; k++) {
    const line = lines[start - 1 + k];
    if (line === undefined) return false;
    if (line.trim() !== "") {
      const a = offset + (line.length - line.trimStart().length);
      const b = offset + line.trimEnd().length;
      if (!spans.some((s) => s.from <= a && b <= s.to)) return false;
    }
    offset += line.length + 1;
  }
  return true;
}

/** Whether the change of the Rust file `rel` between `from` and `head` touches test code only. */
export async function rustTestOnlyChange(
  exec: ExecFn,
  wt: string,
  from: string,
  head: string,
  rel: string,
): Promise<boolean> {
  if (!rel.endsWith(".rs")) return false;
  const show = async (rev: string, file: string) =>
    (await gitQuiet(exec, wt, ["show", `${rev}:${file}`]))?.stdout;
  const [before, after] = [await show(from, rel), await show(head, rel)];
  if (before === undefined && after === undefined) return false;
  const testModule = async (rev: string): Promise<boolean> => {
    for (const parent of moduleParents(rel)?.parents ?? []) {
      const text = await show(rev, parent);
      if (text !== undefined && loadsAsTest(parent, text, rel)) return true;
    }
    return false;
  };
  // A file loaded only as a test module, on each side that holds it.
  if (
    (before === undefined || (await testModule(from))) &&
    (after === undefined || (await testModule(head)))
  )
    return true;
  const argv = [
    "diff",
    "--no-ext-diff",
    "--no-color",
    "--no-renames",
    "-U0",
    from,
    head,
    "--",
    rel,
  ];
  const diff = await gitQuiet(exec, wt, argv);
  if (diff === undefined) return false;
  const hunks = zeroContextHunks(diff.stdout);
  return (
    hunks.length > 0 &&
    hunks.every(
      (h) =>
        linesInTests(before ?? "", h.oldStart, h.oldCount) &&
        linesInTests(after ?? "", h.newStart, h.newCount),
    )
  );
}
