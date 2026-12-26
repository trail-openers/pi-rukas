#!/usr/bin/env bun
/** Filesystem regressions for independent-attempt capture, laying and commit comparison. */
import {
  chmodSync,
  existsSync,
  linkSync,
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
  type AttemptSnapshot,
  differingPaths,
  lay,
  layCell,
  readSnapshot,
} from "../src/lean-direct-attempts-tree.ts";
import { CaptureBudget } from "../src/lean/specify-capture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const entry = (text: string, exec = false) => ({ bytes: Buffer.from(text), exec });

const sandbox = mkdtempSync(path.join(tmpdir(), "lean-attempts-tree-"));
try {
  const tree = path.join(sandbox, "tree");
  const outside = path.join(sandbox, "outside");
  mkdirSync(path.join(tree, "tests"), { recursive: true });
  mkdirSync(outside, { recursive: true });
  const good = path.join(tree, "tests/good.test.sh");
  writeFileSync(good, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  chmodSync(good, 0o755);
  {
    const from = path.join(sandbox, "from");
    const to = path.join(sandbox, "to");
    mkdirSync(path.join(from, "conf"), { recursive: true });
    mkdirSync(to);
    writeFileSync(path.join(from, "conf/a.txt"), "a\n");
    writeFileSync(path.join(from, "__init__.py"), "");
    writeFileSync(path.join(to, "conf"), "was a file\n");
    const paths = ["__init__.py", "conf/a.txt"];
    const read = readSnapshot(from, paths, new CaptureBudget());
    assert(read.problem === undefined, "an empty file is captured, not a refusal");
    lay(new Map([...(read.snapshot ?? []), ["conf", null]]), to, [...paths, "conf"]);
    assert(
      readFileSync(path.join(to, "conf/a.txt"), "utf8") === "a\n" &&
        readFileSync(path.join(to, "__init__.py")).length === 0,
      "a file that became a directory is laid, and so is an empty file",
    );
  }
  const captured = readSnapshot(
    tree,
    ["tests/good.test.sh", "tests/gone.test.sh"],
    new CaptureBudget(),
  );
  assert(
    captured.problem === undefined &&
      captured.snapshot?.get("tests/good.test.sh")?.exec === true &&
      captured.snapshot.get("tests/gone.test.sh") === null,
    "capture keeps bytes, the executable bit and deletions",
  );

  const external = path.join(outside, "external.txt");
  writeFileSync(external, "outside\n");
  linkSync(external, path.join(tree, "tests/hard.test.sh"));
  const hard = readSnapshot(tree, ["tests/hard.test.sh"], new CaptureBudget());
  assert(
    hard.snapshot === undefined && hard.problem?.includes("hard links") === true,
    "a hard link to a file outside the tree refuses the attempt capture",
  );

  const linkedDst = path.join(sandbox, "linked-dst");
  mkdirSync(linkedDst, { recursive: true });
  symlinkSync(outside, path.join(linkedDst, "tests"), "dir");
  const linkedSnapshot: AttemptSnapshot = new Map([
    ["tests/new/deep.txt", entry("must not escape\n")],
  ]);
  let refused = false;
  try {
    lay(linkedSnapshot, linkedDst, ["tests/new/deep.txt"]);
  } catch {
    refused = true;
  }
  assert(
    refused && !existsSync(path.join(outside, "new/deep.txt")),
    "lay checks linked ancestors before creating any directory",
  );

  const cellDst = path.join(sandbox, "cell");
  mkdirSync(path.join(cellDst, "src"), { recursive: true });
  mkdirSync(path.join(cellDst, "tests"), { recursive: true });
  const changeSnapshot: AttemptSnapshot = new Map([
    ["src/b.txt", entry("b source\n")],
    ["tests/shared.txt", entry("b shared\n")],
    ["tests/b-only.test.sh", entry("b only\n")],
  ]);
  const testsSnapshot: AttemptSnapshot = new Map([
    ["tests/shared.txt", entry("a shared\n")],
    ["tests/a.test.sh", entry("a only\n")],
  ]);
  layCell(
    cellDst,
    { snapshot: testsSnapshot, tests: ["tests/shared.txt", "tests/a.test.sh"] },
    {
      snapshot: changeSnapshot,
      other: ["src/b.txt"],
      tests: ["tests/shared.txt", "tests/b-only.test.sh"],
    },
  );
  assert(
    readFileSync(path.join(cellDst, "src/b.txt"), "utf8") === "b source\n" &&
      readFileSync(path.join(cellDst, "tests/shared.txt"), "utf8") === "a shared\n" &&
      existsSync(path.join(cellDst, "tests/b-only.test.sh")) &&
      existsSync(path.join(cellDst, "tests/a.test.sh")),
    "a cell lays the other attempt's whole change before overlaying its own tests",
  );

  const compareSnapshot: AttemptSnapshot = new Map([
    ["src/b.txt", entry("b source\n")],
    ["tests/shared.txt", entry("a shared\n")],
  ]);
  const wanted = ["src/b.txt", "tests/shared.txt"];
  assert(
    differingPaths(cellDst, wanted, wanted, compareSnapshot).length === 0,
    "the commit comparison accepts the exact captured bytes and executable bits",
  );
  chmodSync(path.join(cellDst, "tests/shared.txt"), 0o755);
  assert(
    differingPaths(cellDst, wanted, wanted, compareSnapshot).join() === "tests/shared.txt",
    "the commit comparison notices an executable-bit change",
  );
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}

if (failures() !== 0) process.exit(1);
console.log("\nAll lean-direct-attempts tree checks passed.");
