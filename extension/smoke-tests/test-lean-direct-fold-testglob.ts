#!/usr/bin/env bun
/**
 * test-lean-direct-fold-testglob — `verify.testGlob` scopes test-side classification to the
 * configured test directories. The attempts mode and the protected-path reference scan use the
 * same helper; the direct fold itself no longer reverts test files.
 */
import { directSourceRoots, directTestFileProblem } from "../src/lean-direct-fold.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

/** A Rust repository: tests under `tests/`, named whatever the developer liked — extension alone. */
const RUST = { testDirs: ["tests"], testGlob: "*.rs" };
/** Several roots, one `testGlob` naming the files in every one of them. */
const RUST_MULTI = { testDirs: ["tests", "crates/tehas-tests"], testGlob: "*.rs" };

{
  // Inside the configured directories the file is test-side, whatever the precedence answers first.
  for (const [rel, loc] of [
    ["tests/unit.rs", RUST],
    ["tests/util/golden.rs", RUST],
    ["crates/tehas-tests/acceptance.rs", RUST_MULTI],
  ] as const)
    assert(
      directTestFileProblem(rel, loc) === "inside the project's test directory",
      `(1) ${JSON.stringify(loc)}: ${rel} is test-side`,
    );
  // Outside them the pattern condemns nothing: these are source paths.
  for (const [rel, loc] of [
    ["src/main.rs", RUST],
    ["crates/cli/src/lib.rs", RUST],
    ["crates/cli.rs", RUST_MULTI],
    ["build.rs", RUST],
  ] as const)
    assert(
      directTestFileProblem(rel, loc) === undefined,
      `(1) ${JSON.stringify(loc)}: ${rel} is source`,
    );
  // The name rules judge paths the pattern no longer reaches.
  assert(
    directTestFileProblem("src/main_test.rs", RUST) === "its name reads as a test file",
    `(1) a .rs outside the test dirs whose NAME reads as a test is test-side`,
  );
  // A single `testDir` scopes the pattern just as `testDirs` does.
  assert(
    directTestFileProblem("src/main.rs", { testDir: "tests", testGlob: "*.rs" }) === undefined,
    `(1) testDir scopes the pattern too`,
  );
  // A test directory that is also a source package root skips the directory answer, never the pattern:
  // its tests sit beside the source and the pattern still finds them inside it.
  assert(
    directTestFileProblem("src/acceptance.rs", { testDirs: ["src"], testGlob: "*.rs" }, ["src"]) ===
      "matches the project's test name pattern",
    `(1) inside a package-root testDir the pattern still judges`,
  );
  assert(
    directTestFileProblem("vendor/dep.rs", { testDirs: ["src"], testGlob: "*.rs" }, ["src"]) ===
      undefined,
    `(1) a .rs outside even a package-root testDir is source`,
  );
}

// A probe that cannot answer is not an absent source-package marker.
{
  let refused = false;
  try {
    await directSourceRoots(
      (async () => {
        throw new Error("probe unavailable");
      }) as never,
      "/wt",
      "a".repeat(40),
      { testDir: "tests", testGlob: "*.test.sh" },
    );
  } catch {
    refused = true;
  }
  assert(refused, "(AC2) a failed source-root probe is an error, never an absent marker");
  const roots = await directSourceRoots(
    (async (_cmd: string, o?: { argv?: string[] }) => {
      if (o?.argv?.includes("cat-file")) throw new Error("marker absent");
      return { stdout: "" };
    }) as never,
    "/wt",
    "a".repeat(40),
    { testDir: "tests", testGlob: "*.test.sh" },
  );
  assert(roots.length === 0, "(AC2) an absent marker still means no source-package root");
}

// A source package root named `tests` holds source; a test directory inside it still holds tests.
{
  const verify = { testDir: "tests" };
  const side = (rel: string) => directTestFileProblem(rel, verify, ["tests"]) !== undefined;
  assert(!side("tests/helper.py"), "source in a package root named tests is not test-side");
  assert(side("tests/unit/tests/helper.py"), "a test directory inside that root is test-side");
  assert(side("tests/test_helper.py"), "a file named as a test in that root is test-side");
}

console.log(failures() === 0 ? "✓ test-lean-direct-fold-testglob" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);
