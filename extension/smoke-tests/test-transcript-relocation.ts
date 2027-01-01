#!/usr/bin/env bun
/** Transcript paths and readers share the PI_ENSEMBLE_RUNS_DIR relocation. */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildViewerText, findTranscriptPath } from "../src/dispatch-deck-interactive.ts";
import { pruneOldRuns, registerRunsCommand, transcriptsSummary } from "../src/runs.ts";
import { transcriptPathFor } from "../src/spawn-support.ts";

let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), "pi-transcript-relocation-"));
const agentDir = path.join(root, "agent");
const relocated = path.join(root, "relocated");
const savedRuns = process.env.PI_ENSEMBLE_RUNS_DIR;
const savedAgent = process.env.PI_AGENT_DIR;

try {
  delete process.env.PI_AGENT_DIR;
  delete process.env.PI_ENSEMBLE_RUNS_DIR;
  const conventionalPath = transcriptPathFor("developer", "run123-abc123");
  assert(
    conventionalPath.startsWith(`${path.join(os.homedir(), ".pi", "agent", "ensemble-runs")}${path.sep}`),
    "with both variables unset the conventional home location is unchanged",
  );

  process.env.PI_AGENT_DIR = agentDir;
  const defaultPath = transcriptPathFor("developer", "run123-abc123");
  assert(
    defaultPath.startsWith(`${path.join(agentDir, "ensemble-runs")}${path.sep}`),
    "unset RUNS_DIR keeps the PI_AGENT_DIR transcript location",
  );
  await fs.mkdir(path.dirname(defaultPath), { recursive: true });
  await fs.writeFile(defaultPath, '{"type":"session"}\n');
  assert(
    (await transcriptsSummary()).includes("1 files"),
    "unset readers use the same PI_AGENT_DIR default",
  );

  process.env.PI_ENSEMBLE_RUNS_DIR = relocated;
  const relocatedPath = transcriptPathFor("developer", "run123-abc123");
  assert(
    path.dirname(relocatedPath) === path.dirname(defaultPath).replace(path.join(agentDir, "ensemble-runs"), relocated),
    "relocated transcript keeps the date bucket",
  );
  assert(
    path.basename(relocatedPath) === path.basename(defaultPath),
    "relocation preserves the transcript basename",
  );

  await fs.mkdir(path.dirname(relocatedPath), { recursive: true });
  await fs.writeFile(relocatedPath, '{"type":"session"}\n');
  assert((await transcriptsSummary()).includes("1 files"), "the default runs reader finds the relocated transcript");
  assert(
    (await findTranscriptPath("run123-abc123")) === relocatedPath,
    "the deck reader finds the relocated transcript without rootDir",
  );

  const viewer = await buildViewerText("run123-abc123", "developer", {
    role: "developer",
    sizeBytes: 0,
  });
  assert(viewer.includes(relocatedPath), "the default deck viewer reads the relocated transcript");

  let runHandler: ((args: string, ctx: unknown) => Promise<void>) | undefined;
  const pi = {
    registerCommand: (
      _name: string,
      command: { handler: (args: string, ctx: unknown) => Promise<void> },
    ) => {
      runHandler = command.handler;
    },
  } as unknown as Parameters<typeof registerRunsCommand>[0];
  registerRunsCommand(pi);
  let selectLabels: string[] = [];
  await runHandler?.("", {
    ui: {
      notify: () => {},
      select: async (_title: string, labels: string[]) => {
        selectLabels = labels;
        return undefined;
      },
    },
  });
  assert(
    selectLabels.some((label) => label.includes("run123-abc123")),
    "the /runs command handler lists the relocated transcript",
  );

  const oldPath = path.join(path.dirname(relocatedPath), "old123-abc123-developer.json");
  await fs.writeFile(oldPath, '{"type":"session"}\n');
  const old = new Date(Date.now() - 6 * 86_400_000);
  await fs.utimes(oldPath, old, old);
  const pruned = await pruneOldRuns(undefined, 5);
  assert(pruned.totalBatches === 2 && pruned.deletedFiles === 1, "the default prune reader uses the relocated root");
  assert((await fs.stat(oldPath).catch(() => null)) === null, "pruning removes the old relocated transcript");
} finally {
  if (savedRuns === undefined) delete process.env.PI_ENSEMBLE_RUNS_DIR;
  else process.env.PI_ENSEMBLE_RUNS_DIR = savedRuns;
  if (savedAgent === undefined) delete process.env.PI_AGENT_DIR;
  else process.env.PI_AGENT_DIR = savedAgent;
  await fs.rm(root, { recursive: true, force: true });
}

console.log(`\nexit ${exit}`);
process.exit(exit);
