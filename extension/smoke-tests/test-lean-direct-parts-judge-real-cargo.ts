#!/usr/bin/env bun
/**
 * test-lean-direct-parts-judge-real-cargo — the Rust break judge on the REAL cargo in PATH, not the
 * fake: a one crate workspace (one function, one test) in a temp dir, in two layouts, built into a target outside the
 * workspace, as the plant tree is.
 *
 *  - (REAL) in a member below the workspace root and in a package at the root: a break of the
 *    function that its one test catches is held by that test: the judge finds
 *    the file of the break among the files cargo's build compiled, wherever that cargo puts its
 *    dep-info (cargo 1.100 writes no `debug/deps` folder), so the row is never "the build did not
 *    compile the file of the break".
 *
 * It takes seconds. With no cargo or no cargo-nextest in PATH it says so and skips; it never passes
 * silently.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import {
  type JudgeAt,
  type JudgeIo,
  judgeRustParts,
  rustJudgeIo,
} from "../src/lean-direct-parts-judge.ts";
import type { PartPlant } from "../src/lean-direct-parts.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

const has = (argv: string[]): boolean => spawnSync("cargo", argv, { stdio: "ignore" }).status === 0;
if (!has(["--version"]) || !has(["nextest", "--version"])) {
  console.log(
    "SKIP test-lean-direct-parts-judge-real-cargo: no cargo or no cargo-nextest in PATH; the judge on a real cargo was NOT checked",
  );
  process.exit(0);
}

const LIB = [
  "pub fn add(a: u32, b: u32) -> u32 {",
  "    a + b",
  "}",
  "",
  "#[cfg(test)]",
  "mod tests {",
  "    #[test]",
  "    fn adds() { assert_eq!(super::add(2, 3), 5); }",
  "}",
  "",
].join("\n");
const PKG = '[package]\nname = "tiny-core"\nversion = "0.1.0"\nedition = "2021"\n';
/** A member below the workspace root, and a package that is the workspace root itself. */
const LAYOUTS: { name: string; lib: string; files: Record<string, string> }[] = [
  {
    name: "a member below the workspace root",
    lib: "ws/core/src/lib.rs",
    files: {
      "ws/Cargo.toml": '[workspace]\nmembers = ["core"]\nresolver = "2"\n',
      "ws/core/Cargo.toml": PKG,
      "ws/core/src/lib.rs": LIB,
    },
  },
  {
    name: "a package at the workspace root",
    lib: "ws/src/lib.rs",
    files: { "ws/Cargo.toml": `${PKG}\n[workspace]\n`, "ws/src/lib.rs": LIB },
  },
];

const root = mkdtempSync(path.join(tmpdir(), "parts-judge-real-"));
const real = rustJudgeIo(execp as never);
const at: JudgeAt = {
  repoRoot: root,
  head: "h".repeat(40),
  issue: 7,
  stop: () => undefined,
  left: () => 10 * 60_000,
};
try {
  for (const layout of LAYOUTS) {
    const io: JudgeIo = {
      ...real,
      open: async (_root, tree) => {
        for (const [rel, text] of Object.entries(layout.files)) {
          mkdirSync(path.dirname(path.join(tree, rel)), { recursive: true });
          writeFileSync(path.join(tree, rel), text);
        }
        const ws = path.join(tree, "ws");
        return spawnSync("cargo", ["generate-lockfile", "--offline"], { cwd: ws }).status === 0;
      },
      close: (tree) => rmSync(tree, { recursive: true, force: true }),
      env: () => {
        const env = { ...process.env };
        Reflect.deleteProperty(env, "CARGO_TARGET_DIR");
        return { env, dispose: () => {} };
      },
    };
    const plant: PartPlant = {
      row: { criterion: "AC1", text: "adds", part: "the sum", class: "not-judged", why: "" },
      file: layout.lib,
      old: "a + b",
      new: "a * b",
      probeFile: layout.lib,
      probe:
        "#[cfg(test)]\nmod probe_sum {\n    #[test]\n    fn t() { assert_eq!(super::add(2, 3), 5); }\n}\n",
    };
    const t0 = Date.now();
    const row = (await judgeRustParts([plant], at, io))[0];
    assert(
      row?.class === "held" && row.why === "held by tiny-core::tests::adds",
      `(REAL) ${layout.name}: on a real cargo the break is judged and held by its test (${row?.class}: ${row?.why}; ${String(Date.now() - t0)} ms)`,
    );
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-parts-judge-real-cargo");
