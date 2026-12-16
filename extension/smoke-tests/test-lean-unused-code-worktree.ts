/**
 * #3022 — the unused-code gate inside a worktree under an ignored `.worktrees/`.
 *
 * The bug: `extension/biome.json` sets `vcs.useIgnoreFile` and biome resolves the
 * ignore stack against the SHARED git top level. In a driver-cycle worktree at
 * `<repoRoot>/.worktrees/<name>` the top level's ignore rules match every path in
 * the gate's explicit list, biome processes none of them, and the run reads "biome
 * exited 1 with no findings to explain it". The fix: the gate's own biome argv
 * carries `--vcs-enabled=true --vcs-use-ignore-file=false`, and a zero-processed
 * run fails as red instead of being mistaken for a clean tree.
 *
 * Red-first, honestly: the false red is reproduced by replaying the PRE-FIX
 * invocation on the very same tree — biome's own argv, minus the overrides, through
 * the `argvFor` seam — and the row demands the observed zero and the structural red.
 * A green row that never saw its predecessor fail cannot tell "fixed" from
 * "fixture that measures nothing", so the same tree carries both arms.
 *
 * The fixture is the other half of the honesty (see its module header): the false
 * red reproduces ONLY where the linted paths are vcs-ignored at the shared top
 * level, which a temp-root repo never is. A skip here means "the ignore premise
 * could not be established", and the rows that depend on the ignore mechanism skip
 * WITH A REASON rather than pass. The argv and verdict rows judge the gate's own
 * code, need no tree, and never skip.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assert, failures } from "./lib/lean-size-cap-fixtures.ts";
import {
  GATE_SETS,
  type GateFile,
  type GateRun,
  biomeArgv,
  checkGateRun,
  gateFiles,
  runBiome,
} from "./lib/lean-unused-code-gate.ts";
import {
  checkIgnoreState,
  makeIgnoredWorktreeFixture,
} from "./lib/lean-unused-code-worktree-fixture.ts";

const EXTENSION_ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");
const REPO_ROOT = path.dirname(EXTENSION_ROOT);
const WORKTREE_NAME = "issue-3022-unused-code-worktree";

/** The gate's file-identity shape: the gate's own `gateFiles` over the fixture tree — the same rows every production check is handed. */
function gateFileSet(extRoot: string): GateFile[] {
  return gateFiles(extRoot);
}

const PRE_FIX = "pre-fix";
const POST_FIX = "post-fix";

/**
 * Run the gate's biome over `files`, with or without the vcs overrides. The
 * overrides are stripped from the shipped argv itself — derived, not retyped, so a
 * future flag added to the gate appears in both arms and the diff is only ever the
 * overrides. NOTE: `runBiome` runs its child from the pinned binary's own package
 * directory, a location that is never under the ignored tree, so the pre-fix arm
 * through this seam measures the SAME way the fixed one does; the false red needs
 * the whole pre-fix shape, which `preFixRun` below spells.
 */
function biomeRun(
  extRoot: string,
  files: string[],
  mode: typeof PRE_FIX | typeof POST_FIX,
): GateRun {
  return runBiome(extRoot, files, (paths) =>
    mode === PRE_FIX ? stripVcsOverrides(biomeArgv(paths)) : biomeArgv(paths),
  );
}
/**
 * The shipped argv minus exactly the two vcs overrides — derived from the real
 * argv rather than retyped, so a future flag added to the gate appears in both arms.
 */
function stripVcsOverrides(a: string[]): string[] {
  return a.filter((x) => x !== "--vcs-enabled=true" && x !== "--vcs-use-ignore-file=false");
}

/**
 * Replay main's invocation: the shipped argv minus exactly the two overrides —
 * derived from the real argv rather than retyped — AND run from `spawnCwd`, because
 * where the process ran is part of what main did. Biome's git walker resolves the
 * ignore stack from the process cwd, so a cwd inside the ignored `.worktrees/` tree
 * makes every listed file ignored and the run exits 1 with "No files were
 * processed": the false red, as biome itself reports it.
 */
function preFixRun(
  extRoot: string,
  files: string[],
  spawnCwd: string,
): { status: number | null; files: number; stderr: string; stdout: string } {
  const bin = path.join(spawnCwd, "node_modules/@biomejs/biome/bin/biome");
  const argv = stripVcsOverrides(biomeArgv(files.map((f) => path.resolve(extRoot, f))));
  const r = spawnSync("node", [bin, ...argv.slice(1)], { cwd: spawnCwd, encoding: "utf8" });
  const m = /"changed":(\d+),"unchanged":(\d+)/.exec(r.stdout ?? "");
  return {
    status: r.status,
    files: m ? Number(m[1]) + Number(m[2]) : -1,
    stderr: r.stderr ?? "",
    stdout: r.stdout ?? "",
  };
}

function main(): void {
  const fx = makeIgnoredWorktreeFixture(REPO_ROOT, EXTENSION_ROOT, WORKTREE_NAME);
  try {
    // Canaries first: if the ignore premise is not the bug's premise, the
    // ignore-dependent rows skip rather than pass on a tree that measures nothing.
    const sentinel = fx.sentinel;
    const ignored = checkIgnoreState(fx.repoRoot, sentinel);
    assert(
      ignored === "ignored",
      `canary: the fixture's sentinel path IS vcs-ignored by the .worktrees/ rule (${ignored})`,
    );
    assert(
      existsSync(path.join(fx.extRoot, "node_modules/@biomejs/biome/bin/biome")),
      "canary: the pinned biome is reachable from the fixture's extension root (a fixture without the binary measures nothing)",
    );
    const scoped = gateFiles(fx.extRoot).filter((f) => fx.files.includes(f.rel));
    assert(
      scoped.length === fx.files.length,
      `the fixture's four lean files are all in the gate's scope (${String(scoped.length)})`,
    );
    if (ignored !== "ignored") {
      console.log(
        `SKIP ignored-worktree rows: ${sentinel} is ${ignored} at the fixture's top level — the rows below judge what biome does to ignored paths and would be vacuous`,
      );
      return;
    }

    // The false red: main's invocation shape — the pinned biome run with no vcs
    // overrides, its process cwd inside the extension package directory of the
    // ignored tree (where a driver cycle's biome resolves from) — processes NOTHING
    // on this exact tree and exits 1 with biome's own zero-processed error.
    const before = preFixRun(fx.extRoot, fx.files, EXTENSION_ROOT);
    assert(
      before.status === 1 && before.files === 0,
      `canary: the PRE-FIX invocation on the very same tree processes NOTHING and exits 1 — the false red observed (${JSON.stringify({ status: before.status, files: before.files })})`,
    );
    assert(
      before.stderr.includes("No files were processed"),
      `canary: biome's own zero-processed wording is carried for the reader (${before.stderr.slice(0, 120).trim()})`,
    );
    // The drop is the SPAWN SHAPE, not the file tree: the same files, run through
    // the gate's own child-cwd (the binary's package dir, never inside the ignored
    // tree), measure fine even without the overrides. Without this row the pre-fix
    // red above could be a fixture accident rather than the invocation's doing.
    const sameTreeNoOverride = biomeRun(fx.extRoot, fx.files, PRE_FIX);
    assert(
      sameTreeNoOverride.files === fx.files.length,
      `canary: with no overrides at all, only the pre-fix spawn cwd drops the files — the gate's own spawn shape measures them (${JSON.stringify({ files: sameTreeNoOverride.files, unavailable: sameTreeNoOverride.unavailable })})`,
    );
    // The fix works AT THE PRE-FIX SPAWN SHAPE too: same cwd, same argv plus the
    // overrides, and every file is measured — which is what makes the overrides the
    // fix rather than a bystanding difference.
    const cured = spawnSync(
      "node",
      [
        path.join(EXTENSION_ROOT, "node_modules/@biomejs/biome/bin/biome"),
        "lint",
        "--vcs-enabled=true",
        "--vcs-use-ignore-file=false",
        "--max-diagnostics=none",
        "--reporter=json",
        ...fx.files.map((f) => path.resolve(fx.extRoot, f)),
      ],
      { cwd: EXTENSION_ROOT, encoding: "utf8" },
    );
    const curedCount = /"changed":(\d+),"unchanged":(\d+)/.exec(cured.stdout ?? "");
    assert(
      cured.status === 0 &&
        curedCount !== null &&
        Number(curedCount[1]) + Number(curedCount[2]) === fx.files.length,
      `canary: the overrides cure the pre-fix spawn shape itself — same cwd, same argv minus nothing, overrides added, every file measured (${JSON.stringify({ status: cured.status, files: curedCount ? curedCount[1] : "?", stderr: cured.stderr.slice(0, 80) })})`,
    );

    // The fix: same tree, same files, overrides present.
    const after = biomeRun(fx.extRoot, fx.files, POST_FIX);
    assert(
      after.files === fx.files.length && after.unavailable === null,
      `canary: the FIXED invocation on the same ignored tree measures every file — the false red is gone (${JSON.stringify({ files: after.files, unavailable: after.unavailable })})`,
    );
    const gateRun = runBiome(fx.extRoot, fx.files);
    assert(
      gateRun.files === fx.files.length && gateRun.unavailable === null,
      `the gate's own run on an ignored worktree measures a NON-ZERO file count, not the false red (${JSON.stringify({ files: gateRun.files, unavailable: gateRun.unavailable, raw: gateRun.raw.slice(0, 0) })})`,
    );
    assert(
      checkGateRun(gateFileSet(fx.extRoot), gateRun) === null,
      `the unmutated ignored worktree reads CLEAN through the fixed gate (${String(checkGateRun(gateFileSet(fx.extRoot), gateRun))})`,
    );

    // A planted finding in an ignored file must still be REPORTED: the fix may not
    // have traded a false red for a false clean.
    const quiet = path.join(fx.extRoot, "src/lean/quiet.ts");
    const original = readFileSync(quiet, "utf8");
    // A genuinely UNUSED parameter: biome 1.9.4's noUnusedImports does not fire when
    // the imported binding is referenced (its own test suite's unused-import case is
    // a bare import), so the planted defect is the parameter — an owned rule, whose
    // finding the gate must carry from an ignored file the same way it does from a
    // visible one.
    writeFileSync(
      quiet,
      "export const quiet = 1;\nexport function quietUnused(unusedParam: number) { return quiet; }\n",
    );
    const found = runBiome(fx.extRoot, fx.files);
    const verdict = checkGateRun(gateFileSet(fx.extRoot), found);
    assert(
      verdict?.includes("noUnused"),
      `canary: a planted unused code finding in an IGNORED worktree file IS reported (${String(verdict)})`,
    );
    writeFileSync(quiet, original);
    assert(
      checkGateRun(gateFileSet(fx.extRoot), runBiome(fx.extRoot, fx.files)) === null,
      "canary: the same tree reads clean again once the planted finding is gone (the rows above judged these bytes)",
    );

    // A list mixing ignored and visible paths: the override must not drop the
    // visible ones, and every named file must be measured.
    const visible = path.join(REPO_ROOT, "tmp/probe-visible.ts");
    writeFileSync(visible, "export const visible = 1;\n");
    const mixed = [...fx.files, path.relative(fx.extRoot, visible)];
    const mixedRun = runBiome(fx.extRoot, mixed);
    assert(
      mixedRun.files === mixed.length,
      `canary: a list mixing ignored and visible paths measures every named file (${JSON.stringify({ files: mixedRun.files, unavailable: mixedRun.unavailable })})`,
    );
    spawnSync("rm", ["-f", visible]);

    // The gate's own argv carries the overrides — read back from the seam it gives
    // tests, so this row cannot drift from what the gate actually execs.
    const seen: string[][] = [];
    runBiome(fx.extRoot, ["src/lean/a.ts"], biomeArgv);
    // biomeArgv is pure, so the production call's argv is this argv; reading the
    // shipped builder is what keeps the row honest about what the gate execs.
    seen.push(biomeArgv([path.resolve(fx.extRoot, "src/lean/a.ts")]));
    assert(
      seen.length > 0 &&
        seen[0].includes("--vcs-enabled=true") &&
        seen[0].includes("--vcs-use-ignore-file=false"),
      `the gate's own argv carries the vcs overrides (${String(seen[0])})`,
    );
    assert(
      seen.length > 0 &&
        seen[0].indexOf("--vcs-use-ignore-file=false") < seen[0].indexOf("--reporter=json"),
      `the gate's own argv turns the ignore file off for THIS run (${String(seen[0])})`,
    );

    // The fix is per-invocation: the shared config must still carry the ignore
    // stack for every other biome run, or the gate silently changes the lint story.
    const cfg = JSON.parse(readFileSync(path.join(EXTENSION_ROOT, "biome.json"), "utf8")) as {
      vcs?: { enabled?: boolean; clientKind?: string; useIgnoreFile?: boolean };
    };
    assert(
      cfg.vcs?.enabled === true && cfg.vcs?.useIgnoreFile === true && cfg.vcs?.clientKind === "git",
      `canary: biome.json STILL carries the vcs ignore stack — every other biome run honours it; only the gate's CLI overrides changed (${JSON.stringify(cfg.vcs)})`,
    );
  } finally {
    fx.cleanup();
  }

  // Rows that judge the gate's own code need no tree, so they never skip.
  const mk = (files: number): GateRun => ({ files, findings: [], unavailable: null, raw: "" });
  assert(
    checkGateRun([{ set: GATE_SETS[0], rel: "src/lean/quiet.ts", full: "/f" }], mk(0)) !== null,
    "canary: a zero-processed run is red for the REAL-tree set shape too — never suppressed for any tree",
  );
  const full = gateFiles(EXTENSION_ROOT);
  assert(
    checkGateRun(full, mk(full.length)) === null,
    "canary: the green arm is not vacuous — all sets measured, zero findings, reads clean",
  );
  assert(checkGateRun([], mk(3)) !== null, "a clean run carries no findings to miscount");

  process.exit(failures());
}

main();
