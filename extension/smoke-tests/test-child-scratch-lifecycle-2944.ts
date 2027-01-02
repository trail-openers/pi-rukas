#!/usr/bin/env bun
/** Real spawn lifecycle for the per-child scratch directory (#2944). */

import { CANCEL_PROMPTS_DIR } from "./lib/cancel-prompts.ts";
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { withEnv } from "./lib/env-scope.ts";
import {
  CHILD_SCRATCH_ENV,
  childScratchEnv,
  cleanupSpawn,
} from "../src/child-scratch.ts";
import { withSpawnTempDir } from "../src/spawn-lifecycle.ts";

const root = mkdtempSync(path.join(os.tmpdir(), "child-scratch-life-2944-"));
const tmp = path.join(root, "tmp");
const slots = path.join(root, "slots");
const records = path.join(root, "records");
const review = path.join(root, "review");
const agent = path.join(root, "agent");
const home = path.join(root, "home");
for (const dir of [tmp, slots, records, review, agent, home]) mkdirSync(dir, { recursive: true });
const stub = path.join(root, "pi-stub.sh");
writeFileSync(
  stub,
  `#!/bin/sh
if [ "$1" = "--version" ]; then echo 0.0.0; exit 0; fi
printf '%s\\n' "$PI_ENSEMBLE_CHILD_SCRATCH" > "$RECORD_DIR/$$.scratch"
printf '%s\\n' "$PI_ENSEMBLE_CHILD_TMP" > "$RECORD_DIR/$$.tmp"
IFS= read -r line
printf '%s' "$line" > "$RECORD_DIR/$$.prompt"
if [ -n "$PI_ENSEMBLE_CHILD_SCRATCH" ]; then : > "$PI_ENSEMBLE_CHILD_SCRATCH/probe"; fi
if git -C "$PWD" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git -C "$PWD" status --porcelain > "$RECORD_DIR/$$.status"
fi
case "$STUB_MODE" in
  normal) printf '%s\\n' '{"type":"agent_end","messages":[{"role":"assistant","content":[{"type":"text","text":"ok"}]}]}'; exit 0 ;;
  concurrent) sleep 0.2; printf '%s\\n' '{"type":"agent_end","messages":[{"role":"assistant","content":[{"type":"text","text":"ok"}]}]}'; exit 0 ;;
  crash) exit 1 ;;
  setup-error) sleep 30; exit 0 ;;
  *) sleep 30; exit 0 ;;
esac
`,
  { mode: 0o755 },
);

process.env.PI_ENSEMBLE_ALLOW_LIVE_SPAWN = "1";
process.env.PI_ENSEMBLE_DISABLE_SUBAGENT_GUARD = "1";
process.env.PI_ENSEMBLE_HOST_SPAWN_CAP = "0";
const { spawnSpecialist } = await import("../src/spawn.ts");

type RunOpts = {
  timeoutMs?: number;
  abort?: boolean;
  cwd?: string;
  isolated?: boolean;
  tmpRoot?: string;
  homeRoot?: string;
  role?: "code-review-specialist" | "adversarial-developer" | "developer";
  writeFence?: { root: string; repo: string; scratch: string };
};
let runId = 0;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function run(mode: string, opts: RunOpts = {}): Promise<void> {
  const record = path.join(records, `${mode}-${runId++}`);
  mkdirSync(record, { recursive: true });
  const controller = new AbortController();
  const {
    abort = false,
    cwd = review,
    isolated = false,
    tmpRoot = tmp,
    homeRoot = home,
    role = "code-review-specialist",
    writeFence,
    ...spawnOpts
  } = opts;
  await withEnv(
    {
      PI_ENSEMBLE_PI_BIN: stub,
      PI_ENSEMBLE_REVIEWER_ISOLATION: isolated ? undefined : "0",
      PI_ENSEMBLE_HOST_SPAWN_DIR: slots,
      PI_AGENT_DIR: agent,
      HOME: homeRoot,
      TMPDIR: tmpRoot,
      RECORD_DIR: record,
      STUB_MODE: mode,
    },
    async () => {
      const timer = abort ? setTimeout(() => controller.abort(), 100) : undefined;
      try {
        const result = await spawnSpecialist(
          { role, prompt: "review", cwd },
          {
            processGroup: true,
            signal: controller.signal,
            ...(writeFence === undefined ? {} : { writeFence }),
            ...spawnOpts,
          },
        );
        assert.equal(result.ok, mode === "normal", `${mode}: child result`);
        if (mode === "timeout") assert.equal(result.killCause, "timeout");
        if (mode === "abort") assert.equal(result.killCause, "abort");
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  );
  const names = readdirSync(record).filter((name) => name.endsWith(".scratch"));
  assert.equal(names.length, 1, `${mode}: one scratch record`);
  const id = names[0].slice(0, -".scratch".length);
  const scratch = readFileSync(path.join(record, `${id}.scratch`), "utf8").trim();
  const childTmp = readFileSync(path.join(record, `${id}.tmp`), "utf8").trim();
  const prompt = readFileSync(path.join(record, `${id}.prompt`), "utf8");
  assert.ok(scratch.startsWith(`${childTmp}${path.sep}`), `${mode}: scratch is per-spawn`);
  assert.ok(prompt.includes(scratch), `${mode}: kickoff brief names scratch`);
  assert.ok(!existsSync(scratch), `${mode}: scratch removed`);
  assert.ok(!existsSync(childTmp), `${mode}: per-spawn tree removed`);
  const status = path.join(record, `${id}.status`);
  if (isolated) assert.ok(existsSync(status), `${mode}: isolated reviewer status was recorded`);
  if (existsSync(status)) {
    assert.equal(readFileSync(status, "utf8"), "", `${mode}: reviewer tree is clean`);
  }
}

async function runConcurrent(): Promise<void> {
  const record = path.join(records, "concurrent");
  mkdirSync(record, { recursive: true });
  await withEnv(
    {
      PI_ENSEMBLE_PI_BIN: stub,
      PI_ENSEMBLE_REVIEWER_ISOLATION: "0",
      PI_ENSEMBLE_HOST_SPAWN_DIR: slots,
      PI_AGENT_DIR: agent,
      HOME: home,
      TMPDIR: tmp,
      RECORD_DIR: record,
      STUB_MODE: "concurrent",
    },
    async () => {
      const children = [
        spawnSpecialist({ role: "code-review-specialist", prompt: "one", cwd: review }, { processGroup: true }),
        spawnSpecialist({ role: "adversarial-developer", prompt: "two", cwd: review }, { processGroup: true }),
      ];
      try {
        const deadline = Date.now() + 3_000;
        let names: string[] = [];
        while (Date.now() < deadline) {
          names = readdirSync(record).filter((name) => name.endsWith(".scratch"));
          if (names.length === 2) break;
          await sleep(20);
        }
        assert.equal(names.length, 2, "two children allocate two scratch records");
        const dirs = names.map((name) => readFileSync(path.join(record, name), "utf8").trim());
        assert.equal(new Set(dirs).size, 2, "concurrent children get distinct scratch dirs");
        for (const dir of dirs) assert.ok(existsSync(dir), "both scratch dirs are live together");
      } finally {
        const results = await Promise.all(children);
        assert.ok(results.every((result) => result.ok), "both concurrent children finish");
      }
    },
  );
  for (const name of readdirSync(record).filter((name) => name.endsWith(".scratch"))) {
    const id = name.slice(0, -".scratch".length);
    assert.ok(!existsSync(readFileSync(path.join(record, name), "utf8").trim()));
    assert.ok(!existsSync(readFileSync(path.join(record, `${id}.tmp`), "utf8").trim()));
  }
}

async function runPostSpawnError(): Promise<void> {
  const record = path.join(records, "post-spawn-error");
  mkdirSync(record, { recursive: true });
  let pid: number | undefined;
  await withEnv(
    {
      PI_ENSEMBLE_PI_BIN: stub,
      PI_ENSEMBLE_REVIEWER_ISOLATION: "0",
      PI_ENSEMBLE_HOST_SPAWN_DIR: slots,
      PI_AGENT_DIR: agent,
      HOME: home,
      TMPDIR: tmp,
      RECORD_DIR: record,
      STUB_MODE: "setup-error",
    },
    async () => {
      await assert.rejects(
        spawnSpecialist(
          { role: "code-review-specialist", prompt: "review", cwd: review },
          {
            processGroup: true,
            onStdin: () => {
              const deadline = Date.now() + 2_000;
              const wait = new Int32Array(new SharedArrayBuffer(4));
              while (readdirSync(record).filter((name) => name.endsWith(".scratch") || name.endsWith(".tmp")).length < 2) {
                if (Date.now() >= deadline) throw new Error("stub records missing");
                Atomics.wait(wait, 0, 0, 10);
              }
              throw new Error("injected setup failure");
            },
          },
        ),
        /injected setup failure/,
      );
    },
  );
  const names = readdirSync(record).filter((name) => name.endsWith(".scratch"));
  assert.equal(names.length, 1, "post-spawn error: one child was started");
  const id = names[0].slice(0, -".scratch".length);
  pid = Number(id);
  const scratch = readFileSync(path.join(record, `${id}.scratch`), "utf8").trim();
  const childTmp = readFileSync(path.join(record, `${id}.tmp`), "utf8").trim();
  assert.ok(!existsSync(scratch), "post-spawn error: scratch is removed");
  assert.ok(!existsSync(childTmp), "post-spawn error: per-spawn tree is removed");
  assert.throws(() => process.kill(pid as number, 0), "post-spawn error reaps the child");
}

async function runSetupError(): Promise<void> {
  const record = path.join(records, "setup-error");
  mkdirSync(record, { recursive: true });
  const agentFile = path.join(root, "agent-file");
  writeFileSync(agentFile, "not a directory\n");
  const marker = `setup-failure-${Math.random()}`;
  writeFileSync(path.join(CANCEL_PROMPTS_DIR, "code-review-specialist.md"), marker);
  await withEnv(
    {
      PI_ENSEMBLE_PI_BIN: stub,
      PI_ENSEMBLE_REVIEWER_ISOLATION: "0",
      PI_ENSEMBLE_HOST_SPAWN_DIR: slots,
      PI_AGENT_DIR: agentFile,
      HOME: home,
      TMPDIR: tmp,
      RECORD_DIR: record,
      STUB_MODE: "normal",
    },
    async () => {
      await assert.rejects(
        spawnSpecialist({ role: "code-review-specialist", prompt: "review", cwd: review }, {}),
      );
    },
  );
  const leaked = readdirSync(tmp).filter((name) => name.startsWith("pi-rukas-"));
  assert.deepEqual(leaked, [], "a setup crash removes the per-spawn scratch tree");
}

try {
  await run("normal");
  await run("crash");
  await run("timeout", { timeoutMs: 200 });
  await run("abort", { abort: true });
  await runSetupError();
  await runPostSpawnError();
  await runConcurrent();

  const repo = path.join(root, "repo");
  mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
  writeFileSync(path.join(repo, "tracked.txt"), "base\n");
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=test", "commit", "-q", "-m", "base"], { cwd: repo });
  await run("normal", { cwd: repo, isolated: true });
  assert.equal(execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8" }), "");
  const cycleScratch = path.join(root, "cycle-scratch");
  mkdirSync(cycleScratch, { recursive: true });
  await run("normal", {
    role: "developer",
    cwd: review,
    writeFence: { root: review, repo: review, scratch: cycleScratch },
  });
  const redirectedTmp = path.join(home, "scratch", "machinetmp");
  mkdirSync(redirectedTmp, { recursive: true });
  await run("normal", { tmpRoot: redirectedTmp });

  const originalCwd = process.cwd();
  const rootTree = path.join(root, "root-tree");
  const rootRecord = path.join(records, "root-cwd");
  mkdirSync(rootTree, { recursive: true });
  mkdirSync(rootRecord, { recursive: true });
  try {
    process.chdir("/");
    await withEnv(
      {
        PI_ENSEMBLE_PI_BIN: stub,
        PI_ENSEMBLE_REVIEWER_ISOLATION: "0",
        PI_ENSEMBLE_HOST_SPAWN_DIR: slots,
        PI_AGENT_DIR: agent,
        HOME: home,
        TMPDIR: root,
        RECORD_DIR: rootRecord,
        STUB_MODE: "normal",
      },
      async () => {
        const result = await spawnSpecialist(
          { role: "code-review-specialist", prompt: "review", cwd: rootTree },
          { processGroup: true, sessionRepoRoot: rootTree },
        );
        assert.equal(result.ok, true, "a filesystem-root harness cwd does not block safe scratch");
      },
    );
  } finally {
    process.chdir(originalCwd);
  }
  const failedReapTmp = path.join(root, "failed-reap");
  mkdirSync(failedReapTmp, { recursive: true });
  const failedReapScratch = childScratchEnv("code-review-specialist", failedReapTmp)[
    CHILD_SCRATCH_ENV
  ]!;
  let removedAfterFailedReap = false;
  const reapWarnings: string[] = [];
  const originalReapWrite = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array) => {
    reapWarnings.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    await cleanupSpawn(
      failedReapTmp,
      "code-review-specialist",
      undefined,
      async () => {
        throw new Error("injected reap failure");
      },
      async (dir) => {
        removedAfterFailedReap = true;
        rmSync(dir, { recursive: true, force: true });
      },
    );
  } finally {
    process.stderr.write = originalReapWrite;
  }
  assert.equal(removedAfterFailedReap, true, "cleanup still removes scratch after a failed reap");
  assert.ok(!existsSync(failedReapScratch), "the failed-reap scratch is not preserved");
  assert.ok(reapWarnings.join("").includes(failedReapScratch));
  assert.ok(reapWarnings.join("").includes("injected reap failure"));
  rmSync(failedReapTmp, { recursive: true, force: true });

  const promptFile = path.join(root, "lifecycle-prompt.md");
  writeFileSync(promptFile, "prompt\n");
  const cleanupWarnings: string[] = [];
  const originalWrite = process.stderr.write;
  let cleanupTmp = "";
  let cleanupScratch = "";
  try {
    process.stderr.write = ((chunk: string | Uint8Array) => {
      cleanupWarnings.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    await assert.rejects(
      withSpawnTempDir(
        "code-review-specialist",
        promptFile,
        async ({ tmpDir }) => {
          cleanupTmp = tmpDir;
          cleanupScratch = childScratchEnv("code-review-specialist", tmpDir)[CHILD_SCRATCH_ENV]!;
          writeFileSync(path.join(cleanupScratch, "probe"), "probe\n");
          throw new Error("injected child failure");
        },
        async () => {
          throw new Error("injected removal failure");
        },
      ),
      /injected child failure/,
    );
  } finally {
    process.stderr.write = originalWrite;
    if (cleanupTmp !== "") rmSync(cleanupTmp, { recursive: true, force: true });
  }
  assert.ok(cleanupWarnings.join("").includes(cleanupScratch));
  assert.ok(cleanupWarnings.join("").includes("injected removal failure"));

  console.log("child scratch lifecycle (#2944): all groups passed");
} finally {
  rmSync(root, { recursive: true, force: true });
}
