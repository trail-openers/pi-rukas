#!/usr/bin/env bun
/**
 * Lean size gate — which entries are actually in the counted sets.
 *
 * The cap (`test-lean-size-cap.ts`) was green while 10,000–20,000 lines of lean
 * code sat outside both of its sets: the sibling set was
 * `isFile() && /^lean-.*\.ts$/`, so a DIRECTORY named `lean-x` under `extension/src`,
 * and any `lean-*.tsx` / `lean-*.mts` / `Lean-*.ts`, was counted by neither set.
 * The per-file ratchet cannot cover the hole — a directory of many small files
 * satisfies it — so this file pins membership itself, red first, on fixture trees.
 *
 * Three things are pinned here that the cap file does not:
 *   1. **The bypass is closed.** A lean-named directory (including a nested
 *      directory inside it), a `.tsx`, an `.mts` and an uppercase `Lean-*.ts` all
 *      count, and the total over the cap goes red.
 *   2. **The fail-closed arms, per set.** An unreadable FILE in either set throws
 *      `LeanCountError` rather than counting as 0 — with the rows marked skipped
 *      (not silently passed) where the host cannot deny a read by mode.
 *   3. **No environment escape hatch.** The cap is a literal: it reads 38,000 with
 *      `PI_ENSEMBLE_LEAN_SIZE_RATCHET=0` and `PI_ENSEMBLE_LEAN_CAP=1` in the
 *      environment, and the rule module's own source contains no `process.env`.
 *
 * It imports the rule from `lib/lean-size-gate.ts` — a module with no top-level
 * side effects — and not from the cap test. That distinction is the difference
 * between a test and a decoration: bun resolves a relative specifier against the
 * *importing* file, so `./test-lean-size-cap.ts` from a copy of this file elsewhere
 * in the tree imported that copy instead of the gate, and the real gate's script
 * half called `process.exit` mid-import, so this file's own rows never ran at all
 * while the run printed the imported suite's ✓s and exited 0. Rows here are shown
 * red against a mutated copy of the rule module; see `lib/lean-size-gate.ts`.
 */
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  assert,
  canDenyReadByMode,
  failures,
  independentCount,
  makeTemp,
  removeTemp,
  scanFound,
  writeFileLines,
} from "./lib/lean-size-cap-fixtures.ts";
import {
  DIR_SET,
  HARD_CAP,
  type LeanSetCount,
  SIBLING_SET,
  checkLeanSets,
  countLeanTree,
  countsAsSource,
} from "./lib/lean-size-gate.ts";

/** The rule module's source, read once for the no-env-var scan. */
const GATE_SOURCE = readFileSync(
  path.join(import.meta.dirname, "lib", "lean-size-gate.ts"),
  "utf8",
);

/** `{total, files}` for one named set, or zeros when the set is absent. */
function set(sets: LeanSetCount[], name: string): { total: number; files: number } {
  const found = sets.find((row) => row.name === name) ?? { total: 0, files: 0 };
  return { total: found.total, files: found.files };
}

/** The lines of the sibling set — the half the directory-only cap never saw. */
function siblings(sets: LeanSetCount[]): { total: number; files: number } {
  return set(sets, SIBLING_SET);
}

/**
 * A canary's verdict: absent reads FALSE, so a gate that flagged nothing cannot
 * look green beside the `?? "not flagged"` the message already prints.
 */
function flagged(verdict: string | null, ...needles: string[]): boolean {
  return verdict !== null && needles.every((needle) => verdict.includes(needle));
}

// ------------------------------------------- the bypass: lean-named DIRECTORIES

{
  const root = makeTemp("leanbypass");
  try {
    mkdirSync(path.join(root, "src", "lean"), { recursive: true });
    writeFileLines(path.join(root, "src", "lean", "a.ts"), 10);
    // The reported bypass, reproduced: this whole tree was invisible to the gate.
    const dir = path.join(root, "src", "lean-x");
    mkdirSync(path.join(dir, "nested"), { recursive: true });
    writeFileLines(path.join(dir, "one.ts"), 100);
    writeFileLines(path.join(dir, "two.ts"), 200);
    writeFileLines(path.join(dir, "three.ts"), 300);
    writeFileLines(path.join(dir, "nested", "deep.ts"), 400);
    writeFileLines(path.join(dir, "README.md"), 5000); // prose never counts
    const rows = countLeanTree(root);
    const sibs = siblings(rows);
    assert(
      sibs.total === 1000 && sibs.files === 4,
      `canary: a lean-named DIRECTORY under src/ IS in the sibling set with its nested files (got ${sibs.total} lines over ${sibs.files} files, want 1000 over 4)`,
    );
    assert(
      set(rows, DIR_SET).total === 10,
      `canary: the directory set is unaffected by the new sibling (got ${set(rows, DIR_SET).total}, want 10) — the sets stay disjoint`,
    );
    // The 10,000-line hole, on bytes: a lean-named directory that used to sail
    // through green now trips the cap.
    const big = makeTemp("leanbypassbig");
    try {
      mkdirSync(path.join(big, "src", "lean"), { recursive: true });
      writeFileLines(path.join(big, "src", "lean", "small.ts"), 10);
      const bigDir = path.join(big, "src", "lean-x");
      mkdirSync(bigDir, { recursive: true });
      for (let i = 0; i < 4; i++) writeFileLines(path.join(bigDir, `f${i}.ts`), 3_000);
      const bigRows = countLeanTree(big);
      // `flagged`, not `verdict?.includes(...)`: an absent verdict must read FALSE,
      // and the optional-chain form biome suggests reads null as a pass.
      const verdict = checkLeanSets(bigRows, 5_000);
      assert(
        flagged(verdict, "combined 12010 vs cap 5000"),
        `canary: 12,000 lines in a lean-named DIRECTORY IS flagged red against a fixture cap (${verdict ?? "not flagged"}) — the same tree was green before this fix`,
      );
      assert(
        checkLeanSets(bigRows, 12_010) === null,
        "canary: the same on-disk lean directory exactly at the cap is green (not vacuous)",
      );
    } finally {
      removeTemp(big);
    }
  } finally {
    removeTemp(root);
  }
}

// ------------------------------------------- extensions and case in the prefix

{
  const root = makeTemp("leanext");
  try {
    mkdirSync(path.join(root, "src", "lean"), { recursive: true });
    writeFileLines(path.join(root, "src", "lean", "a.ts"), 5);
    writeFileLines(path.join(root, "src", "lean-ui.tsx"), 11);
    writeFileLines(path.join(root, "src", "lean-mod.mts"), 13);
    writeFileLines(path.join(root, "src", "lean-types.d.ts"), 100);
    writeFileLines(path.join(root, "src", "lean-decls.d.mts"), 100);
    writeFileLines(path.join(root, "src", "lean-legacy.d.tsx"), 100);
    // A lean-named DIRECTORY holding the uppercase and mixed-case spellings: the
    // prefix match must be case-insensitive at every depth the set recurses.
    const mixed = path.join(root, "src", "Lean-Mixed");
    mkdirSync(mixed, { recursive: true });
    writeFileLines(path.join(mixed, "Lean-Upper.ts"), 17);
    // The negative controls, each a way the rule could over-count:
    writeFileLines(path.join(root, "src", "not-lean.ts"), 100); // no lean- prefix
    writeFileLines(path.join(root, "src", "leanx.ts"), 100); // no hyphen
    writeFileLines(path.join(root, "src", "x-lean-y.ts"), 100); // prefix, not substring
    mkdirSync(path.join(root, "src", "leanx-dir"), { recursive: true });
    writeFileLines(path.join(root, "src", "leanx-dir", "f.ts"), 100);
    const sibs = siblings(countLeanTree(root));
    assert(
      sibs.total === 41 && sibs.files === 3,
      `canary: .tsx/.mts siblings and an uppercase Lean-*.ts inside a lean-named directory count, .d.* and non-siblings do not (got ${sibs.total} lines over ${sibs.files} files, want 41 over 3)`,
    );
  } finally {
    removeTemp(root);
  }
}

// ------------------------------------------- the directory set takes .tsx/.mts

{
  const root = makeTemp("leanDirExt");
  try {
    mkdirSync(path.join(root, "src", "lean"), { recursive: true });
    writeFileLines(path.join(root, "src", "lean", "a.ts"), 4);
    writeFileLines(path.join(root, "src", "lean", "view.tsx"), 6);
    writeFileLines(path.join(root, "src", "lean", "mod.mts"), 8);
    writeFileLines(path.join(root, "src", "lean", "types.d.ts"), 100);
    const dir = set(countLeanTree(root), DIR_SET);
    assert(
      dir.total === 18 && dir.files === 3,
      `canary: the directory set counts .tsx and .mts and still excludes .d.ts (got ${dir.total} lines over ${dir.files} files, want 18 over 3)`,
    );
  } finally {
    removeTemp(root);
  }
}

// ------------------------------------------- one predicate decides both sets

{
  const yes = ["a.ts", "A.TS", "v.tsx", "m.mts", "x.mTS"];
  const no = ["a.d.ts", "a.D.mts", "notes.md", "run.sh", "a.tsx.txt", "readme"];
  assert(
    yes.every((n) => countsAsSource(n)),
    `canary: the shared predicate counts TypeScript of every spelling (${yes.filter((n) => !countsAsSource(n)).join(", ") || "none missed"})`,
  );
  assert(
    no.every((n) => !countsAsSource(n)),
    `canary: the shared predicate excludes declarations and non-TypeScript (${no.filter((n) => countsAsSource(n)).join(", ") || "none leaked"})`,
  );
  // One predicate, not two spellings: whatever it says must be what BOTH sets do
  // on disk, so a row that passes cannot be paid for by a second rule elsewhere.
  const root = makeTemp("leanpred");
  try {
    mkdirSync(path.join(root, "src", "lean"), { recursive: true });
    for (const name of [...yes, ...no]) {
      writeFileLines(path.join(root, "src", "lean", name), name.endsWith(".md") ? 7 : 3);
    }
    const want = yes.reduce((sum, name) => sum + (name.endsWith(".md") ? 7 : 3), 0);
    const dir = set(countLeanTree(root), DIR_SET);
    assert(
      dir.total === want && dir.files === yes.length,
      `canary: the directory set counts exactly the names the predicate accepts (${dir.files} files, ${dir.total} lines; want ${yes.length} files, ${want} lines)`,
    );
  } finally {
    removeTemp(root);
  }
}

// ------------------------------------------- an unreadable file in each set

{
  const root = makeTemp("leanunread");
  try {
    mkdirSync(path.join(root, "src", "lean"), { recursive: true });
    writeFileLines(path.join(root, "src", "lean", "ok.ts"), 3);
    const blockedDirFile = path.join(root, "src", "lean", "secret.ts");
    writeFileLines(blockedDirFile, 9);
    writeFileLines(path.join(root, "src", "lean-ok.ts"), 3);
    const blockedSibling = path.join(root, "src", "lean-secret.ts");
    writeFileLines(blockedSibling, 9);
    const note = canDenyReadByMode
      ? ""
      : " — skipped: running as root, or chmod cannot deny reads to this uid";
    if (canDenyReadByMode) {
      chmodSync(blockedDirFile, 0o000);
      chmodSync(blockedSibling, 0o000);
    }
    const threwOn = (label: string): string => {
      try {
        countLeanTree(root);
        return "no throw";
      } catch (err) {
        return err instanceof Error && err.constructor.name === "LeanCountError"
          ? `${err.constructor.name}: ${err.message}`
          : `non-gate throw: ${err}`;
      }
    };
    const dirErr = threwOn("dir");
    if (canDenyReadByMode) chmodSync(blockedDirFile, 0o644);
    const sibErr = threwOn("sibling");
    if (canDenyReadByMode) chmodSync(blockedSibling, 0o644);
    assert(
      !canDenyReadByMode || dirErr.startsWith("LeanCountError"),
      `an unreadable FILE in the directory set throws LeanCountError instead of counting 0 (${dirErr}${note})`,
    );
    assert(
      !canDenyReadByMode || sibErr.startsWith("LeanCountError"),
      `an unreadable FILE in the sibling set throws LeanCountError instead of counting 0 (${sibErr}${note})`,
    );
    assert(
      canDenyReadByMode,
      `canary: the two rows above are non-vacuous on this host (mode 000 denied reads: ${canDenyReadByMode})${note}`,
    );
  } finally {
    removeTemp(root);
  }
}

// ------------------------------------------- no environment escape hatch

{
  const envKeys = ["PI_ENSEMBLE_LEAN_SIZE_RATCHET", "PI_ENSEMBLE_LEAN_CAP"];
  const saved: Record<string, string | undefined> = {};
  for (const key of envKeys) saved[key] = process.env[key];
  process.env.PI_ENSEMBLE_LEAN_SIZE_RATCHET = "0";
  process.env.PI_ENSEMBLE_LEAN_CAP = "1";
  let capUnderHostileEnv: number | null = null;
  let verdictUnderHostileEnv: string | null | undefined;
  try {
    capUnderHostileEnv = HARD_CAP;
    const over = [
      { name: DIR_SET, total: 40_000, files: 1 },
      { name: SIBLING_SET, total: 0, files: 1 },
    ];
    verdictUnderHostileEnv = checkLeanSets(over);
  } finally {
    for (const key of envKeys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
  assert(
    capUnderHostileEnv === 38_000,
    `the exported cap is 38,000 with PI_ENSEMBLE_LEAN_SIZE_RATCHET=0 and PI_ENSEMBLE_LEAN_CAP=1 set (got ${String(capUnderHostileEnv)})`,
  );
  assert(
    (verdictUnderHostileEnv ?? "").includes("over the 38000-line hard cap"),
    `canary: a tree over 38,000 is still red with those env vars set (${verdictUnderHostileEnv ?? "not flagged"})`,
  );
  // The gate module never consults the environment at all — a cap read from an env
  // var would be switched off by the agent under review. Canary first: the scan is
  // not vacuous, because the neighbouring gate DOES read one and is found doing it.
  assert(
    scanFound(GATE_SOURCE, ["export function countLeanTree", "class LeanCountError", "HARD_CAP"]),
    "canary: the rule module's source was actually read and located by the scan (needles are findable)",
  );
  const siblingGate = readFileSync(
    path.join(import.meta.dirname, "test-file-size-limit.ts"),
    "utf8",
  );
  assert(
    siblingGate.includes("process.env"),
    "canary: the same scan finds process.env in a gate that does honour an env skip (scan is not vacuous)",
  );
  assert(
    !GATE_SOURCE.match(/process\.env\s*[.\[]/),
    "the lean size gate reads no environment variable — no env var switches the cap off",
  );
}

// ------------------------------------------- the real tree, recounted

{
  const extRoot = path.join(import.meta.dirname, "..");
  const sets = countLeanTree(extRoot);
  assert(
    sets.length === 2 && sets.every((s) => s.files > 0),
    `both counted sets are non-empty on the real tree (${sets.map((s) => `${s.name}: ${s.files}`).join(", ")})`,
  );
  // Independent recount by a different method, so the printed numbers are computed
  // from the tree and not from literals carried in this file.
  for (const row of sets) {
    const mine = independentCount(extRoot, {
      dir: row.name === DIR_SET,
      sibling: row.name === SIBLING_SET,
    });
    assert(
      mine.files === row.files && mine.total === row.total && mine.total > 0,
      `independent recount agrees with ${row.name} (${mine.files} files / ${mine.total} lines vs gate ${row.files} / ${row.total})`,
    );
  }
}

console.log(failures() === 0 ? "\nAll lean-size-cap membership checks passed." : "\nFAILED");
process.exit(failures());
