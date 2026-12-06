#!/usr/bin/env bun
/**
 * Lean size cap — the total size of the lean engine must stay under one hard
 * ceiling.
 *
 * The per-file 500-line gate (`test-file-size-limit.ts`) measures each file on
 * its own, so a directory can grow without bound by adding files: lean passed
 * 20,000 lines across 95 flat `.ts` files without a single file breaching its
 * cap. Nothing anywhere measured the directory total, so the size of the lean
 * engine was nobody's number.
 *
 * **One budget, both sets of lean code.** The gate counts every `.ts` file under
 * `extension/src/lean/` AND every `extension/src/lean-*.ts` sibling, and holds
 * the two together against one cap. It counted the directory alone while the
 * siblings carried thousands of lines of lean code the cap never saw — modules
 * whose own jsdoc says they sit outside `src/lean/` to escape the cap — so a
 * sibling was a way around the cap, and the number the gate reported was not the
 * size of the engine. Counting both is what makes the number honest.
 *
 * **One number: a 38,000-line hard cap, checked against the literal in this
 * file.** The ceiling for the engine as a whole is an operator decision, so the
 * gate does not read it from a file the same PR could edit. Growth below the cap
 * is policed by review, not by a committed budget a PR has to raise: a budget
 * turns every legitimate addition into an operator-merged `.pi/` change, which is
 * a gate on the merge rather than on the code. The run prints both set totals,
 * the combined total and the headroom, so the number stays visible in the log of
 * every PR.
 *
 * **Neither set may be empty.** A counted set with no files in it is a gate
 * failure, not a total of zero: deleting the siblings, or the whole directory,
 * would otherwise hand the cap back and pass a tree with less lean code in it
 * than the gate was written to measure.
 *
 * **Fails closed.** A tree that cannot be counted — missing or unreadable — is a
 * gate failure, never a total of zero, because counting an unmeasured tree as
 * empty is how a size gate begins reporting a confident wrong answer. This is a
 * different verdict from the empty-set refusal above: one says the tree could not
 * be read, the other says it was read and came back with nothing to count.
 *
 * **No environment escape hatch, deliberately.** The per-file ratchet and the
 * README ratchet both honour a `PI_ENSEMBLE_*=0` skip; a cap the agent under
 * review can switch off is not a cap.
 *
 * **Proven in both directions.** The cap boundary is pinned on each side and the
 * failing arm is shown red on a deliberate fixture input. A gate never observed
 * to fail is worthless.
 */

import {
  type Dirent,
  chmodSync,
  existsSync,
  mkdirSync,
  symlinkSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** The operator's ceiling for both counted sets together, held as a literal. */
const HARD_CAP = 38_000;
/** The directory under the cap: every `.ts` file at any depth. */
const LEAN_DIR = path.join("src", "lean");
/** Name of the directory set in every message the gate prints. */
const DIR_SET = "extension/src/lean/";
/** Name of the sibling set in every message the gate prints. */
const SIBLING_SET = "extension/src/lean-*.ts";

const REPO_ROOT = path.join(import.meta.dirname, "..", "..");
const EXTENSION_ROOT = path.join(REPO_ROOT, "extension");

/**
 * Count newlines — a trailing-newline-terminated file of N lines has N newline
 * characters, matching `wc -l`. Identical to `lineCount()` in
 * test-file-size-limit.ts, duplicated rather than imported for the same reason
 * test-readme-size.ts duplicates it: that gate is not a library, and importing
 * a test from a test makes each the other's failure mode.
 */
function lineCount(file: string): number {
  const text = readFileSync(file, "utf8");
  return (text.match(/\n/g) ?? []).length;
}

/** A file this gate counts: TypeScript, but never a declaration file. */
function countsAsSource(name: string): boolean {
  return name.endsWith(".ts") && !name.endsWith(".d.ts");
}

/**
 * A counting failure: the tree could not be measured, so no verdict is honest.
 * The real tree always has `src/lean`, so an unreadable one is a broken gate,
 * and counting it as 0 would pass an unmeasured tree.
 */
export class LeanCountError extends Error {}

/** What one counted set holds: a total, a file count, and its own name. */
export type LeanSetCount = { name: string; total: number; files: number };

/**
 * Total lines across every `.ts` file under `root`/src/lean, at any depth — a
 * subdirectory is still lean code, so it must count. Declaration files are
 * typings rather than logic, so they are not counted. Symlinked directories are
 * never followed and symlinked files are never read: a link out of the tree
 * would pull in files that are not lean (or loop). A directory or file that
 * cannot be read is a gate failure, not a zero.
 */
function leanDirTotal(root: string): { total: number; files: number } {
  let total = 0;
  let files = 0;
  const fail = (target: string, err: unknown) =>
    new LeanCountError(`${target} is not readable: ${(err as { code?: string }).code ?? err}`);
  const walk = (dir: string) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      throw fail(dir, err);
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && countsAsSource(entry.name)) {
        try {
          total += lineCount(full);
        } catch (err) {
          throw fail(full, err);
        }
        files++;
      }
    }
  };
  walk(path.join(root, LEAN_DIR));
  return { total, files };
}

/**
 * Total lines across the `src/lean-*.ts` siblings of the lean directory — the
 * other half of the engine, and the half the directory-only cap never saw.
 *
 * A maxdepth-1 scan, not a walk: a nested `src/lean/lean-foo.ts` belongs to the
 * directory set and would be counted twice by a recursive sibling scan. Symlinks
 * are neither followed nor counted, so a link cannot launder lines out of the
 * total or inflate it with a file outside the tree. A missing `src` is an
 * unreadable tree (a `LeanCountError`, the same verdict as for the directory); a
 * `src` with no siblings in it is an empty set, which `checkLeanSets` refuses.
 */
function siblingTotal(root: string): { total: number; files: number } {
  const src = path.join(root, "src");
  let entries: Dirent[];
  try {
    entries = readdirSync(src, { withFileTypes: true });
  } catch (err) {
    throw new LeanCountError(
      `${src} is not readable: ${(err as { code?: string }).code ?? err}`,
    );
  }
  let total = 0;
  let files = 0;
  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    if (!/^lean-.*\.ts$/.test(entry.name) || !countsAsSource(entry.name)) continue;
    const full = path.join(src, entry.name);
    try {
      total += lineCount(full);
    } catch (err) {
      throw new LeanCountError(`${full} is not readable: ${(err as { code?: string }).code ?? err}`);
    }
    files++;
  }
  return { total, files };
}

/** Both counted sets of one tree, each measured or the tree is unmeasurable. */
function countLeanTree(root: string): LeanSetCount[] {
  const dir = leanDirTotal(root);
  const siblings = siblingTotal(root);
  return [
    { name: DIR_SET, ...dir },
    { name: SIBLING_SET, ...siblings },
  ];
}

/** The combined lines over both counted sets. */
function combinedTotal(sets: LeanSetCount[]): number {
  return sets.reduce((sum, set) => sum + set.total, 0);
}

/**
 * The gate's verdict over both counted sets: the cap violation, or null when the
 * engine fits.
 *
 * Either set being empty is a failure with its own words: an empty set is not a
 * smaller engine, it is a set the gate stopped measuring, and a gate that reads
 * that as zero can be satisfied by deleting what it counts.
 *
 * The over-cap message names BOTH sets with their per-set totals and the combined
 * total against the cap, so the log of a failing PR says where the lines are.
 */
export function checkLeanSets(sets: LeanSetCount[], cap = HARD_CAP): string | null {
  const empty = sets.filter((set) => set.files === 0).map((set) => set.name);
  if (empty.length > 0) {
    return `lean size gate: ${empty.join(" and ")} contains no counted .ts file — an empty counted set is a gate failure, not a smaller total (a deleted set hands the cap back)`;
  }
  const total = combinedTotal(sets);
  if (total <= cap) return null;
  const perSet = sets.map((set) => `${set.name} ${set.total}`).join(", ");
  return `lean code is ${total} lines over the ${cap}-line hard cap by ${total - cap} (${perSet}; combined ${total} vs cap ${cap}) — the cap is the operator's ceiling and no gate file lifts it: delete code instead`;
}

/**
 * The line the gate prints on every run: both set totals, the combined total,
 * the cap and the headroom before it. Built here so the test asserts the shape
 * of the one number every PR is supposed to be able to read in its log.
 */
export function leanSummaryLine(sets: LeanSetCount[], cap = HARD_CAP): string {
  const perSet = sets.map((set) => `${set.total} lines over ${set.files} files in ${set.name}`);
  const total = combinedTotal(sets);
  const headroom = cap - total;
  return `${perSet.join(" + ")} — combined ${total} lines against the ${cap}-line hard cap, ${headroom} lines of headroom`;
}

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// ---------------------------------------------- the cap boundary, both sides

{
  const both = [
    { name: DIR_SET, total: HARD_CAP, files: 1 },
    { name: SIBLING_SET, total: 0, files: 1 },
  ];
  assert(checkLeanSets(both) === null, `exactly the ${HARD_CAP}-line cap passes (green)`);
  const mutant = checkLeanSets([
    { name: DIR_SET, total: HARD_CAP + 1, files: 1 },
    { name: SIBLING_SET, total: 0, files: 1 },
  ]);
  assert(mutant !== null, `canary: ${HARD_CAP + 1} lines IS over the cap`);
  assert(
    (mutant ?? "").includes("no gate file lifts it"),
    "the over-cap message says nothing lifts the cap",
  );
  assert((mutant ?? "").includes("delete code"), "the over-cap message names deletion as the fix");
  if (mutant) console.log(`    ${mutant}`);
}

// ---------------------------------------------- the over-cap message, both sets

{
  const over = checkLeanSets(
    [
      { name: DIR_SET, total: 600, files: 3 },
      { name: SIBLING_SET, total: 517, files: 2 },
    ],
    10,
  );
  assert(over !== null, "canary: a fixture sized over a fixture cap IS flagged red");
  for (const needle of [
    DIR_SET,
    `${DIR_SET} 600`,
    SIBLING_SET,
    `${SIBLING_SET} 517`,
    "combined 1117 vs cap 10",
    "over the 10-line hard cap by 1107",
  ]) {
    assert((over ?? "").includes(needle), `the over-cap message names ${JSON.stringify(needle)}`);
  }
  if (over) console.log(`    ${over}`);
}

// ---------------------------------------------- an empty counted set fails closed

{
  const noSiblings = checkLeanSets([
    { name: DIR_SET, total: 120, files: 4 },
    { name: SIBLING_SET, total: 0, files: 0 },
  ]);
  assert(
    noSiblings !== null && noSiblings.includes(SIBLING_SET),
    `canary: an empty sibling set IS a failure naming that set (${noSiblings ?? "passed"})`,
  );
  const noDir = checkLeanSets([
    { name: DIR_SET, total: 0, files: 0 },
    { name: SIBLING_SET, total: 120, files: 4 },
  ]);
  assert(
    noDir !== null && noDir.includes(DIR_SET),
    `canary: an empty lean directory IS a failure naming that set (${noDir ?? "passed"})`,
  );
  const bothEmpty = checkLeanSets([
    { name: DIR_SET, total: 0, files: 0 },
    { name: SIBLING_SET, total: 0, files: 0 },
  ]);
  assert(
    bothEmpty !== null && bothEmpty.includes(DIR_SET) && bothEmpty.includes(SIBLING_SET),
    `canary: two empty sets are a failure naming both (${bothEmpty ?? "passed"})`,
  );
  assert(
    (noSiblings ?? "").includes("no counted .ts file"),
    "the empty-set verdict says what an empty set is",
  );
}

// ---------------------------------------------- the summary line every run prints

{
  const sets = [
    { name: DIR_SET, total: 27923, files: 163 },
    { name: SIBLING_SET, total: 9984, files: 70 },
  ];
  const line = leanSummaryLine(sets);
  for (const needle of ["37907", "38000", "93", DIR_SET, SIBLING_SET, "27923", "9984"]) {
    assert(line.includes(needle), `the summary line contains ${JSON.stringify(needle)}`);
  }
  console.log(`    ${line}`);
}

// ---------------------------------------------- the counting rule, on a fixture

{
  const fixture = mkdtempSync(path.join(tmpdir(), "pi-ens-leancap-"));
  try {
    // The rule under test: 10 + 5 + a file with no trailing newline (2 newlines
    // = `wc -l` semantics) + a nested file = 117. The `.md` files never count.
    const lean = path.join(fixture, LEAN_DIR);
    mkdirSync(lean, { recursive: true });
    writeFileSync(path.join(lean, "a.ts"), "x\n".repeat(10));
    writeFileSync(path.join(lean, "b.ts"), "x\n".repeat(5));
    writeFileSync(path.join(lean, "c.ts"), "x\nx\nx"); // no trailing newline
    writeFileSync(path.join(lean, "notes.md"), "x\n".repeat(100)); // not .ts
    writeFileSync(path.join(lean, "types.d.ts"), "x\n".repeat(100)); // .d.ts never counts
    const nested = path.join(lean, "nested");
    mkdirSync(nested);
    writeFileSync(path.join(nested, "d.ts"), "x\n".repeat(100)); // nested .ts COUNTS
    writeFileSync(path.join(nested, "notes.md"), "x\n".repeat(100)); // nested, still not .ts
    writeFileSync(path.join(nested, "nested.d.ts"), "x\n".repeat(100)); // nested .d.ts never counts
    // The sibling set: maxdepth 1, so the sibling under src/lean/nested belongs to
    // the directory set (and is already counted above), and the link out of the
    // tree is neither read nor counted.
    writeFileSync(path.join(fixture, "src", "lean-one.ts"), "x\n".repeat(20));
    writeFileSync(path.join(fixture, "src", "lean-two.ts"), "x\n".repeat(7));
    writeFileSync(path.join(fixture, "src", "lean-typings.d.ts"), "x\n".repeat(100));
    writeFileSync(path.join(fixture, "src", "not-lean.ts"), "x\n".repeat(100));
    // A lean-named file NESTED under src/lean belongs to the directory set (it is
    // the `d.ts` row of the 117 above) and must not be counted again as a sibling.
    writeFileSync(path.join(nested, "lean-nested.ts"), "x\n".repeat(100));
    writeFileSync(path.join(fixture, "outside.ts"), "x\n".repeat(1000));
    // A sibling that is a symlink out of the tree: not read, not counted. If the
    // platform refuses the link the assertion below still holds, since a real
    // file at that name would change the expected total and is never written.
    try {
      symlinkSync(path.join(fixture, "outside.ts"), path.join(fixture, "src", "lean-linked.ts"));
    } catch {
      /* symlink unsupported here */
    }
    const sets = countLeanTree(fixture);
    const dir = sets[0];
    const siblings = sets[1];
    assert(
      dir?.name === DIR_SET && dir.total === 217 && dir.files === 5,
      `canary: the directory counter recurses and sums .ts files with wc -l semantics, .md and .d.ts excluded (got ${String(dir?.total)} lines over ${String(dir?.files)} files, want 217 over 5)`,
    );
    assert(
      siblings?.name === SIBLING_SET && siblings.total === 27 && siblings.files === 2,
      `canary: the sibling counter is maxdepth 1, excludes .d.ts and non-siblings, and skips a symlinked sibling (got ${String(siblings?.total)} lines over ${String(siblings?.files)} files, want 27 over 2)`,
    );
    assert(
      combinedTotal(sets) === 244,
      `canary: the two sets are disjoint and sum to one total (got ${combinedTotal(sets)}, want 244) — a lean-named file nested under src/lean counts once, not twice`,
    );
    // The same tree measured against a fixture cap it does exceed, so the
    // over-cap arm is shown red on a fixture input and not only on the real tree.
    const over = checkLeanSets(sets, 10);
    assert(
      over !== null && over.includes("over the 10-line hard cap by 234"),
      `canary: the same fixture, sized over a fixture cap, IS flagged red (${over ?? "not flagged"})`,
    );
    assert(
      checkLeanSets(sets, 244) === null,
      "canary: the same fixture exactly at a fixture cap is green",
    );
    // The sibling set is no longer a way around the cap: lean code moved into a
    // sibling past the cap fails the gate.
    const movedOut = [
      { name: DIR_SET, total: 100, files: 4 },
      { name: SIBLING_SET, total: 10_000, files: 30 },
    ];
    const moved = checkLeanSets(movedOut, 5_000);
    assert(
      moved !== null && moved.includes("combined 10100 vs cap 5000"),
      `canary: lean code that lives in siblings past the cap IS flagged red (${moved ?? "not flagged"})`,
    );
    // A real sibling file on disk past the cap, so the rule is shown on bytes and
    // not only on a hand-built row: the scratch tree holds a tree-shaped copy of
    // the counted layout, and nothing here writes under extension/src.
    const big = mkdtempSync(path.join(tmpdir(), "pi-ens-leansib-"));
    try {
      mkdirSync(path.join(big, LEAN_DIR), { recursive: true });
      writeFileSync(path.join(big, LEAN_DIR, "small.ts"), "x\n".repeat(10));
      writeFileSync(path.join(big, "src", "lean-huge.ts"), "x\n".repeat(9_000));
      const bigSets = countLeanTree(big);
      const bigVerdict = checkLeanSets(bigSets, 5_000);
      assert(
        bigVerdict !== null &&
          bigVerdict.includes(`${SIBLING_SET} 9000`) &&
          bigVerdict.includes("combined 9010 vs cap 5000"),
        `canary: a sibling .ts file on disk past the cap FAILS the gate (${bigVerdict ?? "not flagged"})`,
      );
      assert(
        checkLeanSets(bigSets, 9_010) === null,
        "canary: the same on-disk sibling tree exactly at the cap is green",
      );
    } finally {
      rmSync(big, { recursive: true, force: true });
    }
    // The two ways the tree becomes unmeasurable, each of which must throw
    // rather than return a total of 0. A missing directory is one; a directory
    // the process cannot read is the other, and root ignores mode 000 so that
    // arm is only observable as a non-root uid.
    const missing = mkdtempSync(path.join(tmpdir(), "pi-ens-leanmissing-"));
    let missingErr = "";
    try {
      countLeanTree(missing);
    } catch (err) {
      missingErr = err instanceof LeanCountError ? err.message : `non-gate throw: ${err}`;
    }
    rmSync(missing, { recursive: true, force: true });
    assert(
      missingErr.includes("is not readable") && missingErr.includes("ENOENT"),
      `canary: a missing lean directory THROWS instead of counting as 0 (${missingErr || "no throw"})`,
    );
    const unreadableDir = path.join(fixture, "blocked");
    mkdirSync(path.join(unreadableDir, LEAN_DIR), { recursive: true });
    let dirErr = "";
    const canMakeUnreadable = process.getuid !== undefined && process.getuid() !== 0;
    if (canMakeUnreadable) chmodSync(path.join(unreadableDir, LEAN_DIR), 0o000);
    try {
      countLeanTree(unreadableDir);
    } catch (err) {
      dirErr = err instanceof LeanCountError ? err.message : `non-gate throw: ${err}`;
    }
    if (canMakeUnreadable) chmodSync(path.join(unreadableDir, LEAN_DIR), 0o755);
    assert(
      dirErr.includes("is not readable"),
      `canary: an unreadable lean directory THROWS instead of counting as 0 (${canMakeUnreadable ? dirErr || "no throw" : "not observable as root"})`,
    );
    // An empty sibling directory is the empty-set refusal, NOT the unreadable-tree
    // throw: the tree was read and there was nothing in it to count.
    const noSibs = mkdtempSync(path.join(tmpdir(), "pi-ens-leansibempty-"));
    let emptyVerdict = "";
    let emptyThrew = "";
    try {
      mkdirSync(path.join(noSibs, LEAN_DIR), { recursive: true });
      writeFileSync(path.join(noSibs, LEAN_DIR, "a.ts"), "x\n");
      const rows = countLeanTree(noSibs);
      emptyThrew = existsSync(path.join(noSibs, "src")) ? "no throw" : "countLeanTree threw";
      emptyVerdict = checkLeanSets(rows, 100) ?? "passed";
    } catch (err) {
      emptyThrew = `threw: ${err}`;
    }
    rmSync(noSibs, { recursive: true, force: true });
    assert(
      emptyThrew === "no throw" &&
        emptyVerdict !== "passed" &&
        emptyVerdict.includes(SIBLING_SET) &&
        !emptyVerdict.includes("is not readable"),
      `canary: a tree with no siblings is an EMPTY-SET failure, distinct from the unreadable-tree throw (${emptyThrew}; ${emptyVerdict})`,
    );
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

// ---------------------------------------------- the real tree, against the cap

{
  let sets: LeanSetCount[] | null = null;
  try {
    sets = countLeanTree(EXTENSION_ROOT);
  } catch (err) {
    assert(
      false,
      `cannot measure the lean tree — the gate cannot pass an unmeasured tree: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  if (sets !== null) {
    const violation = checkLeanSets(sets);
    assert(violation === null, violation ?? leanSummaryLine(sets));
    // The totals and the headroom before the cap, printed on every run so the
    // number to watch is known before a PR trips it.
    console.log(`  ${leanSummaryLine(sets)}`);
  }
}

console.log(exit === 0 ? "\nAll lean-size-cap checks passed." : "\nFAILED");
process.exit(exit);
