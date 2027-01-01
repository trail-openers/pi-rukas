#!/usr/bin/env bun
/**
 * test-lean-direct-parts-judge-locate — which files the clean build compiled is cargo's own word, as
 * the Rust break judge reads it (`compiledSources`, `lean-direct-parts-cargo.ts`).
 *
 *  - (NO WORD) a cargo that does not say what it compiled, or whose build left no record the judge
 *    can read, leaves every break not judged as a fault of the judge, and no run with a break starts;
 *  - (WORKSPACE) a source a dep-info file lists relative to the workspace root, with the dep-info in
 *    cargo 1.100's `build/<package>/<hash>/out/` folder, is found;
 *  - (REAL PATH) the workspace reached through a link is the same file by its real path;
 *  - (NO GUESS) a source is read against the root cargo names and nowhere else; an absolute one
 *    stays as written;
 *  - (OLD LAYOUT) a `.d` file no artifact of cargo's messages names is not read;
 *  - (COUNTED APART) on the PR a fault of the judge is counted apart from breaks that could not be
 *    judged;
 *  - (REAL NO RECORD) on the real cargo in PATH: a build's messages read with its target gone are no
 *    record, a fault of the judge, never a build that did not compile the file; with the target there
 *    the file is found. Without cargo it says so and skips that row.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { compiledFrom, compiledSources } from "../src/lean-direct-parts-cargo.ts";
import { partsComment } from "../src/lean-direct-parts-comment.ts";
import { JUDGE_FAULT, type PartRow } from "../src/lean-direct-parts-record.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { judge, nextest, plant, show } from "./lib/lean-parts-judge-fake.ts";

const { assert, failures } = makeAssert();

// (NO WORD)
{
  const ADD = plant("add", "a + b", "a - b");
  const red = (lib: string) => ({
    failed: lib.includes("a - b") ? ["probe_add::t", "tests::adds"] : [],
  });
  const failed = await judge([ADD], red, {
    locate: { code: 101, out: "error: could not find `Cargo.toml`" },
  });
  const empty = await judge([ADD], red, { locate: { code: 0, out: "" } });
  assert(
    failed.rows[0]?.class === "not-judged" &&
      failed.rows[0]?.why === `${JUDGE_FAULT}: cargo test --no-run exit 101` &&
      nextest(failed.calls).length === 1 &&
      empty.rows[0]?.why === JUDGE_FAULT &&
      nextest(empty.calls).length === 1,
    `(NO WORD) no word from cargo, or no record: a fault of the judge, no run with the break (${show(failed.rows)} / ${show(empty.rows)})`,
  );
}

// (WORKSPACE) (REAL PATH) (PACKAGE) (OLD LAYOUT)
{
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "parts-locate-")));
  const ws = path.join(root, "ws");
  const put = (rel: string, text: string) => {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  };
  for (const f of ["ws/core/src/lib.rs", "ws/core/src/only.rs", "ws/core/src/old.rs", "abs.rs"])
    put(f, "\n");
  put("ws/core/Cargo.toml", '[package]\nname = "core"\n');
  const out = path.join(root, "target/debug/build/core/0a1b/out");
  const rlib = path.join(out, "libcore-0a1b.rlib");
  put(
    "target/debug/build/core/0a1b/out/core-0a1b.d",
    `${rlib}: core/src/lib.rs src/only.rs ${path.join(root, "abs.rs")}\n\ncore/src/lib.rs:\n# env-dep:CARGO_PKG_NAME=core\n`,
  );
  put("target/debug/deps/core-1.d", "x: core/src/old.rs\n");
  const link = path.join(root, "link");
  symlinkSync(ws, link);
  const messages = [
    "   Compiling core v0.1.0",
    JSON.stringify({
      reason: "compiler-artifact",
      manifest_path: path.join(ws, "core/Cargo.toml"),
      filenames: [rlib, path.join(out, "libcore-0a1b.rmeta")],
    }),
    JSON.stringify({ reason: "build-finished", success: true }),
  ].join("\n");
  const got = compiledSources(messages, link).files;
  const real = (rel: string) => path.join(root, rel);
  assert(
    got.has(real("ws/core/src/lib.rs")),
    `(WORKSPACE) (REAL PATH) the source relative to the workspace is found by its real path (${[...got].join(", ")})`,
  );
  assert(
    !got.has(real("ws/core/src/only.rs")) && got.has(real("abs.rs")),
    "(NO GUESS) a source is not looked for in the package's folder; an absolute one is found",
  );
  assert(
    !got.has(real("ws/core/src/old.rs")),
    "(OLD LAYOUT) a dep-info file cargo did not name is not read",
  );
}

// (COUNTED APART)
{
  const row = (c: PartRow["class"], why: string, part: string): PartRow => ({
    criterion: "AC1",
    text: "t",
    part,
    class: c,
    why,
  });
  const text = partsComment([
    row("unseen", "no test went red", "the order"),
    row("not-judged", JUDGE_FAULT, "the sum"),
  ]);
  assert(
    text.includes("0 planted breaks could not be judged") &&
      text.includes("1 break was not judged for a fault of the judge"),
    `(COUNTED APART) a fault of the judge is counted apart on the PR (${text})`,
  );
}

// (REAL NO RECORD)
if (spawnSync("cargo", ["--version"], { stdio: "ignore" }).status !== 0)
  console.log(
    "SKIP (REAL NO RECORD): no cargo in PATH; the no-record row on a real cargo was NOT checked",
  );
else {
  const root = mkdtempSync(path.join(tmpdir(), "parts-locate-real-"));
  const ws = path.join(root, "ws");
  mkdirSync(path.join(ws, "core", "src"), { recursive: true });
  writeFileSync(path.join(ws, "Cargo.toml"), '[workspace]\nmembers = ["core"]\nresolver = "2"\n');
  writeFileSync(
    path.join(ws, "core", "Cargo.toml"),
    '[package]\nname = "tiny-core"\nversion = "0.1.0"\nedition = "2021"\n',
  );
  writeFileSync(path.join(ws, "core", "src", "lib.rs"), "pub fn one() -> u32 { 1 }\n");
  const target = path.join(root, "target");
  const cargo = (argv: string[]) => {
    const r = spawnSync("cargo", argv, {
      cwd: ws,
      env: { ...process.env, CARGO_TARGET_DIR: target },
      encoding: "utf8",
    });
    return { code: r.status, timedOut: false, out: `${r.stdout}\n${r.stderr}` };
  };
  const rootSaid = cargo(["locate-project", "--workspace", "--message-format", "plain"]);
  const said = cargo(["test", "--no-run", "--workspace", "--message-format=json"]);
  const lib = realpathSync(path.join(ws, "core", "src", "lib.rs"));
  const found = compiledFrom(rootSaid, said);
  rmSync(target, { recursive: true, force: true });
  const gone = compiledFrom(rootSaid, said);
  rmSync(root, { recursive: true, force: true });
  assert(
    typeof found !== "string" && found.has(lib),
    `(REAL NO RECORD) with the target there the file is found (${typeof found === "string" ? found : [...found].join(", ")})`,
  );
  assert(
    gone === JUDGE_FAULT,
    `(REAL NO RECORD) the target gone, the messages are no record: a fault of the judge (${String(gone)})`,
  );
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-parts-judge-locate");
