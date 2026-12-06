#!/usr/bin/env bun
/**
 * The lean size gate — the cap boundary, the messages, and the fail-closed arms.
 *
 * The counting rule itself lives in `lib/lean-size-gate.ts` as a pure module; the
 * row-by-row membership fixtures (lean-named directories, `.tsx`/`.mts`, case) live
 * in `test-lean-size-cap-membership.ts`, which imports that module and can therefore
 * be shown red against a mutated copy of it. This file runs the rule against the
 * real tree and pins what the gate says.
 *
 * The per-file 500-line gate (`test-file-size-limit.ts`) measures each file on its
 * own, so a directory can grow without bound by adding files: lean passed 20,000
 * lines across 95 flat `.ts` files without a single file breaching its cap. Nothing
 * anywhere measured the directory total, so the size of the lean engine was nobody's
 * number.
 *
 * **One budget, both sets of lean code.** The gate counts every lean source file
 * under `extension/src/lean/` AND every `extension/src/lean-*` sibling (a file, or a
 * directory of them), and holds the two together against one cap. It counted the
 * directory alone while the siblings carried thousands of lines the cap never saw,
 * so a sibling was a way around the cap and the number was not the engine's size.
 *
 * **One number: a 38,000-line hard cap, checked against the literal in the rule
 * module.** The ceiling for the engine as a whole is an operator decision, so the
 * gate does not read it from a file the same PR could edit. Growth below the cap is
 * policed by review, not by a committed budget a PR has to raise: a budget turns
 * every legitimate addition into an operator-merged `.pi/` change, which is a gate on
 * the merge rather than on the code. The run prints both set totals, the combined
 * total and the headroom, so the number stays visible in the log of every PR.
 *
 * **Neither set may be empty.** A counted set with no files is a failure, not a
 * zero: deleting the siblings, or the whole directory, would otherwise hand the cap
 * back. That is a different verdict from the fail-closed rule — one says the set was
 * read and holds nothing, the other says it could not be read.
 *
 * **Fails closed, for a file as well as a directory.** A tree that cannot be counted
 * is a gate failure, never a total of zero: counting an unmeasured tree as empty is
 * how a size gate begins reporting a confident wrong answer. Replacing an unreadable
 * file's throw with `continue` must red a row, so both sets have a mode-000 file.
 *
 * **Proven in both directions.** The cap boundary is pinned on each side and the
 * failing arm is shown red on a deliberate fixture input. A gate never observed to
 * fail is worthless.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  assert,
  canDenyReadByMode,
  failures,
  independentCount,
} from "./lib/lean-size-cap-fixtures.ts";
import {
  DIR_SET,
  HARD_CAP,
  LEAN_DIR,
  type LeanSetCount,
  SIBLING_SET,
  checkLeanSets,
  countLeanTree,
  leanSummaryLine,
} from "./lib/lean-size-gate.ts";

const EXTENSION_ROOT = path.join(import.meta.dirname, "..");

/**
 * A canary's verdict. A missing verdict must read FALSE: `verdict?.includes(x)`
 * gives `null` for an absent one and `(verdict ?? "").includes(x)` gives false for a
 * needed needle, and either lets a gate that never flagged anything look green next
 * to the `?? "passed"` the message already prints. Absence is named, and a canary
 * that cannot fail cannot prove anything.
 */
function flagged(verdict: string | null, ...needles: string[]): boolean {
  if (verdict === null) return false;
  return needles.every((needle) => verdict.includes(needle));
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
  const noDir = checkLeanSets([
    { name: DIR_SET, total: 0, files: 0 },
    { name: SIBLING_SET, total: 120, files: 4 },
  ]);
  for (const [verdict, name] of [
    [noSiblings, SIBLING_SET],
    [noDir, DIR_SET],
  ] as const) {
    assert(
      flagged(verdict, name, "no counted lean source file"),
      `canary: an empty ${name} IS a failure that names that set (${verdict ?? "passed"})`,
    );
  }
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
    writeFileSync(path.join(lean, "notes.md"), "x\n".repeat(100)); // not source
    writeFileSync(path.join(lean, "types.d.ts"), "x\n".repeat(100)); // .d.ts never counts
    const nested = path.join(lean, "nested");
    mkdirSync(nested);
    writeFileSync(path.join(nested, "d.ts"), "x\n".repeat(100)); // nested .ts COUNTS
    writeFileSync(path.join(nested, "notes.md"), "x\n".repeat(100)); // nested, still not source
    writeFileSync(path.join(nested, "nested.d.ts"), "x\n".repeat(100)); // nested .d.ts never counts
    // The sibling set: a nested `src/lean/lean-foo.ts` belongs to the directory
    // set (it is the 100-line `lean-nested.ts` below) and must not count twice.
    writeFileSync(path.join(fixture, "src", "lean-one.ts"), "x\n".repeat(20));
    writeFileSync(path.join(fixture, "src", "lean-two.ts"), "x\n".repeat(7));
    writeFileSync(path.join(fixture, "src", "lean-typings.d.ts"), "x\n".repeat(100));
    writeFileSync(path.join(fixture, "src", "not-lean.ts"), "x\n".repeat(100));
    writeFileSync(path.join(nested, "lean-nested.ts"), "x\n".repeat(100));
    writeFileSync(path.join(fixture, "outside.ts"), "x\n".repeat(1000));
    // A sibling that is a symlink out of the tree: not read, not counted. If the
    // platform refuses the link the assertion still holds, since a real file at
    // that name would change the expected total and is never written.
    try {
      symlinkSync(path.join(fixture, "outside.ts"), path.join(fixture, "src", "lean-linked.ts"));
    } catch {
      /* symlink unsupported here */
    }
    const sets = countLeanTree(fixture);
    const dir = sets[0] ?? { name: "", total: 0, files: 0 };
    const siblings = sets[1] ?? { name: "", total: 0, files: 0 };
    assert(
      dir.name === DIR_SET && dir.total === 217 && dir.files === 5,
      `canary: the directory counter recurses and sums source files with wc -l semantics, .md and .d.ts excluded (got ${dir.total} lines over ${dir.files} files, want 217 over 5)`,
    );
    assert(
      siblings.name === SIBLING_SET && siblings.total === 27 && siblings.files === 2,
      `canary: the sibling counter excludes .d.ts and non-siblings, and skips a symlinked sibling (got ${siblings.total} lines over ${siblings.files} files, want 27 over 2)`,
    );
    assert(
      dir.total + siblings.total === 244,
      `canary: the two sets are disjoint and sum to one total (got ${dir.total + siblings.total}, want 244) — a lean-named file nested under src/lean counts once, not twice`,
    );
    // The same tree against a fixture cap it does exceed, so the over-cap arm is
    // shown red on a fixture input and not only on the real tree.
    const over = checkLeanSets(sets, 10);
    assert(
      flagged(over, "over the 10-line hard cap by 234"),
      `canary: the same fixture, sized over a fixture cap, IS flagged red (${over ?? "not flagged"})`,
    );
    assert(
      checkLeanSets(sets, 244) === null,
      "canary: the same fixture exactly at a fixture cap is green",
    );
    // The sibling set is no longer a way around the cap: lean code moved into a
    // sibling past the cap fails the gate. `moved` states the rule on rows; the
    // `big` tree below shows it on bytes actually on disk.
    const moved = checkLeanSets(
      [
        { name: DIR_SET, total: 100, files: 4 },
        { name: SIBLING_SET, total: 10_000, files: 30 },
      ],
      5_000,
    );
    assert(
      flagged(moved, "combined 10100 vs cap 5000"),
      `canary: lean code that lives in siblings past the cap IS flagged red (${moved ?? "not flagged"})`,
    );
    // A real sibling file on disk past the cap, so the rule is shown on bytes and
    // not only on a hand-built row. Nothing here writes under extension/src.
    const big = mkdtempSync(path.join(tmpdir(), "pi-ens-leansib-"));
    try {
      mkdirSync(path.join(big, LEAN_DIR), { recursive: true });
      writeFileSync(path.join(big, LEAN_DIR, "small.ts"), "x\n".repeat(10));
      writeFileSync(path.join(big, "src", "lean-huge.ts"), "x\n".repeat(9_000));
      const bigRows = countLeanTree(big);
      assert(
        flagged(checkLeanSets(bigRows, 5_000), `${SIBLING_SET} 9000`, "combined 9010 vs cap 5000"),
        "canary: a sibling .ts file on disk past the cap FAILS the gate",
      );
      assert(
        checkLeanSets(bigRows, 9_010) === null,
        "canary: the same on-disk sibling tree exactly at the cap is green",
      );
    } finally {
      rmSync(big, { recursive: true, force: true });
    }
    // The ways the tree becomes unmeasurable must each throw rather than return 0.
    // Root ignores mode 000, so the unreadable arms are only observable as non-root.
    const missing = mkdtempSync(path.join(tmpdir(), "pi-ens-leanmissing-"));
    let missingErr = "";
    try {
      countLeanTree(missing);
    } catch (err) {
      missingErr = err instanceof Error ? err.message : `non-gate throw: ${err}`;
    }
    rmSync(missing, { recursive: true, force: true });
    assert(
      missingErr.includes("is not readable") && missingErr.includes("ENOENT"),
      `canary: a missing lean directory THROWS instead of counting as 0 (${missingErr || "no throw"})`,
    );
    // One unreadable FILE per set. The sibling row is the one the attack row found:
    // with the sibling's throw replaced by `continue` the tree measures 0 and the
    // gate stays green, so this row is what pins it. Each tree is built so the
    // containing DIRECTORY is readable and only the file is not, or the directory
    // throw fires first and the file arm is never reached.
    const blockedTree = path.join(fixture, "blocked");
    mkdirSync(path.join(blockedTree, LEAN_DIR), { recursive: true });
    const blockedDirFile = path.join(blockedTree, LEAN_DIR, "blocked.ts");
    writeFileSync(blockedDirFile, "x\n".repeat(4));
    const blockedSibling = path.join(blockedTree, "src", "lean-blocked.ts");
    mkdirSync(path.dirname(blockedSibling), { recursive: true });
    writeFileSync(blockedSibling, "x\n".repeat(6));
    const readErr = () => {
      try {
        countLeanTree(blockedTree);
        return "";
      } catch (err) {
        return err instanceof Error ? err.message : `non-gate throw: ${err}`;
      }
    };
    if (canDenyReadByMode) chmodSync(blockedSibling, 0o000);
    const sibErr = readErr();
    if (canDenyReadByMode) chmodSync(blockedSibling, 0o644);
    if (canDenyReadByMode) chmodSync(blockedDirFile, 0o000);
    const dirErr = readErr();
    if (canDenyReadByMode) chmodSync(blockedDirFile, 0o644);
    const why = canDenyReadByMode ? "" : " (not observable: root, or chmod cannot deny reads)";
    assert(
      dirErr.includes("is not readable") && dirErr.includes("src/lean/blocked.ts"),
      `canary: an unreadable FILE in the directory set THROWS instead of counting as 0 (${dirErr || "no throw"}${why})`,
    );
    assert(
      sibErr.includes("is not readable") && sibErr.includes("lean-blocked.ts"),
      `canary: an unreadable FILE in the sibling set THROWS instead of counting as 0 (${sibErr || "no throw"}${why})`,
    );
    // An empty sibling directory is the empty-set refusal, NOT the unreadable-tree
    // throw: the tree was read and there was nothing in it to count.
    const noSibs = mkdtempSync(path.join(tmpdir(), "pi-ens-leansibempty-"));
    let emptyVerdict = "";
    let emptyThrew = "";
    try {
      mkdirSync(path.join(noSibs, LEAN_DIR), { recursive: true });
      writeFileSync(path.join(noSibs, LEAN_DIR, "a.ts"), "x\n");
      emptyThrew = existsSync(path.join(noSibs, "src")) ? "no throw" : "countLeanTree threw";
      emptyVerdict = checkLeanSets(countLeanTree(noSibs), 100) ?? "passed";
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
    // Neither counted set may be empty on the tree that actually ships, and its
    // numbers are computed from that tree rather than carried as literals.
    for (const row of sets) {
      assert(
        row.files > 0 && row.total > 0,
        `the real tree has counted files in ${row.name} (${row.files} files, ${row.total} lines)`,
      );
    }
    // A recount by a different walker (`lstatSync`, not the gate's `withFileTypes`
    // entries) has to agree, so a mutated walker cannot agree with itself.
    let agree = sets.length === 2;
    for (const row of sets) {
      const mine = independentCount(EXTENSION_ROOT, {
        dir: row.name === DIR_SET,
        sibling: row.name === SIBLING_SET,
      });
      if (mine.total !== row.total || mine.files !== row.files) {
        agree = false;
        console.error(
          `  recount disagrees for ${row.name}: ${mine.files} files / ${mine.total} lines vs gate ${row.files} / ${row.total}`,
        );
      }
    }
    assert(agree, "an independent recount of the real tree agrees with both counted sets");
    // The totals and the headroom before the cap, printed on every run so the
    // number to watch is known before a PR trips it.
    console.log(`  ${leanSummaryLine(sets)}`);
  }
}

console.log(failures() === 0 ? "\nAll lean-size-cap checks passed." : "\nFAILED");
process.exit(failures());
