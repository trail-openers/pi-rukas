#!/usr/bin/env bun
/**
 * The linear protected-glob arm and its regex compatibility arm.
 *
 * The semantic rows stay in test-lean-protected-globs.ts; this file adds the
 * timing contract and pins the environment switch at call time. The shape
 * runner also checks every stated match/non-match answer, so a fast matcher
 * cannot pass by refusing everything.
 */
import { protectedGlobMatches, protectedPathProblem } from "../src/lean/protected-globs.ts";
import { withEnv } from "./lib/env-scope.ts";
import { PATH_255S, runSlowShapeCases } from "./lib/lean-protected-glob-shapes.ts";

const SWITCH = "PI_ENSEMBLE_LEAN_GLOB_LINEAR";
const REGEX_TRAP = "**/*/**/*qq";
const MANY_SEGMENTS = `${"x/".repeat(2047)}x`;
const MANY_SEGMENT_PATTERN = `*a*a*a*a${"b".repeat(248)}`;
let failures = 0;

function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    failures++;
  }
}

const SEMANTIC_ROWS: Array<[string, string, boolean]> = [
  ["angular.json", "src/angular.json", true],
  ["package*.json", "package.a/b.json", false],
  ["a/**/b", "a/b", true],
  ["a/**/b", "a/x/y/b", true],
  ["a/**/b", "a/xb", false],
  ["**/theme/**", "a/theme", false],
  ["theme/", "a/theme/b.css", true],
  ["theme/", "theme", false],
  ["a?c.ts", "abc.ts", true],
  ["a.b.ts", "axbx.ts", false],
];

assert(PATH_255S.length === 4095, "the dense probe is the longest legal path");

const LINEAR_ONLY_ROWS: Array<[string, string, boolean]> = [
  // This probe is deliberately not in SLOW_ACCEPTED: the regex compatibility arm keeps that
  // table and its 50 ms ceiling unchanged. The linear arm must answer it inside 5 ms.
  [REGEX_TRAP, PATH_255S, false],
  // Long admitted entries exercise the segment walk beyond the small shapes in the shared table.
  ["a".repeat(256), PATH_255S, false],
  [`**/${"a".repeat(250)}`, PATH_255S, false],
  [`${"a/".repeat(127)}b`, PATH_255S, false],
  // A long wildcard pattern must not run its DP on every one-character segment.
  [MANY_SEGMENT_PATTERN, MANY_SEGMENTS, false],
];

assert(
  LINEAR_ONLY_ROWS.some(([pattern]) => pattern === REGEX_TRAP),
  "the linear-only timing table includes the widened-literal probe",
);

function runLinearOnlyCases(): void {
  for (const [pattern, file, want] of LINEAR_ONLY_ROWS) {
    assert(
      protectedPathProblem(pattern) === undefined,
      `linear-only entry is admitted: ${JSON.stringify(pattern)}`,
    );
    let best = Number.POSITIVE_INFINITY;
    let hit = false;
    for (let pass = 0; pass < 5; pass++) {
      const started = performance.now();
      hit = protectedGlobMatches(pattern, file);
      best = Math.min(best, performance.now() - started);
    }
    assert(hit === want, `linear-only answer: ${JSON.stringify(pattern)}`);
    assert(best < 5, `linear-only ${JSON.stringify(pattern)} took ${best.toFixed(1)}ms`);
  }
}

const COMPATIBILITY_ROWS: Array<[string, string]> = [
  ["a/**/b", "ab"],
  ["a/**/b", "ax/b"],
  ["**/*/**/*q", "q-q"],
  ["**/*/**/*q", "q-q/q-q"],
  ["a/**/**/b", "a/x/b"],
  ["a***b", "axb"],
  ["theme/**", "theme/"],
  ["**", ""],
  ["", ""],
  ["a//b", "a//b"],
  ["a|b.ts", "a|b.ts"],
  ["(x).ts", "(x).ts"],
  ["a?c.ts", "a\nc.ts"],
];
const linearCompatibility = new Map<string, boolean>();
const compatibilityKey = (row: [string, string]): string => JSON.stringify(row);

// Prove the timing harness can see the old backtracking arm before accepting a fast result.
await withEnv({ [SWITCH]: "0" }, async () => {
  assert(protectedPathProblem(REGEX_TRAP) === undefined, "the regex trap is an admitted entry");
  protectedGlobMatches(REGEX_TRAP, PATH_255S); // compile before measuring the match itself
  // One pass is enough to prove the compatibility arm is slow; repeating this
  // pathological regex only multiplies its cost in the parallel smoke roster.
  const started = performance.now();
  const hit = protectedGlobMatches(REGEX_TRAP, PATH_255S);
  const best = performance.now() - started;
  assert(!hit, "the regex trap retains its non-match answer");
  assert(best > 5, `the regex trap is red first at ${best.toFixed(1)}ms`);
});

await withEnv({ [SWITCH]: undefined }, async () => {
  for (const [pattern, file, want] of SEMANTIC_ROWS) {
    assert(
      protectedGlobMatches(pattern, file) === want,
      `linear semantics: ${JSON.stringify(pattern)} vs ${JSON.stringify(file)}`,
    );
  }
  for (const row of COMPATIBILITY_ROWS)
    linearCompatibility.set(compatibilityKey(row), protectedGlobMatches(...row));
  failures += runSlowShapeCases();
  runLinearOnlyCases();
});

await withEnv({ [SWITCH]: "0" }, async () => {
  for (const [pattern, file, want] of SEMANTIC_ROWS) {
    assert(
      protectedGlobMatches(pattern, file) === want,
      `regex compatibility: ${JSON.stringify(pattern)} vs ${JSON.stringify(file)}`,
    );
  }
  for (const row of COMPATIBILITY_ROWS) {
    assert(
      protectedGlobMatches(...row) === linearCompatibility.get(compatibilityKey(row)),
      `both arms agree: ${JSON.stringify(row)}`,
    );
  }
  assert(
    protectedGlobMatches("no-such-dir/**", "x".repeat(4097)),
    "the PATH_MAX guard still fails closed with the regex arm",
  );
  assert(
    protectedGlobMatches("**/*", "x".repeat(256)),
    "the NAME_MAX guard still fails closed with the regex arm",
  );
});

await withEnv({ [SWITCH]: undefined }, async () => {
  assert(
    protectedGlobMatches("no-such-dir/**", "x".repeat(4097)),
    "the PATH_MAX guard still fails closed with the linear arm",
  );
  assert(
    protectedGlobMatches("**/*", "x".repeat(256)),
    "the NAME_MAX guard still fails closed with the linear arm",
  );
});

if (failures > 0) process.exit(1);
console.log("ok  linear protected globs, timing, compatibility and guards");
