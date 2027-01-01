#!/usr/bin/env bun
/**
 * Shared fixture helpers for the lean size gate's two test files
 * (`test-lean-size-cap.ts`, `test-lean-size-cap-membership.ts`) and its rule
 * module (`lib/lean-size-gate.ts`).
 *
 * The gate's tests were one file until the file-size ratchet capped it at 500
 * lines, and the second file needs the same primitives: an assertion that counts, a
 * temp tree the test builds, and helpers that let a canary actually fail. They live
 * here once rather than duplicated, because two copies make each file the other's
 * failure mode.
 *
 * `independentCount` is deliberately a *different method* from the gate's
 * `readdirSync`-with-`withFileTypes` walk — it decides file-or-directory with
 * `lstatSync` — so an assertion that the two agree can actually fail: one walker
 * mutated into undercounting reds a row instead of agreeing with itself. It shares
 * only the naming rules with the gate, which is what makes the agreement
 * meaningful: the numbers come from two walks, not two spellings of one walk.
 */
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type ExitAccessor, exitAccessor } from "./exit-accessor.ts";
import { countsAsSource, isLeanSibling } from "./lean-size-gate.ts";

/** Running as root, mode bits cannot deny a read, so that arm is unobservable. */
export const canDenyReadByMode = process.getuid !== undefined && process.getuid() !== 0;

export type CountedSet = { name: string; total: number; files: number };

let exit = 0;

/** One row of the suite: ✓ and continue, or ✗ and a failing exit code later. */
export function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** Non-zero once any `assert` has failed. */
export const failures: ExitAccessor<number> = exitAccessor(function failures(): number {
  return exit;
});

/**
 * A fixture tree in the OS temp directory, or under `parent` when the row needs
 * the tree to sit somewhere specific — a fixture whose location is itself the
 * thing under test (the unused-code gate's ignored-worktree rows) must live under
 * a path the project's own ignore rules cover, and `tmpdir()` cannot say that.
 */
export function makeTemp(prefix: string, parent?: string): string {
  return mkdtempSync(path.join(parent ?? tmpdir(), `pi-ens-${prefix}-`));
}

export function removeTemp(dir: string): void {
  rmSync(dir, { recursive: true, force: true });
}

/** A file of `lines` lines, each `x`, with the trailing newline `wc -l` counts. */
export function writeFileLines(file: string, lines: number): void {
  writeFileSync(file, "x\n".repeat(lines));
}

/** `wc -l` semantics, matching the gate's own line count. */
export function lineCount(file: string): number {
  return (readFileSync(file, "utf8").match(/\n/g) ?? []).length;
}

/**
 * Count one counted set the slow, obvious way over the same `root` the gate takes
 * (an extension root, so its sources live under `root/src`): `lstatSync` decides
 * file-or-directory, symlinks are never followed. Different walker from the gate's
 * on purpose; the naming rules are shared with it (see the module header).
 */
export function independentCount(
  root: string,
  opts: { dir: boolean; sibling: boolean },
): CountedSet {
  let total = 0;
  let files = 0;
  const add = (full: string): void => {
    total += lineCount(full);
    files++;
  };
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(full);
      else if (st.isFile() && countsAsSource(name)) add(full);
    }
  };
  const src = path.join(root, "src");
  if (opts.sibling) {
    for (const name of readdirSync(src)) {
      const full = path.join(src, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink() || !isLeanSibling(name)) continue;
      if (st.isDirectory()) walk(full);
      else if (st.isFile() && countsAsSource(name)) add(full);
    }
  }
  if (opts.dir) walk(path.join(src, "lean"));
  return { name: opts.sibling ? "sibling" : "dir", total, files };
}

/**
 * A canary for a scan of source text: every needle must be findable in the text,
 * and an empty text or an empty needle list proves nothing — it returns FALSE, so a
 * scan that had nothing to scan cannot report itself as having scanned.
 */
export function scanFound(text: string, needles: string[]): boolean {
  if (text.length === 0 || needles.length === 0) return false;
  return needles.every((needle) => text.includes(needle));
}
