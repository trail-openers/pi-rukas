import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { assert, exit } from "./lib/assert-rig.ts";
import { HERE, mkdtempDirSync } from "./lib/verify-loop-timing-harness.ts";

/**
 * Issue #2719 AC1 — the harness sweeps what `writeGenerated` wrote on every exit
 * route an in-process hook can reach: a clean end, a throw outside a case's own
 * cleanup, and `harnessFatal` exiting from inside `writeGenerated`.
 *
 * Each arm is a real `bun` child, so the process really ends by that route. AC1's
 * list is exactly these three; SIGTERM/SIGKILL are AC2's routes and are not asserted
 * here. Each arm first proves it really wrote a fixture, in its scratch dir, so a
 * sweep assertion can never be judged on an empty set.
 *
 * Three measured bun facts set the child's shape, and each one was a false green
 * before it was corrected: `console.log` before `process.exit(0)` is discarded (so
 * the witness is a file); `await import()` HOISTS, so the `node:fs` patch must be
 * written before the harness import or the harness resolves the unpatched binding
 * and the fatal arm is silently just a clean end; and the child must hold no static
 * `import { writeFileSync } from "node:fs"`, which pins the namespace before the
 * patch runs.
 */
const HARNESS = path.join(HERE, "lib", "verify-loop-timing-harness.ts");
const FIXTURES = path.join(HERE, "fixtures", "verify-loop");
const SCRATCH = mkdtempDirSync(path.join(tmpdir(), "pi-2719-ac1-"));

/** Names follow the harness' own shapes — `generated-timing-*`, `.ts`, never `-live` — so
 * they stay inside the loop's acceptance rules for a scratch fixture.
 *
 * Each carries this process's token. The pool runs test files in parallel against one
 * shared fixtures directory, and a well-known name here is a file two jobs write, judge
 * and delete over each other — the same idiom the AC2/AC3 sweeps use (`-2719ac1-`, and
 * their cleanup predicates require the tag). The token also means a sibling job's
 * exit-time sweep cannot name this arm's fixture between the write and the judgement. */
const TAG = `${process.pid}-2719ac1`;
const SLOW = `generated-timing-many-${TAG}-slow.ts`;
const FIRST = `generated-timing-tie-${TAG}-0.ts`;
const SECOND = `generated-timing-tie-${TAG}-1.ts`;

/** A name this file's children write. Anything else in the directory belongs to another
 * job in the pool, however it got there. */
function own(f: string): boolean {
  return f.includes(TAG);
}

/** Every file a child of THIS file left in the fixtures directory — so the assertion
 * cannot be satisfied by a sweep that only recognises the names it knows, and cannot
 * count a sibling job's in-flight fixture as this arm's leak. */
function left(): string[] {
  return readdirSync(FIXTURES).filter((f) => f.startsWith("generated-timing-") && own(f));
}

/** Run one arm. `mutate` is CommonJS: bun gives an ES module no `require` binding,
 * and `node:fs` can only be patched through its CJS module object (replacing an
 * `import * as fs` binding throws). */
function arm(
  name: string,
  body: string,
  mutate?: string,
): { wrote: boolean; status: number; left: string[] } {
  const lines: string[] = [];
  if (mutate) {
    const m = path.join(SCRATCH, `mutate-${name}.cts`);
    writeFileSync(m, mutate);
    lines.push(`await import(${JSON.stringify(m)});`);
  }
  lines.push(`const H = await import(${JSON.stringify(HARNESS)});`);
  // The arm's witness: a file in the SCRATCH dir, written through the CJS `fs` object
  // so the fatal arm's patch of `writeFileSync` cannot make it throw. Before the body,
  // because `process.exit(0)` discards the statements after it.
  lines.push(
    `require("node:fs").appendFileSync(${JSON.stringify(path.join(SCRATCH, `wrote-${name}`))}, "wrote");`,
  );
  lines.push(body);
  const file = path.join(SCRATCH, `arm-${name}.ts`);
  writeFileSync(file, lines.join("\n") + "\n");
  const r = spawnSync("bun", [file], { cwd: HERE, encoding: "utf8", timeout: 60_000 });
  const wrote = existsSync(path.join(SCRATCH, `wrote-${name}`));
  assert(
    wrote,
    `AC1 arm ${name}: the child reached its write at all (without this the sweep assertion below would be judged on an empty set; stderr ${JSON.stringify((r.stderr || "").slice(0, 140))})`,
  );
  return { wrote, status: r.status ?? -1, left: left() };
}

/** Take the generated-timing-* leftovers THIS file's children left behind, so a RED run
 * still returns the tree it judged to the state the pre-push gate reads. Matched on the
 * tag every name above carries, so a concurrent sibling job's own inputs are outside the
 * match. `unlinkSync` (not `rmSync`) is on this file's import list, so the call site is
 * checkable rather than reached through a `require` binding bun does not give an ES
 * module. A name that cannot go is named by the next arm's directory assertion, and by
 * the guard test's out-of-band sweep. */
function cleanOwnLeftovers(): void {
  for (const f of left()) {
    try {
      unlinkSync(path.join(FIXTURES, f));
    } catch {
      /* named by the assertion that sees it */
    }
  }
}

// ---- Arm 1: a clean end.
{
  const a = arm("clean", `H.writeGenerated(${JSON.stringify(SLOW)}, 10);\nprocess.exit(0);`);
  assert(
    a.left.length === 0,
    `AC1 clean end: after a child that wrote a fixture and exited 0, the fixtures dir holds none of the generated names (left ${JSON.stringify(a.left)})`,
  );
}

// ---- Arm 2: a throw outside a case's cleanup — the shape of case 4 of
// test-verify-loop-timing.ts, which keeps `removeGenerated(A)` at the END of its
// block body rather than in a `finally` (base commit test-verify-loop-timing.ts:433),
// so an assertion that throws there leaks the fixture.
{
  const a = arm(
    "throw",
    `H.writeGenerated(${JSON.stringify(SLOW)}, 10);\nthrow new Error("an assertion threw before the case's cleanup");`,
  );
  assert(
    a.left.length === 0,
    `AC1 throw outside cleanup: the fixture a half-finished case wrote is swept when the process dies on the throw (left ${JSON.stringify(a.left)})`,
  );
}

// ---- Arm 3: harnessFatal exiting from inside writeGenerated.
//
// The second write is made to fail through the same `require("node:fs")` object the
// harness' own `import { writeFileSync }` resolves to. The patch reports that it
// FIRED, into the scratch dir: a patch that never fired would leave this arm a second
// clean end and its sweep assertion would judge nothing (measured — swapping the two
// import lines does exactly that, and exits 0).
{
  const fired = path.join(SCRATCH, "fatal-fired");
  const patch = path.join(SCRATCH, "patch-fatal.cts");
  writeFileSync(
    patch,
    [
      `const target = ${JSON.stringify(path.join(FIXTURES, SECOND))};`,
      `const firedMark = ${JSON.stringify(fired)};`,
      "let n = 0;",
      "const fs = require('node:fs');",
      "const real = fs.writeFileSync;",
      "fs.writeFileSync = function (p, data, opts) {",
      "  if (String(p) === target && n++ === 0) {",
      "    fs.writeFileSync(firedMark, 'fired');",
      "    throw new Error('simulated ENOSPC on the second generated fixture');",
      "  }",
      "  return real(p, data, opts);",
      "};",
    ].join("\n"),
  );
  const a = arm(
    "fatal",
    `H.writeGenerated(${JSON.stringify(FIRST)}, 10);\nH.writeGenerated(${JSON.stringify(SECOND)}, 10);`,
    `require(${JSON.stringify(patch)});`,
  );
  assert(
    existsSync(fired),
    "AC1 harnessFatal: the second write really did fail into harnessFatal — otherwise this arm is just a clean end and judges nothing",
  );
  assert(
    a.left.length === 0,
    `AC1 harnessFatal from inside writeGenerated: the fixture written before the fatal is swept even though no caller's cleanup could reach it (left ${JSON.stringify(a.left)})`,
  );
}

// ---- The committed fixtures are not collateral of a sweep.
{
  const committed = [
    "allpass-a.ts",
    "allpass-b.ts",
    "fixture-1.ts",
    "fixture-hang.ts",
    "fixture-spawn-live.ts",
    "fixture-ceiling-over.ts",
  ];
  const missing = committed.filter((f) => !existsSync(path.join(FIXTURES, f)));
  assert(
    missing.length === 0,
    `AC1: a sweep may not take committed fixtures with it (missing ${JSON.stringify(missing)})`,
  );
}

cleanOwnLeftovers();
assert(
  left().length === 0,
  `AC1: this file returns with the fixtures directory free of every generated-timing-* name, so a red arm does not abandon the input its children wrote (left ${JSON.stringify(left())})`,
);

// Name the file on the failing path: the smoke pool's digest tail keeps `✗`-containing
// lines (lib/verify-report.sh), so a red run is attributable to this file and not only
// to its assertion text.
if (exit !== 0) console.log(`✗ ${import.meta.filename.replace(/^.*\//, "")}: see the ✗ rows above`);
process.exit(exit);
