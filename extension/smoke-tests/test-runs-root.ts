#!/usr/bin/env bun
/** The writer and every runs reader share one environment-aware root. */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildViewerText, findTranscriptPath } from "../src/dispatch-deck-interactive.ts";
import { HEADLESS_INPUTS } from "../src/headless/inputs.ts";
import { pruneOldRuns, transcriptsSummary } from "../src/runs.ts";
import { transcriptPathFor } from "../src/spawn-support.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const keys = ["PI_AGENT_DIR", "PI_ENSEMBLE_RUNS_DIR"] as const;
const saved = new Map(keys.map((key) => [key, process.env[key]]));
const agentDir = await fs.mkdtemp(path.join(os.tmpdir(), "pi-agent-dir-"));
const relocated = await fs.mkdtemp(path.join(os.tmpdir(), "pi-runs-dir-"));

try {
  process.env.PI_AGENT_DIR = agentDir;
  process.env.PI_ENSEMBLE_RUNS_DIR = relocated;
  const runId = "abc123-def456";
  const transcript = transcriptPathFor("developer", runId);
  const date = new Date().toISOString().slice(0, 10);
  assert(
    path.dirname(transcript) === path.join(relocated, date),
    "transcriptPathFor writes below the relocated root",
  );
  assert(
    path.basename(transcript) === `${runId}-developer.json`,
    "relocation leaves the transcript basename and date layout unchanged",
  );
  await fs.mkdir(path.dirname(transcript), { recursive: true });
  await fs.writeFile(transcript, '{"type":"session"}\n');
  assert((await findTranscriptPath(runId)) === transcript, "the deck reader finds the relocated write");
  assert(
    (await buildViewerText(runId, "developer", { role: "developer", sizeBytes: 1 })).includes(
      `runId:   ${runId}`,
    ),
    "the deck viewer finds the relocated write without an explicit root",
  );
  assert((await transcriptsSummary()).startsWith("1 files"), "the /runs reader sees the relocated write");
  assert((await pruneOldRuns(undefined, 5)).totalBatches === 1, "retention reads the relocated root too");

  const { RUNS_DIR_DEFAULT, runsRoot } = await import("../src/runs-root.ts");
  assert(runsRoot() === relocated, "PI_ENSEMBLE_RUNS_DIR wins for the shared resolver");
  process.env.PI_ENSEMBLE_RUNS_DIR = path.relative(process.cwd(), relocated);
  assert(runsRoot() === relocated, "a relative override still resolves to an absolute root");
  process.env.PI_ENSEMBLE_RUNS_DIR = relocated;

  delete process.env.PI_ENSEMBLE_RUNS_DIR;
  const local = transcriptPathFor("developer", "xyz789-abc123");
  assert(
    path.dirname(local) === path.join(agentDir, "ensemble-runs", date),
    "unset keeps the existing PI_AGENT_DIR location",
  );
  await fs.mkdir(path.dirname(local), { recursive: true });
  await fs.writeFile(local, '{"type":"session"}\n');
  assert((await transcriptsSummary()).startsWith("1 files"), "unset readers share the writer's default");

  delete process.env.PI_AGENT_DIR;
  const expectedDefault = path.resolve(os.homedir(), RUNS_DIR_DEFAULT.replace(/^~\//, ""));
  assert(runsRoot() === expectedDefault, "the resolver and published RUNS_DIR default agree");
  const input = HEADLESS_INPUTS.find((entry) => entry.name === "PI_ENSEMBLE_RUNS_DIR");
  assert(input?.default === RUNS_DIR_DEFAULT, "the headless inventory uses the shared default");
} finally {
  for (const key of keys) {
    const value = saved.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await fs.rm(agentDir, { recursive: true, force: true });
  await fs.rm(relocated, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);
