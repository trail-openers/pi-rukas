#!/usr/bin/env bun
/**
 * test-lean-direct-fold-testglob — `verify.testGlob` scopes to the configured test directories.
 *
 * The defect: with `testGlob: "*.rs"` configured beside `testDirs`, the direct fold matched the
 * pattern against the file's BASENAME wherever it sat, so every Rust source file read as a test and
 * the fold reverted the sources the change depended on. The pattern NAMES the test files INSIDE the
 * configured directories — the reading specify's submit check already gives it — and condemns
 * nothing outside them. The name rules below still judge every path.
 */
import { directTestFileProblem } from "../src/lean-direct-fold.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const SWITCH = "PI_ENSEMBLE_LEAN_DIRECT_COMPLETE_FIX";

/** A Rust repository: tests under `tests/`, named whatever the developer liked — extension alone. */
const RUST = { testDirs: ["tests"], testGlob: "*.rs" };
/** Several roots, one `testGlob` naming the files in every one of them. */
const RUST_MULTI = { testDirs: ["tests", "crates/tehas-tests"], testGlob: "*.rs" };

for (const arm of [undefined, "0"])
  await withEnv({ [SWITCH]: arm }, async () => {
    const at = `switch ${String(arm)}`;
    // Inside the configured directories the file is a test, whatever the precedence answers first.
    for (const [rel, loc] of [
      ["tests/unit.rs", RUST],
      ["tests/util/golden.rs", RUST],
      ["crates/tehas-tests/acceptance.rs", RUST_MULTI],
    ] as const)
      assert(
        directTestFileProblem(rel, loc) === "inside the project's test directory",
        `(1) ${JSON.stringify(loc)}: ${rel} is a test (${at})`,
      );
    // Outside them the pattern condemns nothing: these are the sources the fold must keep.
    for (const [rel, loc] of [
      ["src/main.rs", RUST],
      ["crates/cli/src/lib.rs", RUST],
      ["crates/cli.rs", RUST_MULTI],
      ["build.rs", RUST],
    ] as const)
      assert(
        directTestFileProblem(rel, loc) === undefined,
        `(1) ${JSON.stringify(loc)}: ${rel} is source, not a test the fold reverts (${at})`,
      );
    // The name rules judge paths the pattern no longer reaches: a test-named source file outside
    // the directories is still reverted.
    assert(
      directTestFileProblem("src/main_test.rs", RUST) === "its name reads as a test file",
      `(1) a .rs outside the test dirs whose NAME reads as a test is still reverted (${at})`,
    );
    // A single `testDir` scopes the pattern just as `testDirs` does.
    assert(
      directTestFileProblem("src/main.rs", { testDir: "tests", testGlob: "*.rs" }) === undefined,
      `(1) testDir scopes the pattern too (${at})`,
    );
    // A test directory that is a source package root skips the directory answer, never the pattern:
    // its tests sit beside the source and the pattern still finds them inside it.
    assert(
      directTestFileProblem("src/acceptance.rs", { testDirs: ["src"], testGlob: "*.rs" }, [
        "src",
      ]) === "matches the project's test name pattern",
      `(1) inside a package-root testDir the pattern still judges (${at})`,
    );
    assert(
      directTestFileProblem("vendor/dep.rs", { testDirs: ["src"], testGlob: "*.rs" }, ["src"]) ===
        undefined,
      `(1) a .rs outside even a package-root testDir is source (${at})`,
    );
  });

console.log(failures() === 0 ? "✓ test-lean-direct-fold-testglob" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);
