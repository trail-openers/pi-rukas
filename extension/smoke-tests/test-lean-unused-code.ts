#!/usr/bin/env bun
/**
 * The lean unused-code gate — its scope, its fail-closed arms, and its mutant proof.
 *
 * `extension/biome.json` switches biome's three unused-code rules to `error` for the
 * lean set alone (`overrides[]` with an inner `linter.rules`, the shape the pinned
 * biome 1.9.4 accepts). This file is what makes that switch mean something: it runs
 * the gate over the real tree, and it is observed RED on planted dead code. A rule
 * enabled in config but never seen failing proves nothing (AGENTS.md §6).
 *
 * What is pinned here:
 *   1. **The real tree reads clean** — zero findings, and the measured scope printed
 *      per set, so a narrowed scope is visible rather than silently green.
 *   2. **No set may measure zero files.** A dropped headless file or a changed
 *      predicate is a failure with its own words, not a clean run over nothing.
 *   3. **Fail closed.** A missing binary, an unparsable report, a non-zero exit with
 *      nothing to explain it, an empty file list, and an unreadable tree each read as
 *      a gate failure — never as zero findings.
 *   4. **The mutant proof**, on copies under a throwaway tree: a planted unused import
 *      and a planted unused parameter are both reported, and the same gate over the
 *      unmutated copies reads zero.
 *   5. **Membership**: a NEW `src/lean-*.ts` file is in scope without a hand list, and
 *      a new `src/headless/work-lean-*.ts` — which the size gate's predicate cannot
 *      name — is flagged as OUTSIDE the set rather than silently ungated.
 */
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assert, failures, makeTemp, removeTemp } from "./lib/lean-size-cap-fixtures.ts";
import { countsAsSource } from "./lib/lean-size-gate.ts";
import {
  BIOME_BIN,
  DIR_SET,
  GATE_SETS,
  type GateFile,
  type GateRun,
  HEADLESS_SET,
  SIBLING_SET,
  biomeArgv,
  checkGateRun,
  gateFiles,
  ownedFindings,
  runBiome,
  setCounts,
  unusedCodeSummaryLine,
} from "./lib/lean-unused-code-gate.ts";

const EXTENSION_ROOT = path.join(import.meta.dirname, "..");

/** A canary's verdict: an absent one reads FALSE, so a gate that flagged nothing cannot look green. */
function flagged(verdict: string | null, ...needles: string[]): boolean {
  if (verdict === null) return false;
  return needles.every((needle) => verdict.includes(needle));
}

/**
 * The two ways this gate can have no verdict — biome could not run, or checked no
 * file — collapsed into the `flagged` verdict the whole suite judges with. `flagged`
 * reads an absent verdict as FALSE, which is the point: a gate that produced nothing
 * cannot report itself as clean.
 */
function noVerdict(run: GateRun): string | null {
  if (run.unavailable !== null) return `biome could not run: ${run.unavailable}`;
  if (run.files === 0) return "biome checked 0 files";
  return null;
}

/** A run shaped like a real clean measurement of `n` files. */
function cleanRun(files: number): GateRun {
  return { files, findings: [], unavailable: null, raw: "" };
}

/** A finding at a fixed position in `file`, for the per-set arithmetic. */
function findingAt(file: string, line: number, column: number, rule: string) {
  return { file, line, column, rule: `lint/correctness/${rule}` };
}

// ---------------------------------------------- the real tree is clean, and says so

{
  let files: GateFile[] | null = null;
  try {
    files = gateFiles(EXTENSION_ROOT);
  } catch (err) {
    assert(
      false,
      `the gate cannot name its own file set: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (files !== null) {
    assert(
      files.length > 0,
      `the gate's scope is non-empty on the real tree (${files.length} files)`,
    );
    const run = runBiome(
      EXTENSION_ROOT,
      files.map((f) => f.rel),
    );
    const verdict = checkGateRun(files, run);
    assert(verdict === null, verdict ?? unusedCodeSummaryLine(files, run));
    console.log(`  ${unusedCodeSummaryLine(files, run)}`);
    for (const set of GATE_SETS) {
      const c = setCounts(files, run, set);
      assert(
        c.files > 0,
        `set ${set} measured ${c.files} files on the real tree (a set that matches nothing is a broken gate)`,
      );
    }
    // The line itself carries the per-set numbers, so a scope narrowing is in the log.
    const line = unusedCodeSummaryLine(files, run);
    for (const needle of [DIR_SET, SIBLING_SET, HEADLESS_SET, "files /", String(files.length)]) {
      assert(line.includes(needle), `the scope line names ${JSON.stringify(needle)}`);
    }
  }
}

// ---------------------------------------------- a set that measures nothing is red

{
  const sample: GateFile[] = [
    { set: DIR_SET, rel: "src/lean/a.ts", full: "/x/src/lean/a.ts" },
    { set: SIBLING_SET, rel: "src/lean-b.ts", full: "/x/src/lean-b.ts" },
  ];
  const verdict = checkGateRun(sample, cleanRun(2));
  assert(
    flagged(verdict, HEADLESS_SET, "matched no file"),
    `canary: a scope missing its headless files IS a failure that names them (${verdict ?? "passed"})`,
  );
  const noDir = checkGateRun(
    [
      { set: SIBLING_SET, rel: "src/lean-b.ts", full: "/x/src/lean-b.ts" },
      { set: HEADLESS_SET, rel: "src/headless/work-lean.ts", full: "/x/src/headless/work-lean.ts" },
    ],
    cleanRun(2),
  );
  assert(
    flagged(noDir, DIR_SET),
    `canary: a scope that lost src/lean/ IS a failure that names that set (${noDir ?? "passed"})`,
  );
  assert(
    checkGateRun(
      [
        { set: DIR_SET, rel: "a.ts", full: "/x/a.ts" },
        { set: SIBLING_SET, rel: "b.ts", full: "/x/b.ts" },
        { set: HEADLESS_SET, rel: "c.ts", full: "/x/c.ts" },
      ],
      cleanRun(3),
    ) === null,
    "canary: all three sets measured and zero findings reads CLEAN (the green arm is not vacuous)",
  );
}

// ---------------------------------------------- fail closed: no verdict, no pass

{
  const files: GateFile[] = [
    { set: DIR_SET, rel: "a.ts", full: "/x/a.ts" },
    { set: SIBLING_SET, rel: "b.ts", full: "/x/b.ts" },
    { set: HEADLESS_SET, rel: "c.ts", full: "/x/c.ts" },
  ];
  const arms: [string, GateRun][] = [
    [
      "missing binary",
      { files: 0, findings: [], unavailable: "the pinned biome is missing", raw: "" },
    ],
    ["unparsable report", { files: 0, findings: [], unavailable: "no parsable report", raw: "" }],
    [
      "silent non-zero exit",
      { files: 0, findings: [], unavailable: "exit with no findings", raw: "" },
    ],
  ];
  for (const [name, run] of arms) {
    const verdict = checkGateRun(files, run);
    assert(
      flagged(verdict, "could not run"),
      `canary: the ${name} arm FAILS the gate rather than reading clean (${verdict ?? "passed"})`,
    );
  }
  // A run that reported files but found nothing in any set is the narrowed-scope arm.
  assert(
    flagged(checkGateRun(files, cleanRun(0)), "checked 0 files"),
    "canary: a run over 0 measured files is a failure, not a clean tree",
  );
  // Findings must read red, and must be listed with position and rule.
  const found = checkGateRun(files, {
    files: 3,
    findings: [
      findingAt("/x/a.ts", 7, 10, "noUnusedImports"),
      findingAt("/x/c.ts", 3, 12, "noUnusedFunctionParameters"),
    ],
    unavailable: null,
    raw: "",
  });
  assert(
    flagged(found, "2 unused-code finding(s)", "a.ts:7:10", "c.ts:3:12"),
    `canary: findings ARE red and carry file:line:column and rule (${found ?? "passed"})`,
  );
  assert(
    (found ?? "").includes("noUnusedFunctionParameters"),
    `the red message names each finding's rule (${found ?? "passed"})`,
  );
  // A diagnostic from a rule this gate does not own must not decide the verdict, but
  // must also never be counted: the summary is owned-rule findings only.
  const foreign = ownedFindings({
    files: 3,
    findings: [findingAt("/x/a.ts", 1, 1, "noExplicitAny")],
    unavailable: null,
    raw: "",
  });
  assert(
    foreign.length === 0,
    "a finding from a rule outside the three is not counted by this gate",
  );
}

// ---------------------------------------------- the invocation names the pinned binary

{
  const argv = biomeArgv(["src/lean/a.ts"]);
  assert(argv[0] === BIOME_BIN, `the argv runs the pinned biome at ${BIOME_BIN}`);
  assert(
    !/bunx|npx|\bbun\s+x\b/.test(argv.join(" ")),
    `canary: no launcher appears in the argv (${argv.join(" ")})`,
  );
  assert(
    argv.includes("--reporter=json") && argv.includes("--max-diagnostics=none"),
    "the argv asks for the machine-readable reporter and no diagnostic cap (a cap hides findings)",
  );
  assert(
    existsSync(path.join(EXTENSION_ROOT, BIOME_BIN)),
    `the pinned biome is installed at ${BIOME_BIN} (an absent one is a fail-closed condition, not a skip)`,
  );
}

// ---------------------------------------------- the mutant proof, on copies

{
  const tmp = makeTemp("leanunused");
  try {
    // A throwaway extension root: the gate's own counting rule says what is in scope,
    // so the fixture only has to LOOK like the tree (src/lean/, a src/lean-* sibling,
    // the headless files) and hold the pinned config, copied rather than shared so
    // nothing here can write into the real checkout.
    const root = path.join(tmp, "ext");
    for (const dir of [path.join(root, "src", "lean"), path.join(root, "src", "headless")]) {
      mkdirSync(dir, { recursive: true });
    }
    copyFileSync(path.join(EXTENSION_ROOT, "biome.json"), path.join(root, "biome.json"));
    const clean = {
      "src/lean/quiet.ts": "export const quiet = 1;\n",
      "src/lean-brother.ts": "export const brother = 2;\n",
      "src/headless/work-lean.ts": "export const verb = 3;\n",
      "src/headless/work-lean-result.ts": "export const projection = 4;\n",
      "src/headless/work-lean-restart.ts": "export const restart = 5;\n",
    } as const;
    for (const [rel, body] of Object.entries(clean)) {
      writeFileSync(path.join(root, rel), body);
    }
    // The gate's own path list, exactly as the real-tree run builds it: relative,
    // explicit, no globs.
    const files = gateFiles(root);
    assert(
      files.length === Object.keys(clean).length,
      `canary: the fixture's files are all in the gate's scope (${files.length}, want ${Object.keys(clean).length})`,
    );
    const runOf = (list: string[]) =>
      runBiome(
        EXTENSION_ROOT,
        list.map((r) => path.join(root, r)),
      );

    const baseline = runOf(Object.keys(clean));
    assert(
      baseline.unavailable === null,
      `canary: the unmutated fixture copies measure clean rather than unavailable (${baseline.unavailable ?? "ok"})`,
    );
    assert(
      ownedFindings(baseline).length === 0 && checkGateRun(files, baseline) === null,
      `canary: the canary CAN pass — unmutated copies read zero findings (${ownedFindings(baseline).length})`,
    );

    // Mutant 1: an unused import in a lean-directory file.
    const importTarget = path.join(root, "src/lean/quiet.ts");
    const before = clean["src/lean/quiet.ts"];
    writeFileSync(importTarget, `import { unusedProbe } from "./sibling.ts";\n${before}`);
    const m1 = runOf(Object.keys(clean));
    const v1 = checkGateRun(files, m1);
    assert(
      flagged(v1, "1 unused-code finding(s)", "quiet.ts:1:10", "noUnusedImports"),
      `canary: a planted unused import IS reported as exactly one finding, at its position (${v1 ?? "passed"})`,
    );
    console.log(`    ${v1}`);
    writeFileSync(importTarget, before);

    // Mutant 2: an unused parameter, which biome reports under BOTH rules — the count
    // is rule+position pairs, never raw diagnostic lines.
    const paramTarget = path.join(root, "src/lean-brother.ts");
    const beforeParam = clean["src/lean-brother.ts"];
    writeFileSync(
      paramTarget,
      `${beforeParam}export function f(unusedParam: number): number {\n  return 1;\n}\n`,
    );
    const m2 = runOf(Object.keys(clean));
    const v2 = checkGateRun(files, m2);
    const counted = ownedFindings(m2);
    assert(
      flagged(v2, "unused-code finding(s)", "lean-brother.ts:2:19"),
      `canary: a planted unused parameter IS reported at its position (${v2 ?? "passed"})`,
    );
    assert(
      counted.length === 2 &&
        counted.some((f) => f.rule.endsWith("noUnusedFunctionParameters")) &&
        counted.some((f) => f.rule.endsWith("noUnusedVariables")),
      `an unused parameter counts as two rule+position pairs, the two rules' own reports (${counted.map((f) => f.rule).join(", ")})`,
    );
    console.log(`    ${v2}`);
    writeFileSync(paramTarget, beforeParam);

    // Restoring is real, not assumed: after both mutations are undone the same tree
    // reads zero again, so the rows above were measured against these very bytes.
    const after = runOf(Object.keys(clean));
    assert(
      checkGateRun(files, after) === null,
      "canary: the same fixture reads clean again once the planted code is gone",
    );

    // The run whose files are passed from a stale list (a deleted file) fails closed
    // rather than reading clean: biome has nothing to say about a path that is gone.
    const stale = runOf([...Object.keys(clean), "src/lean/deleted-by-another-run.ts"]);
    const staleVerdict = checkGateRun(files, stale);
    assert(
      staleVerdict !== null,
      `canary: a file list that no longer matches the tree is NOT a clean verdict (${staleVerdict ?? "passed"})`,
    );
  } finally {
    removeTemp(tmp);
  }
}

// ---------------------------------------------- fail closed against the pinned binary

{
  const tmp = makeTemp("leanunusedfail");
  try {
    const root = path.join(tmp, "ext");
    mkdirSync(path.join(root, "src", "lean"), { recursive: true });
    writeFileSync(path.join(root, "src", "lean", "a.ts"), "export const a = 1;\n");
    // No node_modules at all: the pinned binary simply is not there.
    const missing = runBiome(root, ["src/lean/a.ts"]);
    assert(
      flagged(noVerdict(missing), BIOME_BIN, "could not run"),
      `canary: a missing pinned biome is an unavailable verdict naming the path (${missing.unavailable ?? "clean"})`,
    );
    assert(
      checkGateRun(
        [{ set: DIR_SET, rel: "src/lean/a.ts", full: path.join(root, "src/lean/a.ts") }],
        missing,
      ) !== null,
      "canary: the missing-binary arm FAILS the gate, and is never zero findings",
    );
    // An empty file list is the empty-scope arm, decided before biome is even run.
    const none = runBiome(EXTENSION_ROOT, []);
    assert(
      flagged(noVerdict(none), "empty"),
      `canary: an empty file list is unavailable, not clean (${none.unavailable ?? "clean"})`,
    );
  } finally {
    removeTemp(tmp);
  }
}

// ---------------------------------------------- membership: new files, and the hole

{
  const tmp = makeTemp("leanunusedmember");
  try {
    const root = path.join(tmp, "ext");
    mkdirSync(path.join(root, "src", "lean", "nested"), { recursive: true });
    mkdirSync(path.join(root, "src", "headless"), { recursive: true });
    writeFileSync(path.join(root, "src", "lean", "a.ts"), "export const a = 1;\n");
    writeFileSync(path.join(root, "src", "lean", "nested", "b.ts"), "export const b = 1;\n");
    writeFileSync(path.join(root, "src", "lean-old.ts"), "export const c = 1;\n");
    writeFileSync(path.join(root, "src", "headless", "work-lean.ts"), "export const d = 1;\n");
    writeFileSync(
      path.join(root, "src", "headless", "work-lean-result.ts"),
      "export const e = 1;\n",
    );
    writeFileSync(
      path.join(root, "src", "headless", "work-lean-restart.ts"),
      "export const restart = 1;\n",
    );
    writeFileSync(path.join(root, "src", "not-lean.ts"), "export const f = 1;\n");
    writeFileSync(path.join(root, "src", "lean-types.d.ts"), "export const g: number;\n");

    const rel = (files: GateFile[]) =>
      files
        .map((f) => f.rel)
        .sort()
        .join(",");
    const listed = rel(gateFiles(root));
    assert(
      listed.includes(path.join("src", "lean", "nested", "b.ts")),
      `canary: a nested file under src/lean/ is in scope without a hand list (${listed})`,
    );
    // A declaration file is never lean source: the size gate's own predicate
    // (`countsAsSource`) excludes `.d.ts`, and the fixture carries one to prove the
    // scope honours it — a substring match on a name would read as a hit here.
    assert(
      listed
        .split(",")
        .filter((r) => r !== "")
        .every((r) => countsAsSource(path.basename(r))),
      `canary: every scoped file is one the size gate's predicate counts as source (${listed})`,
    );
    // A NEW sibling is covered automatically — the row the ticket asks for: nothing in
    // this module lists files by hand, so the new file is in the set on creation.
    writeFileSync(path.join(root, "src", "lean-brand-new.ts"), "export const h = 1;\n");
    const withNew = rel(gateFiles(root));
    assert(
      withNew.includes("lean-brand-new.ts") && withNew !== listed,
      `canary: a NEW src/lean-*.ts file IS in the gate's scope with no edit to the gate (${withNew})`,
    );
    // And the hole the predicate cannot reach, stated rather than silently ungated:
    // the size gate's predicate is name-based, so a new `src/headless/work-lean-*.ts`
    // belongs to no counted set. The gate says so instead of measuring nothing.
    writeFileSync(
      path.join(root, "src", "headless", "work-lean-audit.ts"),
      "export const i = 1;\n",
    );
    const withAudit = gateFiles(root);
    const auditInSet = withAudit.some((f) => f.rel.includes("work-lean-audit.ts"));
    assert(
      !auditInSet,
      "a new src/headless/work-lean-*.ts is OUTSIDE the headless files the gate names by hand",
    );
    // Which is visible, not silent: the scope line prints the headless set's file count
    // every run, so a fourth file nobody measures shows as 3 while the directory holds 4.
    const line = unusedCodeSummaryLine(withAudit, cleanRun(withAudit.length));
    const headlessFiles = withAudit.filter((f) => f.set === HEADLESS_SET).map((f) => f.rel);
    assert(
      headlessFiles.length === 3 && line.includes(`3 files / 0 findings in ${HEADLESS_SET}`),
      `canary: the scope line states the headless set's file count, so an unmeasured fourth file is visible (${headlessFiles.join(", ")})`,
    );
    // The unreadable-tree arm: the same fail-closed rule the size gate has.
    const broken = path.join(tmp, "broken");
    mkdirSync(broken, { recursive: true });
    let threw = "";
    try {
      gateFiles(broken);
    } catch (err) {
      threw = err instanceof Error ? err.message : String(err);
    }
    assert(
      threw.includes("not readable") || threw.includes("absent"),
      `canary: a tree the size gate cannot count throws here too, and is never an empty list (${threw || "no throw"})`,
    );
  } finally {
    removeTemp(tmp);
  }
}

console.log(failures() === 0 ? "\nAll lean-unused-code gate checks passed." : "\nFAILED");
process.exit(failures());
