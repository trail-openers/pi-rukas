#!/usr/bin/env bun
/**
 * The lean size gate's counting rule, and the only place it is written.
 *
 * Two counted sets share one budget: `extension/src/lean/` at any depth, and every
 * `extension/src/lean-*` sibling of that directory. `test-lean-size-cap.ts` runs
 * the cap against the real tree and pins the messages; the row-by-row membership
 * fixtures live in `test-lean-size-cap-membership.ts`, which imports the counting
 * rule from HERE.
 *
 * **It is a module, not a script, and that is load-bearing.** The rule used to sit
 * in the cap test's own file, and importing that file to test the rule proved
 * nothing: bun resolves `./test-lean-size-cap.ts` relative to the *importing* file,
 * so a copy of the membership test elsewhere in the tree silently imported the
 * sibling's own module, and the script half of the real gate called `process.exit`
 * mid-import — so the importing file's own rows never ran and the run printed the
 * imported suite's ✓s and exited 0. A "membership test" that cannot fail is worse
 * than no test, because it reads as coverage. Nothing in this file runs at import:
 * counting is pure, so a test can import it, mutate a copy of it, and see red.
 *
 * **Membership, not just naming.** `isFile() && /^lean-.*\.ts$/` left every
 * lean-named *directory*, and every `lean-*.tsx` / `lean-*.mts` / `Lean-*.ts`,
 * outside both sets: 10,000–20,000 lines of lean code stayed green while the same
 * lines under `src/lean/` went red. The per-file ratchet cannot cover that hole —
 * a directory of many small files satisfies it. So the sibling set takes every
 * entry directly under `src` whose name starts with `lean-` (case-insensitively;
 * the hyphen is required, so `lean` and `leanx` are not siblings), files and
 * directories alike, and recurses the directories.
 *
 * **One predicate for "counts as lean source", used by both sets.** Two spelling
 * rules — one per set — is how the sets drifted from the stated contract;
 * `countsAsSource` is the only membership test the gate has.
 *
 * **Fails closed, per set.** A tree that cannot be read is a `LeanCountError`,
 * never a total of zero: counting an unmeasured tree as empty is how a size gate
 * begins reporting a confident wrong answer. An *empty* set is a different verdict
 * (`checkLeanSets` refuses it) — one says the set could not be read, the other
 * that it was read and holds nothing.
 */
import { type Dirent, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * The operator's ceiling for both counted sets together. A literal that no env var
 * reaches: the per-file ratchet honours `PI_ENSEMBLE_*=0`, and a cap the agent
 * under review can switch off is not a cap. The membership suite asserts this value
 * with `PI_ENSEMBLE_LEAN_SIZE_RATCHET=0` and `PI_ENSEMBLE_LEAN_CAP=1` in the
 * environment, and scans this file for `process.env`, so a cap read from the
 * environment reds a row instead of being quietly switched off.
 */
export const HARD_CAP = 38_000;
/** The directory under the cap: every lean source file at any depth. */
export const LEAN_DIR = path.join("src", "lean");
/** Name of the directory set in every message the gate prints. */
export const DIR_SET = "extension/src/lean/";
/** Name of the sibling set in every message the gate prints. */
export const SIBLING_SET = "extension/src/lean-*";

/**
 * Count newlines — a trailing-newline-terminated file of N lines has N newline
 * characters, matching `wc -l`. Same rule as `lineCount()` in
 * test-file-size-limit.ts; neither imports the other because neither is a library.
 */
function lineCount(file: string): number {
  return (readFileSync(file, "utf8").match(/\n/g) ?? []).length;
}

/**
 * The one rule for "counts as lean source", used by BOTH sets: TypeScript (`.ts`,
 * `.tsx`, `.mts`, any case), but never a declaration file — typings are not logic.
 */
export function countsAsSource(name: string): boolean {
  return /\.(ts|tsx|mts)$/i.test(name) && !/\.d\.(ts|tsx|mts)$/i.test(name);
}

/** A lean sibling: the `lean-` prefix, case-insensitively, hyphen required. */
export function isLeanSibling(name: string): boolean {
  return /^lean-/i.test(name);
}

/**
 * A counting failure: the tree could not be measured, so no verdict is honest.
 * The real tree always has `src/lean`, so an unreadable one is a broken gate, and
 * counting it as 0 would pass an unmeasured tree.
 */
export class LeanCountError extends Error {}

/** What one counted set holds: a total, a file count, and its own name. */
export type LeanSetCount = { name: string; total: number; files: number };

/** `target` could not be read — the same words for both sets, both directions. */
function unreadable(target: string, err: unknown): LeanCountError {
  return new LeanCountError(
    `${target} is not readable: ${(err as { code?: string }).code ?? err}`,
  );
}

/**
 * Walk `dir` and add every lean source file to `add`. Symlinked directories are
 * never followed and symlinked files are never read: a link out of the tree would
 * pull in files that are not lean (or loop). A directory or file that cannot be
 * read throws — an unreadable FILE is as unmeasurable as an unreadable directory,
 * and a `continue` here would count it as zero and pass.
 */
function walkSources(dir: string, add: (full: string, name: string) => void): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    throw unreadable(dir, err);
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkSources(full, add);
    else if (entry.isFile() && countsAsSource(entry.name)) {
      try {
        add(full, entry.name);
      } catch (err) {
        throw unreadable(full, err);
      }
    }
  }
}

/** Total lines across every lean source file under `root`/src/lean, at any depth. */
function leanDirTotal(root: string): { total: number; files: number } {
  let total = 0;
  let files = 0;
  walkSources(path.join(root, LEAN_DIR), (full) => {
    total += lineCount(full);
    files++;
  });
  return { total, files };
}

/**
 * Total lines across the `src/lean-*` siblings — the other half of the engine, and
 * the half the directory-only cap never saw. Shallow over `src`, then recursed into
 * each matching entry: a `src/lean/lean-foo.ts` belongs to the directory set and is
 * never counted twice. See the module header for why directories and `.tsx`/`.mts`
 * are in the set.
 */
function siblingTotal(root: string): { total: number; files: number } {
  const src = path.join(root, "src");
  let entries: Dirent[];
  try {
    entries = readdirSync(src, { withFileTypes: true });
  } catch (err) {
    throw unreadable(src, err);
  }
  let total = 0;
  let files = 0;
  const add = (full: string) => {
    total += lineCount(full);
    files++;
  };
  for (const entry of entries) {
    if (entry.isSymbolicLink() || !isLeanSibling(entry.name)) continue;
    const full = path.join(src, entry.name);
    if (entry.isDirectory()) walkSources(full, add);
    else if (entry.isFile() && countsAsSource(entry.name)) {
      try {
        add(full, entry.name);
      } catch (err) {
        throw unreadable(full, err);
      }
    }
  }
  return { total, files };
}

/** Both counted sets of one tree, each measured or the tree is unmeasurable. */
export function countLeanTree(root: string): LeanSetCount[] {
  return [
    { name: DIR_SET, ...leanDirTotal(root) },
    { name: SIBLING_SET, ...siblingTotal(root) },
  ];
}

/** The combined lines over both counted sets. */
export function combinedTotal(sets: LeanSetCount[]): number {
  return sets.reduce((sum, set) => sum + set.total, 0);
}

/**
 * The gate's verdict over both counted sets: the cap violation, or null when the
 * engine fits.
 *
 * Either set being empty is a failure with its own words: an empty set is not a
 * smaller engine, it is a set the gate stopped measuring, and a gate that reads
 * that as zero can be satisfied by deleting what it counts. The over-cap message
 * names BOTH sets with their per-set totals and the combined total against the cap,
 * so the log of a failing PR says where the lines are.
 */
export function checkLeanSets(sets: LeanSetCount[], cap = HARD_CAP): string | null {
  const empty = sets.filter((set) => set.files === 0).map((set) => set.name);
  if (empty.length > 0) {
    return `lean size gate: ${empty.join(" and ")} contains no counted lean source file — an empty counted set is a gate failure, not a smaller total (a deleted set hands the cap back)`;
  }
  const total = combinedTotal(sets);
  if (total <= cap) return null;
  const perSet = sets.map((set) => `${set.name} ${set.total}`).join(", ");
  return `lean code is ${total} lines over the ${cap}-line hard cap by ${total - cap} (${perSet}; combined ${total} vs cap ${cap}) — the cap is the operator's ceiling and no gate file lifts it: delete code instead`;
}

/**
 * The line the gate prints on every run: both set totals, the combined total, the
 * cap and the headroom before it. Built here so the test asserts the shape of the
 * one number every PR is supposed to be able to read in its log.
 */
export function leanSummaryLine(sets: LeanSetCount[], cap = HARD_CAP): string {
  const perSet = sets.map((set) => `${set.total} lines over ${set.files} files in ${set.name}`);
  const total = combinedTotal(sets);
  return `${perSet.join(" + ")} — combined ${total} lines against the ${cap}-line hard cap, ${cap - total} lines of headroom`;
}
