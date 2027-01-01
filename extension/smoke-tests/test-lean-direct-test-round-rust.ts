#!/usr/bin/env bun
/**
 * test-lean-direct-test-round-rust — a test round in a Rust project, where the tests that hold parts
 * are mostly inline `#[cfg(test)]` items of the `src` files:
 *
 *  - (INLINE) a round that adds a test inside an existing `#[cfg(test)] mod tests` is kept;
 *  - (NEW MOD) a round that adds a new `#[cfg(test)]` module at the end of a source file is kept;
 *  - (TEST MODULE) a round that changes a file loaded only by a `#[cfg(test)] mod x;` is kept;
 *  - (OUTSIDE) a round that adds the same test and also touches a function outside the test module is
 *    dropped, and says which file;
 *  - (HUNKS) the hunk reader and the line check, row by row.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { linesInTests, zeroContextHunks } from "../src/lean-direct-test-round-rust.ts";
import { roundSourceChange } from "../src/lean-direct-test-round.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { git } from "./lib/lean-review-fixtures.ts";

const LIB = [
  "#[cfg(test)]",
  "mod helpers;",
  "",
  "pub fn double(v: u32) -> u32 {",
  "    v * 2",
  "}",
  "",
  "#[cfg(test)]",
  "mod tests {",
  "    use super::*;",
  "",
  "    #[test]",
  "    fn doubles_two() {",
  "        assert_eq!(double(2), 4);",
  "    }",
  "}",
  "",
].join("\n");
const HELPERS = "pub fn two() -> u32 {\n    2\n}\n";
const ADDED = [
  "",
  "    #[test]",
  "    fn doubles_zero() {",
  "        assert_eq!(double(0), 0);",
  "    }",
].join("\n");
const inline = (lib: string) =>
  lib.replace("        assert_eq!(double(2), 4);\n    }\n", (m) => `${m}${ADDED}\n`);

const roots: string[] = [];
function repo(): { dir: string; base: string } {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "round-rust-"));
  roots.push(dir);
  git(dir, "init", "-q", "-b", "main");
  put(dir, "Cargo.toml", '[package]\nname = "d"\nversion = "0.1.0"\n');
  put(dir, "src/lib.rs", LIB);
  put(dir, "src/helpers.rs", HELPERS);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "feat: double");
  return { dir, base: git(dir, "rev-parse", "HEAD") };
}

async function round(files: Record<string, string>): Promise<string | undefined> {
  const { dir, base } = repo();
  for (const [f, text] of Object.entries(files)) put(dir, f, text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "test: more");
  const head = git(dir, "rev-parse", "HEAD");
  return roundSourceChange(execp, dir, base, head, {});
}

try {
  // (INLINE)
  assert.equal(await round({ "src/lib.rs": inline(LIB) }), undefined);
  console.log("✓ (INLINE) a test added inside an existing #[cfg(test)] mod tests is kept");

  // (NEW MOD)
  const more =
    "\n#[cfg(test)]\nmod more {\n    #[test]\n    fn t() {\n        assert_eq!(super::double(1), 2);\n    }\n}\n";
  assert.equal(await round({ "src/lib.rs": `${LIB}${more}` }), undefined);
  console.log("✓ (NEW MOD) a new #[cfg(test)] module at the end of a source file is kept");

  // (TEST MODULE)
  assert.equal(
    await round({ "src/helpers.rs": `${HELPERS}\npub fn three() -> u32 {\n    3\n}\n` }),
    undefined,
  );
  console.log("✓ (TEST MODULE) a file loaded only by a #[cfg(test)] mod x; is kept");

  // (OUTSIDE)
  const touched = inline(LIB).replace("    v * 2\n", "    v + v\n");
  assert.equal(
    await round({ "src/lib.rs": touched }),
    "the test round changed src/lib.rs, which is not a test",
  );
  console.log("✓ (OUTSIDE) the same test plus a touch of a function outside it drops the round");

  // (HUNKS)
  assert.deepEqual(zeroContextHunks("@@ -5 +5,2 @@\n-a\n+b\n+c\n@@ -9,0 +11 @@\n+d\n"), [
    { oldStart: 5, oldCount: 1, newStart: 5, newCount: 2 },
    { oldStart: 9, oldCount: 0, newStart: 11, newCount: 1 },
  ]);
  assert.equal(linesInTests(LIB, 14, 2), true, "lines of the test module are inside");
  assert.equal(linesInTests(LIB, 5, 1), false, "the function body is outside");
  assert.equal(linesInTests(LIB, 7, 1), true, "a blank line changes no token");
  assert.equal(linesInTests(LIB, 4, 0), true, "no lines is inside");
  console.log("✓ (HUNKS) the hunk reader and the line check");
} finally {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
}
console.log("✓ test-lean-direct-test-round-rust");
