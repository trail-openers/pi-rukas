#!/usr/bin/env bun
/** #2348 AC1 — the ops rules must reach the built prompt, not just the source. */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { assert, exit } from "./merge-guard-helpers.ts";

const root = path.resolve(import.meta.dirname, "..", "..");
execFileSync("bash", [path.join(root, "build.sh")], {
  cwd: root,
  env: { ...process.env, PI_ENSEMBLE_BASE: root, PROMPTS_DIR: path.join(root, "dist", "prompts") },
  stdio: "ignore",
});
const prompt = readFileSync(path.join(root, "dist", "prompts", "standard", "ops.md"), "utf8");

assert(
  /when a briefed step cannot be done with the tools available, stop and report/i.test(prompt),
  "ops built prompt says to stop and report an impossible briefed step",
);
assert(
  /never write to a live forge object[\s\S]*to probe or test a capability/i.test(prompt),
  "ops built prompt forbids live-forge probe writes",
);
assert(
  /every "verified" claim names what was compared with what/i.test(prompt),
  "ops built prompt requires verification comparisons",
);
assert(
  prompt.includes("read-back body == staged file, N bytes"),
  "ops built prompt includes a concrete comparison example",
);

process.exit(exit);
