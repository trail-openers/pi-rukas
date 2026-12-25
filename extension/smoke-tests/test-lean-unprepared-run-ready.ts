#!/usr/bin/env bun
/**
 * `work-lean --unprepared draft` end to end, in a repository with no verify settings (#2676): what
 * `ready` lets through for every language, and what it and the loaded record refuse.
 */
import { writeFileSync } from "node:fs";
import { leanStateFile, loadRun } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { ISSUE, cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";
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
      (name === "python" ? ran.length === 1 && ran[0]?.startsWith("pytest -q --continue-on-collection-errors --junitxml=") : ran.length === 0),
    `${name}: a draft, ${name === "python" ? "one pytest run" : "no project command"} (${r.code} ${r.walk} ${rig.ranProject().join()} ${rig.status()})`,
  );
}

// ── a ticket fault stays the ticket's ──────────────────────────────────────────────────────────────
{
  const rig = await unpreparedRig({ body: "prose with no block" });
  const r = await rig.verb([...DRAFT, "--spec-intake", "require"]);
  assert(r.code === 11 && rig.prompts().length === 0, `no pi-spec block: exit 11, as today (${r.code} ${r.walk})`);
}

// ── a refusal for want of settings gives way to a run that asks for a draft, and to nothing else ───
{
  const rig = await unpreparedRig({});
  const refused = await rig.verb([String(ISSUE)]);
  assert(
    refused.code === 10 && (refused.issue.failure as { kind?: string })?.kind === "setup" && rig.forge.read().calls.length === 0,
    `no option: the setup refusal, nothing read or posted (${refused.code} ${refused.walk})`,
  );
  const again = await rig.verb([String(ISSUE)]);
  assert(
    again.walk === "ready:setup" && JSON.stringify(again.run) === JSON.stringify(refused.run),
    "no option, again: the same record replays, as today",
  );
  const draft = await rig.verb(DRAFT);
  assert(
    draft.walk.startsWith("ready:ok direct:delivered") && rig.forge.read().draft,
    `the same issue with --unprepared draft starts fresh (${draft.walk})`,
  );
  const twice = await rig.verb(DRAFT);
  assert(
    JSON.stringify(twice.run) === JSON.stringify(draft.run),
    "a finished draft run is not started again by the option",
  );
  const kept = await rig.verb([String(ISSUE), "--unprepared", "refuse"]);
  assert(
    /keeps the --unprepared it was created with \(draft\)/.test(kept.said) && kept.walk === draft.walk,
    `a finished run keeps its own, and the verb says so (${kept.said})`,
  );
}

// ── a record with another value is refused at load ─────────────────────────────────────────────────
{
  const rig = await unpreparedRig({});
  const r = await rig.verb(DRAFT);
  const file = leanStateFile(rig.repoRoot, ISSUE);
  for (const [label, bad] of [
    ["unprepared", { ...r.run, unprepared: "yes" }],
    [
      "notConfigured",
      { ...r.run, steps: r.run.steps.map((s, i) => (i === 0 ? { ...s, outcome: { ...s.outcome, notConfigured: "x" } } : s)) },
    ],
    [
      "notConfigured",
      { ...r.run, steps: r.run.steps.map((s) => (s.state === "publish" ? { ...s, outcome: { ...s.outcome, notConfigured: true } } : s)) },
    ],
  ] as [string, unknown][]) {
    writeFileSync(file, JSON.stringify(bad));
    let threw = "";
    try {
      loadRun(rig.repoRoot, ISSUE);
    } catch (err) {
      threw = String(err);
    }
    assert(threw.includes(label), `a forged ${label} is refused at load (${threw.slice(0, 160)})`);
  }
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
