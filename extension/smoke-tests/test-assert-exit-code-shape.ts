#!/usr/bin/env bun
/**
 * #2223 — a suite that reports its own verdict through `makeAssert` must EXIT on
 * the failure COUNT, not on the function object.
 *
 * `makeAssert()` returns `{ assert, failures }` where `failures` is a
 * zero-argument accessor, so an exit expression that reads `.length` off it reads
 * the function's ARITY — always 0 — and a suite whose assertions all failed still
 * exits 0 (or, read the other way, exits 1 while green). Either direction the gate
 * reports a confident wrong answer about its own runs, which is the class of
 * defect AGENTS.md §7 ("silence is never a pass") exists to close, and the
 * verify-loop runs each file under `set -e` where the wrong direction aborts a
 * green gate.
 *
 * The rule is a source-text rule over the whole suite directory, so it catches
 * the mistake in any file that adds one, not only in the file that had it.
 *
 * The canary is the point: a gate nobody has seen red proves nothing, so the
 * same file feeds itself the broken form and asserts the rule rejects it.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { makeAssert } from "./lib/lean-engine-fixtures.ts";

// Keep the type-level misuse beside the runtime gate: before the accessor's
// length is overridden, this expected error is unused and the smoke typecheck fails.
function checkFailureAccessorType(failures: ReturnType<typeof makeAssert>["failures"]): void {
  const count: number = failures();
  // @ts-expect-error -- Function.length is arity, not a failure count; call the accessor.
  const length: number = failures.length;
  // @ts-expect-error -- comparing the accessor itself to a number is not a count check.
  const compared: boolean = failures > 0;
  console.log(count, length, compared);
}

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const COUNT_PROPERTIES = new Set([
  "failures",
  "failed",
  "status",
  "state",
  "exitCode",
  "failedCount",
  "failureCount",
  "specExit",
  "testLocationExit",
  "finish",
]);
const DESTRUCTURE =
  /^[ \t]*const[ \t]*\{([^}]*)\}\s*=\s*(?:makeAssert|createAssert|counter|makeCheck|mkAssert|createCanary)\(\)/gm;
const NAMED_IMPORT =
  /^[ \t]*import[ \t]*\{([^}]*)\}\s*from\s*["'][^"']*(?:lean-size-cap-fixtures|lean-test-location-fixture|plan-pi-spec-fixture|plan-dropped-harness|review-bar-helpers|toolchain-canary-assert)(?:\.ts)?["']/gm;

/** Local names bound to a helper's count-like property, including aliases. */
function countBindings(src: string): string[] {
  const names = new Set<string>();
  for (const pattern of [DESTRUCTURE, NAMED_IMPORT]) {
    for (const match of src.matchAll(pattern)) {
      for (const binding of (match[1] ?? "").split(",")) {
        const parsed = /^\s*(\w+)(?:\s*:\s*(\w+))?\s*$/.exec(binding);
        const property = parsed?.[1];
        if (property && COUNT_PROPERTIES.has(property)) names.add(parsed?.[2] ?? property);
      }
    }
  }
  return [...names];
}

/** True for an arity read or a comparison of the accessor itself, not its call. */
function hasDeadForm(src: string, names: string[]): boolean {
  return names.some((name) => {
    const length = new RegExp(`(?<![\\w$.])${name}\\.length\\b`);
    const compared = new RegExp(`(?<![\\w$.])${name}\\s*(?:===|!==|==|!=|>|>=|<|<=)`);
    return length.test(src) || compared.test(src);
  });
}

const dir = import.meta.dirname;
const files = readdirSync(dir)
  .filter((f) => f.endsWith(".ts"))
  .sort();

const offenders: string[] = [];
let inspected = 0;
for (const f of files) {
  const src = readFileSync(path.join(dir, f), "utf8");
  const names = countBindings(src);
  // A suite may keep its own ARRAY with one of these names. Only bindings
  // destructured from a count-returning helper are in scope.
  if (names.length === 0) continue;
  inspected += 1;
  if (hasDeadForm(src, names)) offenders.push(f);
}

assert(
  inspected > 100,
  `the scan reaches the helper suites rather than matching nothing (${String(inspected)} files inspected)`,
);
assert(
  offenders.length === 0,
  `no helper suite reads an accessor's ARITY or compares the accessor itself (${offenders.join(", ") || "none"})`,
);

// ── canary: the rule rejects the shapes it exists to catch ─────────────────
// Built by concatenation so this file's own examples do not match the scan.
const failures = countBindings("const { assert, failures } = makeAssert();");
const siblings = countBindings(
  "const { assert, failed, status, state, exitCode } = makeAssert();",
);
assert(failures.length === 1 && siblings.length === 4, "canary: count bindings are recognised");
const named = countBindings(
  'import { specExit } from "./lib/plan-pi-spec-fixture.ts";\n' +
    'import { testLocationExit } from "./lib/lean-test-location-fixture.ts";\n' +
    'import { failureCount } from "./lib/review-bar-helpers.ts";\n' +
    'import { finish } from "./plan-dropped-harness.ts";\n' +
    'import { exitCode } from "./lib/toolchain-canary-assert.ts";',
);
assert(named.length === 5, "canary: named-import bindings are recognised");
assert(
  hasDeadForm("process.exit(failures" + ".length > 0 ? 1 : 0);", failures),
  "canary: the broken exit form is matched",
);
assert(
  hasDeadForm("if (failures" + " > 0) process.exit(1);", failures),
  "canary: the broken condition form is matched",
);
assert(
  hasDeadForm("if (failed" + ".length > 0) process.exit(1);", siblings) &&
    hasDeadForm("if (status" + " > 0) process.exit(1);", siblings) &&
    hasDeadForm("process.exit(state" + ".length);", siblings) &&
    hasDeadForm("process.exit(exitCode" + " === 0 ? 1 : 0);", siblings),
  "canary: sibling accessor forms are matched",
);
assert(
  hasDeadForm("process.exit(specExit" + ".length);", named) &&
    hasDeadForm("if (failureCount" + " > 0) process.exit(1);", named) &&
    hasDeadForm("process.exit(finish" + ".length);", named) &&
    hasDeadForm("process.exit(exitCode" + " === 0 ? 1 : 0);", named),
  "canary: named-import accessor forms are matched",
);
assert(
  !hasDeadForm("process.exit(failures());", failures) &&
    !hasDeadForm("if (failures() > 0) process.exit(1);", failures) &&
    !hasDeadForm("process.exit(failed() ? 1 : 0);", siblings) &&
    !hasDeadForm("process.exit(state.exit);", siblings) &&
    !hasDeadForm("process.exit(exitCode());", siblings) &&
    !hasDeadForm("process.exit(specExit());", named) &&
    !hasDeadForm("process.exit(testLocationExit());", named) &&
    !hasDeadForm("process.exit(failureCount());", named) &&
    !hasDeadForm("process.exit(finish());", named) &&
    !hasDeadForm("process.exit(exitCode());", named),
  "canary: the correct forms are not matched",
);

console.log(`\nexit ${String(exit)}`);
process.exit(exit);
