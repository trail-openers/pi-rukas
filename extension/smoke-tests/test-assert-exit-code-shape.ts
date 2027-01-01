#!/usr/bin/env bun
/**
 * #2223 — a suite that reports its own verdict through a shared assertion helper
 * must EXIT on the failure COUNT, not on the function object.
 *
 * `makeAssert()` returns `{ assert, failures }` where `failures` is a
 * zero-argument accessor, so an exit expression that reads `.length` off it reads
 * the function's ARITY — always 0 — and a suite whose assertions all failed still
 * exits 0 (or, read the other way, exits 1 while green). Either direction the gate
 * reports a confident wrong answer about its own runs, which is the class of
 * defect AGENTS.md §7 ("silence is never a pass") exists to close, and the
 * verify-loop runs each file under `set -e` where the wrong direction aborts a
 * green gate. The same rule covers the sibling counter accessors and a suite that
 * never exits on its count at all.
 *
 * The rule is a source-text rule over the top-level suite directory, so it catches
 * the mistake in any suite that adds one, not only in the file that had it.
 *
 * The canary is the point: a gate nobody has seen red proves nothing, so the
 * same file feeds itself the broken form and asserts the rule rejects it.
 */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import type { makeAssert } from "./lib/lean-engine-fixtures.ts";

type FailureAccessor = ReturnType<typeof makeAssert>["failures"];
const failureAccessorIsCallable: FailureAccessor extends () => number ? true : false = true;
const failureAccessorLengthIsString: FailureAccessor["length"] extends string ? true : false = true;

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

/** A count read as function arity or compared without calling its accessor. */
const BROKEN =
  /\b(?:failures|failed|status|state|exitCode)\s*(?:\.\s*length\b|(?:>|<|===|!==|==|!=)\s*\d)|\b(?:failures|failed|status|state|exitCode)(?:\.exit)?\s*\.\s*length\b/;
const ACCESSOR_NAMES = ["failures", "failed", "status", "state", "exitCode"] as const;
const DESTRUCTURE =
  /\bconst\s*\{([^}]*)\}\s*=\s*(?:makeAssert|createAssert|mkAssert|counter|makeCheck)\(\)/g;
const DIRECT_ACCESSOR =
  /\bimport\s*\{([^}]*)\}\s*from\s*["'][^"']*(lean-size-cap-fixtures|toolchain-canary-assert)(?:\.ts)?["']/g;

const dir = import.meta.dirname;
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".ts"))
  .sort();

const offenders: string[] = [];
const missingExit: string[] = [];
let inspected = 0;
let directInspected = 0;
for (const f of files) {
  const src = readFileSync(path.join(dir, f), "utf8");
  // Only names actually taken from a helper are in scope; an ordinary array
  // with another counter's name still has a meaningful `.length`.
  const accessors = new Set<string>();
  for (const match of src.matchAll(DESTRUCTURE)) {
    const body = match[1] ?? "";
    for (const name of ACCESSOR_NAMES) {
      const accessor = new RegExp(`\\b${name}\\b(?:\\s*:\\s*([A-Za-z_$][\\w$]*))?`).exec(body);
      if (accessor) accessors.add(accessor[1] ?? name);
    }
  }
  for (const match of src.matchAll(DIRECT_ACCESSOR)) {
    const body = match[1] ?? "";
    const name = match[2] === "lean-size-cap-fixtures" ? "failures" : "exitCode";
    const accessor = new RegExp(`\\b${name}\\b(?:\\s*:\\s*([A-Za-z_$][\\w$]*))?`).exec(body);
    if (accessor) {
      accessors.add(accessor[1] ?? name);
      directInspected += 1;
    }
  }
  if (accessors.size === 0) continue;
  inspected += 1;
  if (!/process\s*\.\s*exit(?:Code)?\s*(?:\(|=)/.test(src)) missingExit.push(f);
  const broken = [
    ...src.matchAll(/\b([A-Za-z_$][\w$]*)(?:\.exit)?\s*\.\s*length\b/g),
    ...src.matchAll(/\b([A-Za-z_$][\w$]*)\s*(?:>|<|===|!==|==|!=)\s*\d/g),
  ].some((match) => accessors.has(match[1] ?? ""));
  if (broken) offenders.push(f);
}

assert(
  inspected > 50,
  `the scan reaches the helper suites rather than matching nothing (${String(inspected)} files inspected)`,
);
assert(
  directInspected > 0,
  `the scan reaches direct accessor imports (${String(directInspected)} imports inspected)`,
);
assert(
  failureAccessorIsCallable && failureAccessorLengthIsString,
  "the failure count stays callable and its length is not numeric function arity",
);
assert(
  offenders.length === 0,
  `no helper suite reads or compares an accessor without calling it (${offenders.join(", ") || "none"})`,
);
assert(
  missingExit.length === 0,
  `no helper suite reports rows without an exit (${missingExit.join(", ") || "none"})`,
);

// ── canary: the rule rejects the shape it exists to catch ───────────────────
// Without this arm the regex above is just a string that happens to match
// nothing, and a future edit could delete the check while this file stays green.
// The literal exit canary is concatenated so this file's own source does not
// match the rule it asserts and report itself as an offender.
assert(
  BROKEN.test("process.exit(failures" + ".length > 0 ? 1 : 0);"),
  "canary: the broken exit form is matched",
);
for (const name of ["failures", "failed", "status", "state", "exitCode"]) {
  assert(
    BROKEN.test(`if (${name}.length > 0) process.exit(1);`),
    `canary: the condition form is matched for ${name}`,
  );
  assert(
    BROKEN.test(`if (${name} > 0) process.exit(1);`),
    `canary: the uncalled comparison is matched for ${name}`,
  );
}
assert(
  !BROKEN.test("process.exit(failures());") &&
    !BROKEN.test("process.exit(failed() ? 1 : 0);") &&
    !BROKEN.test("process.exit(state.exit);") &&
    !BROKEN.test("if (state.exit > 0) process.exit(1);"),
  "canary: the correct forms are not matched",
);

console.log(`\nexit ${String(exit)}`);
process.exit(exit);
