/**
 * lib/git-config-guard-shape — the drift check the #2880 mutants run before they run.
 *
 * A mutant is only evidence if it is still the pre-fix shape. If the tree drifts so that a
 * mutant no longer removes a decision the shipped code makes, the row goes quietly green: it
 * would pass whether or not the shipped guard worked. So every mutant asks this module first
 * whether the shipped source still holds the line its mutant takes away, and refuses to run
 * when it does not.
 *
 * Each entry quotes the DETECTOR's or the resolver's own shape, not a token that survives any
 * rewrite of it, so a refactor that keeps the behaviour keeps the check honest.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** Where the shipped sources live, relative to this file. */
const SRC = fileURLToPath(new URL("../../src/", import.meta.url));
const read = (f: string): string => readFileSync(SRC + f, "utf8");

/** The shapes that define each mutant: a line that must hold for the mutant to be the pre-fix shape. */
const SHAPES: Array<[string, () => boolean]> = [
  [
    "the child block registers the guard (so its absence is the mutant)",
    () => /registerGitConfigWriteGuard\(pi\)/.test(read("subagent-guard-guards.ts")),
  ],
  [
    "the parent path registers the guard (so its absence is the mutant)",
    () => /registerGitConfigWriteGuard\(pi(?:,\s*opts)?\)/.test(read("parent-guards.ts")),
  ],
  [
    "the resolver tests every worktree in the set (so a main-only arm is the mutant)",
    () => /set\.all\.some/.test(read("git-config-target.ts")),
  ],
  [
    "the resolver answers unresolved when git names no repository",
    () => /answer: "unresolved"/.test(read("git-config-target.ts")),
  ],
  [
    // Mutant 12's drift check (#2889): the shipped chooser must NOT take a work tree
    // over the run directory, or the restored-arm mutant is a copy of the shipped code
    // and its red means nothing. This is the mutant's pre-fix detector: the pre-#2889
    // resolver picked `unknowable ?? repository ?? tree`.
    "the resolver never chooses a work tree over the run directory (so the tree arm is the mutant)",
    () =>
      // Both readings of the chooser must hold: no work-tree entry reaches the chooser at
      // all, AND the chooser is the two-term fallback. A tree that restored the
      // three-term arm fails here AND reddens the row that observes the mutant answering
      // `outside` for a write the shipped resolver reports `inside`.
      // Every reading of the chooser must hold: no work-tree entry reaches it at all,
      // and the fallback has two terms. A tree that restored the three-term arm fails
      // here AND reddens the row that observes the mutant answering `outside` for a
      // write the shipped resolver reports `inside`.
      !/const tree = named\.find/.test(read("git-target-location.ts")) &&
      /const chosen = unknowable \?\? repository\s*;/.test(read("git-target-location.ts")) &&
      !/\?\? tree/.test(read("git-target-location.ts")),
  ],
  [
    "the predicate refuses the unresolved arm",
    () => /resolution\.answer === "unresolved"/.test(read("git-config-write-guard.ts")),
  ],
  [
    "the classifier reads the command-word assignments before the strip (so their absence is the mutant)",
    () => /commandEnvAssignments\(words\)/.test(read("git-config-write-classify.ts")),
  ],
  [
    "the scan that reads them exists (so a deleted scan is not the pre-fix shape but a broken tree)",
    () => /export function leadingAssignments/.test(read("git-config-command-env.ts")),
  ],
  [
    "the split-string fail-closed rule is applied (so its absence is mutant 7)",
    () => /envSplitStringCall\(words\)/.test(read("git-config-write-classify.ts")),
  ],
  [
    // Mutant 8's drift check: the shipped detector must match the real grammar (an optional
    // tail after `g`, so `--s` … `--split-strin` are the flag), or the mutant that narrows it
    // to the exact name is a copy of the shipped code and its red means nothing.
    "the detector knows the long-name abbreviations and the glued cluster (so its absence is the mutant)",
    () =>
      // Both terms of the shipped grammar, each OBSERVED RED on the mutant that narrows it: the
      // prefix chain whose final `g` is itself optional (an exact-name detector has no
      // `(?:g)?` at all, which is the half mutant 8 takes away), and the cluster arm (which a
      // spaced-only detector does not carry).
      /\^--s\(\?:p\(\?:l\(\?:i\(\?:t\(\?:-\(\?:s\(\?:t\(\?:r\(\?:i\(\?:n\(\?:g\)\?/.test(
        read("git-config-env-split.ts"),
      ) &&
      /\/\^-\[A-Za-z0-9\]\*S/.test(read("git-config-env-split.ts")),
  ],
  [
    // Mutant 11's drift check: the shipped walk must read the wrappers through the shared strip
    // walk, or the zero-operand-runner mutant is a copy of the shipped code and its red means
    // nothing. Quoting the call the shared walk is, not a name that survives any rewrite of it.
    "the env option walk steps the front of the command with the shared wrapper walk (so its absence is the mutant)",
    () =>
      /wrapperArgCount\(name, argv\.slice\(1\), \[\]\)/.test(read("git-config-env-split.ts")) &&
      /isWrapper\(name\)/.test(read("git-config-env-split.ts")),
  ],
  [
    // Mutant 9's drift check: the shipped detector must call a glued cluster the flag, or the
    // spaced-only mutant is a copy of the shipped code.
    "the detector calls a glued cluster the flag (so its absence is the mutant)",
    () =>
      /splitFlagWord\(text: string\)[\s\S]*?startsWith\("--"\)[\s\S]*?\^-\[A-Za-z0-9\]\*S/.test(
        read("git-config-env-split.ts"),
      ),
  ],
];

let checked = false;

/** Names of the pre-fix shapes the tree no longer matches; empty when every mutant is honest. */
export function assertMutantsArePreFixShape(): string[] {
  if (checked) return [];
  const missing = SHAPES.filter(([, holds]) => !holds()).map(([name]) => name);
  if (missing.length === 0) checked = true;
  return missing;
}

/** Every mutant runs this first: a mutant built on a drifted tree is not a mutant. */
export function throwIfNotShaped(): void {
  const missing = assertMutantsArePreFixShape();
  if (missing.length > 0) {
    throw new Error(
      `git-config guard mutants are no longer the pre-fix shape: ${missing.join("; ")}`,
    );
  }
}
