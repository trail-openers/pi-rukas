#!/usr/bin/env bun
/**
 * Rename-completion gate (#2835): no doc, prompt or source file may still name the OLD
 * driver as the main `work` verb.
 *
 * The lean switch made `work` the lean verb and left `work-classic` as a bridge through
 * 1.0. Nothing checked that the rename was FINISHED: a doc line that still tells a reader
 * "`pi-rukas-headless work <issue>`" is how you start a cycle is a live instruction to run
 * the wrong engine, and no test would notice. This is the mechanical completion check.
 *
 * Two scan sets, judged and PRINTED separately, because they differ in kind and one total
 * count hides the source tree:
 *
 *   docs set   — docs/, modules/, agents-base/, pi-prompts/
 *   source set — extension/src/
 *
 * Each must be at ZERO unexempted hits. A clause that names an alternate verb
 * (`work-classic` or `work-lean`) is exempt — doctrine names all three keys in one breath
 * to say which is which, and that sentence IS the rename. The classifier is
 * `lib/driver-verb-classifier.ts`, shared with `test-oo-prompt-hygiene.ts` through
 * `CLAUSE_BREAK` so the two cannot disagree about where a clause ends.
 *
 * Self-exemption needs no exception list: the gate, its classifier and its canary all live
 * under `extension/smoke-tests/`, which is outside both sets. CHANGELOG.md is outside them
 * too, deliberately — its entries are released text that §4 of AGENTS.md forbids editing.
 * The guard's generated refusal tables (`lib/headless-driver-guard-*.ts`) are outside them
 * as well, and are stated here rather than left to the set definition: they assemble driver
 * commands as `${HEADLESS_BIN} <verb>` fragments from a constant and a verb literal, so
 * there is no spelled-out invocation in them for this gate to catch, and the verbs they pin
 * are all three keys the guard refuses — including `work`, which the guard must keep refusing.
 *
 * The deliberate hit is an in-memory canary driven through the exported classifier
 * (`lib/driver-verb-canaries.ts`), not a file in a scanned set: a fixture carrying a
 * residual inside a scanned tree would red the gate it is meant to prove, and one outside
 * proves nothing. Both directions are asserted — hits and exemptions — because a
 * classifier that reported everything would pass a hit-only canary and read as green.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import {
  flaggedLineCanary,
  laterClauseCanary,
  misclassifiedCanaries,
  shippedLineCanary,
} from "./lib/driver-verb-canaries.ts";
import { oldDriverVerbHits } from "./lib/driver-verb-classifier.ts";
import { gitListedFiles } from "./lib/git-listed-files.ts";

const ROOT = path.resolve(import.meta.dirname, "..", "..");

/** The two sets, named by their top-level directory segments. Kept apart on purpose. */
const DOC_DIRS = ["docs", "modules", "agents-base", "pi-prompts"] as const;
const SRC_PREFIX = "extension/src/";

/** Directories never in either set, named explicitly — an implicit exclusion is
 * indistinguishable from a gap. `tmp` covers the scratch tree this dispatch writes to. */
const SKIP_DIRS = new Set([".git", "node_modules", "dist", "tmp", ".worktrees", "outputs"]);

/** Released entries name the old verb and are forbidden to edit (AGENTS.md §4). */
const NEVER_SCANNED = new Set(["CHANGELOG.md"]);

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

function inSet(relative: string): "docs" | "source" | undefined {
  if (NEVER_SCANNED.has(relative)) return undefined;
  const segments = relative.split("/");
  if (segments.some((s) => SKIP_DIRS.has(s))) return undefined;
  if (DOC_DIRS.includes(segments[0] as (typeof DOC_DIRS)[number])) return "docs";
  if (relative.startsWith(SRC_PREFIX)) return "source";
  return undefined;
}

// ── 1. The gate can fail: the canary, both directions, through the shipped classifier.
//    `laterClauseCanary` is the one that proves the exemption cannot be smuggled in from a
//    later clause of the same line, and `flaggedLineCanary` the one that proves the matcher
//    reaches a residual whose verb sits behind a CLI switch — a classifier blind to either
//    would read green here and blind the gate it is meant to prove.
{
  const bad = [
    ...misclassifiedCanaries(),
    ...shippedLineCanary(),
    ...laterClauseCanary(),
    ...flaggedLineCanary(),
  ];
  assert(
    bad.length === 0,
    bad.length === 0
      ? "canary: hits are reported and exemptions exempt, through the gate's own classifier"
      : `canary misclassified:\n${bad.map((b) => `    ${b}`).join("\n")}`,
  );
}

// ── 2. Enumerate both sets from git, failing closed on an empty roster.
const listed = gitListedFiles(ROOT);
const sets: Record<"docs" | "source", string[]> = { docs: [], source: [] };
for (const relative of listed) {
  const set = inSet(relative);
  if (set !== undefined) sets[set].push(relative);
}
// A set that enumerated no files would judge nothing and report green. Silence is never a
// pass, so each set has to be non-empty in its own right.
assert(sets.docs.length > 0, `docs set enumerated ${sets.docs.length} files (non-empty)`);
assert(sets.source.length > 0, `source set enumerated ${sets.source.length} files (non-empty)`);

// ── 3. Each set at zero unexempted hits, counted and printed on its own.
for (const name of ["docs", "source"] as const) {
  const hits: string[] = [];
  for (const relative of sets[name]) {
    for (const h of oldDriverVerbHits(readFileSync(path.join(ROOT, relative), "utf8"))) {
      hits.push(`    ${relative}:${h.lineNo}: ${h.line.slice(0, 140)}`);
    }
  }
  const total = hits.length;
  console.log(`  ${name} set: ${sets[name].length} files, ${total} unexempted hit(s)`);
  assert(
    total === 0,
    total === 0
      ? `${name} set names no old driver as the work verb`
      : `${name} set has ${total} unexempted hit(s) — flip them to \`work-lean\`, or name the\n` +
          `  alternate verb in the same clause if the line means the bridge:\n${hits.join("\n")}`,
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);
