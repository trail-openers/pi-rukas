#!/usr/bin/env bun
/** The issue's lean-directory line total may not grow from main. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const leanRoot = path.join(root, "extension/src/lean");
const lines = (text: string): number => text.split("\n").length - 1;
const currentFiles = readdirSync(leanRoot, {
  recursive: true,
  encoding: "utf8",
})
  .filter((file) => file.endsWith(".ts"))
  .map((file) => file.split(path.sep).join("/"));
const current = currentFiles.reduce(
  (total, file) => total + lines(readFileSync(path.join(leanRoot, file), "utf8")),
  0,
);
const baseRef = ["origin/main", "main"].find((ref) => {
  try {
    execFileSync("git", ["rev-parse", "--verify", ref], { cwd: root, stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
});
if (baseRef === undefined) throw new Error("no main ref is available for the lean size comparison");
const mainFiles = execFileSync(
  "git",
  ["ls-tree", "-r", "--name-only", baseRef, "--", "extension/src/lean"],
  { cwd: root, encoding: "utf8" },
)
  .split("\n")
  .filter((file) => file.endsWith(".ts"));
const main = mainFiles.reduce((total, file) => {
  const text = execFileSync("git", ["show", `${baseRef}:${file}`], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return total + lines(text);
}, 0);
console.log(`lean lines: main ${main}, change ${current}`);
assert.ok(current <= main, `lean directory grew from ${main} to ${current} lines`);
console.log("✓ test-lean-verify-deadline-size");
