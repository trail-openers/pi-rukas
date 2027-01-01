#!/usr/bin/env bun
/**
 * Execute the assertion helper through the real verify loop. The dead-form
 * control must stay green (and print its planted row); the fixed form must
 * exit non-zero. A separate old-helper typecheck proves the proof goes red when
 * the old API is restored.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { runLoop } from "./lib/verify-loop-timing-harness.ts";

const { assert, failures } = makeAssert();
const fixtures = path.join(import.meta.dirname, "fixtures", "assert-exit-code");
const dead = path.join(fixtures, "fixture-assert-dead-form.ts");
const fixed = path.join(fixtures, "fixture-assert-fixed-form.ts");

// The proof fixture uses makeAssert directly, not assert-rig's ledger-aware
// assert. Pin that boundary so a future folding window cannot forgive its row.
const sources = [dead, fixed].map((file) => readFileSync(file, "utf8"));
assert(
  sources.every((src) => !src.includes("foldingRows(") && !src.includes("noteFailure(")),
  "both planted rows are outside every failure-ledger forgiveness window",
);

const oldForm = runLoop([dead]);
assert(oldForm.status === 0, `the old arity form is the zero-exit control (got ${oldForm.status})`);
assert(
  `${oldForm.stdout}\n${oldForm.stderr}`.includes("planted failing row: arity control"),
  "the old-form control really printed its planted failing row",
);

const fixedForm = runLoop([fixed]);
assert(
  fixedForm.status === 1,
  `the fixed exit idiom fails on a planted row (got ${fixedForm.status})`,
);
assert(
  `${fixedForm.stdout}\n${fixedForm.stderr}`.includes("planted failing row: fixed form"),
  "the fixed-form run really printed its planted failing row",
);

// The runtime control above cannot distinguish the two helper APIs: both still
// return a callable count. Restore the old helper shape in an isolated fixture
// and run the type-level proof against it. The old numeric `length` makes the
// expected error unused, so this child typecheck must fail for that reason.
const mutantDir = mkdtempSync(path.join(tmpdir(), "assert-exit-code-mutant-"));
try {
  writeFileSync(
    path.join(mutantDir, "old-helper.ts"),
    `export function makeAssert(): {
  assert: (cond: boolean, msg: string) => void;
  failures: () => number;
} {
  let failed = 0;
  return {
    assert: (cond, msg) => {
      if (!cond) {
        console.error(msg);
        failed = 1;
      }
    },
    failures: () => failed,
  };
}
`,
  );
  writeFileSync(
    path.join(mutantDir, "fixture.ts"),
    readFileSync(dead, "utf8").replace("../../lib/lean-engine-fixtures.ts", "./old-helper.ts"),
  );
  const config = path.join(mutantDir, "tsconfig.json");
  const configSource = {
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "bundler",
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
      types: ["node"],
      typeRoots: [path.join(import.meta.dirname, "..", "node_modules", "@types")],
    },
    files: [dead],
  };
  writeFileSync(config, JSON.stringify(configSource));
  const typecheck = () =>
    spawnSync("bun", ["run", "tsc", "--noEmit", "-p", config, "--pretty", "false"], {
      cwd: path.join(import.meta.dirname, ".."),
      encoding: "utf8",
    });
  // This positive control makes the proof itself fail if the old helper is
  // restored: its numeric `length` leaves the fixture's expected error unused.
  const current = typecheck();
  assert(
    current.status === 0,
    `the current helper accepts the type-level control (got ${current.status}; ${current.stdout ?? ""}\n${current.stderr ?? ""})`,
  );
  configSource.files = [path.join(mutantDir, "fixture.ts")];
  writeFileSync(config, JSON.stringify(configSource));
  const mutant = typecheck();
  const mutantOutput = `${mutant.stdout ?? ""}\n${mutant.stderr ?? ""}`;
  assert(
    mutant.status !== 0,
    `the old-helper mutant is rejected by the proof (got ${mutant.status})`,
  );
  assert(
    mutantOutput.includes("TS2578"),
    `the old-helper mutant fails on the unused expected error (${mutantOutput})`,
  );
} finally {
  rmSync(mutantDir, { recursive: true, force: true });
}

process.exit(failures());
