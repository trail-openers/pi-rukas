#!/usr/bin/env bun
/**
 * Executed producer mutants for the plan timing rows. Each case copies the
 * extension into a temporary directory, runs a clean control, then removes one
 * row-producing callback and requires the real interactive or headless test to
 * fail. The mutants never edit the checkout.
 */
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXTENSION = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LATENCY = "test-plan-latency.ts";
const UNPARSEABLE = "test-plan-gate-unparseable.ts";
const HEADLESS = "test-headless-plan.ts";
const ARTEFACTS = [LATENCY, UNPARSEABLE, HEADLESS] as const;

interface Edit {
  file: string;
  from: string;
  to: string;
}
interface Mutant {
  name: string;
  artefact: (typeof ARTEFACTS)[number];
  edit: Edit;
  red: string;
}

const ANGLE_RECORD =
  '          { name: a.name, kind: "investigation" },\n          recordChild,';
const GATE_RECORD =
  '      {\n        name: `plan-gap-gate-${iterations}`,\n        kind: "gap-gate",\n        round: iterations,\n      },\n      recordChild,';
const RETRY_RECORD =
  '          {\n            name: `plan-gap-gate-${iterations}r`,\n            kind: "gap-gate",\n            round: iterations,\n            retry: true,\n          },\n          recordChild,';

const MUTANTS: Mutant[] = [
  {
    name: "interactive-child",
    artefact: LATENCY,
    edit: { file: "plan-investigate.ts", from: ANGLE_RECORD, to: ANGLE_RECORD.replace("recordChild,", "() => {},") },
    red: "child timings: one row per dispatch",
  },
  {
    name: "interactive-gate",
    artefact: LATENCY,
    edit: { file: "plan-gaps.ts", from: GATE_RECORD, to: GATE_RECORD.replace("recordChild,", "() => {},") },
    red: "child timings: one row per dispatch",
  },
  {
    name: "interactive-strict-retry",
    artefact: UNPARSEABLE,
    edit: { file: "plan-gaps.ts", from: RETRY_RECORD, to: RETRY_RECORD.replace("recordChild,", "() => {},") },
    red: "child timings: initial and strict-retry rounds are separate rows",
  },
  {
    name: "headless-child",
    artefact: HEADLESS,
    edit: { file: "plan-investigate.ts", from: ANGLE_RECORD, to: ANGLE_RECORD.replace("recordChild,", "() => {},") },
    red: "dry run: childDurations includes investigation and gate rows",
  },
  {
    name: "headless-gate",
    artefact: HEADLESS,
    edit: { file: "plan-gaps.ts", from: GATE_RECORD, to: GATE_RECORD.replace("recordChild,", "() => {},") },
    red: "dry run: childDurations includes investigation and gate rows",
  },
  {
    name: "headless-strict-retry",
    artefact: HEADLESS,
    edit: { file: "plan-gaps.ts", from: RETRY_RECORD, to: RETRY_RECORD.replace("recordChild,", "() => {},") },
    red: "dry run: strict retry has a separate duration row in the headless document",
  },
];

function copyExtension(root: string, name: string, edit?: Edit): string {
  const ext = path.join(root, name);
  mkdirSync(path.join(ext, "smoke-tests"), { recursive: true });
  cpSync(path.join(EXTENSION, "src"), path.join(ext, "src"), { recursive: true });
  cpSync(path.join(EXTENSION, "smoke-tests"), path.join(ext, "smoke-tests"), { recursive: true });
  for (const file of ["package.json", "tsconfig.json"]) {
    cpSync(path.join(EXTENSION, file), path.join(ext, file));
  }
  symlinkSync(realpathSync(path.join(EXTENSION, "node_modules")), path.join(ext, "node_modules"), "dir");
  if (edit) {
    const file = path.join(ext, "src", edit.file);
    const source = readFileSync(file, "utf8");
    const found = source.split(edit.from).length - 1;
    if (found !== 1) throw new Error(`${name}: mutation site occurs ${found} times`);
    writeFileSync(file, source.replace(edit.from, edit.to));
  }
  return ext;
}

function runArtefact(ext: string, artefact: string) {
  const result = spawnSync(process.execPath, [path.join(ext, "smoke-tests", artefact)], {
    cwd: ext,
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, PI_ENSEMBLE_FORBID_LIVE_SPAWN: "1" },
  });
  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}${result.error?.message ?? ""}`,
  };
}

let exit = 0;
function check(condition: boolean, message: string): void {
  console.log(`${condition ? "✓" : "✗"} ${message}`);
  if (!condition) exit = 1;
}

const root = mkdtempSync(path.join(tmpdir(), "plan-child-duration-mutants-"));
try {
  const clean = copyExtension(root, "clean");
  for (const artefact of ARTEFACTS) {
    const result = runArtefact(clean, artefact);
    check(result.status === 0, `clean control: ${artefact} passes${result.status === 0 ? "" : ` (${result.status})\n${result.output.slice(-1200)}`}`);
  }
  for (const mutant of MUTANTS) {
    const ext = copyExtension(root, mutant.name, mutant.edit);
    const result = runArtefact(ext, mutant.artefact);
    const reddened = result.status !== 0 && result.output.includes(mutant.red);
    check(
      reddened,
      `${mutant.name}: ${mutant.artefact} reddens on the dropped row (status ${result.status})`,
    );
    if (!reddened) console.error(result.output.slice(-1600));
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);
