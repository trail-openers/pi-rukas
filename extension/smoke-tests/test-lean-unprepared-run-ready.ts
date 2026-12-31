#!/usr/bin/env bun
/**
 * `work-lean --unprepared draft` end to end, in a repository with no verify settings (#2676): what
 * `ready` lets through for every language. What it and the loaded record refuse is in
 * `test-lean-unprepared-run-refused.ts`, a file of its own to stay under the per-file time ceiling.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";
import { DRAFT } from "./lib/lean-unprepared-text.ts";

const { assert, failures } = makeAssert();

// ── the setup of every language passes ready; only a detected pytest is started ─────────────────────
for (const [name, files] of [
  ["go", { "go.mod": "module x\n", "main.go": "package main\n", "main_test.go": "package main\n" }],
  ["rust", { "Cargo.toml": '[package]\nname = "x"\n', "src/lib.rs": "\n" }],
  ["node", { "package.json": '{"scripts":{"test":"npm run x"}}', "a.test.js": "\n" }],
  ["python", { "pyproject.toml": "[tool.pytest]\n", "tests/test_a.py": "\n" }],
  ["empty", {}],
  ["work.json without verify", { ".pi/work.json": '{"version":1,"autoMerge":true}' }],
] as [string, Record<string, string>][]) {
  const rig = await unpreparedRig({ files });
  const r = await rig.verb(DRAFT);
  const f = rig.forge.read();
  const ran = rig.ranProject();
  assert(
    r.code === 10 && f.draft && !f.merged && rig.status() === "" &&
      (name === "python" ? ran.length === 1 && ran[0]?.startsWith("pytest -q --junitxml=") : ran.length === 0),
    `${name}: a draft, ${name === "python" ? "one pytest run" : "no project command"} (${r.code} ${r.walk} ${rig.ranProject().join()} ${rig.status()})`,
  );
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
