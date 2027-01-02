#!/usr/bin/env bun
/**
 * `work-lean --merge allowed|never` and `PI_ENSEMBLE_LEAN_MERGE`: what the verb parses, hands the run and
 * refuses, and that no child of a run inherits or can repeat the grant (#2676). The verb function is
 * called in process; no CLI and no engine is started.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { forgeReadChildEnv } from "../src/child-forge-env.ts";
import { runWorkLeanVerb } from "../src/headless/work-lean.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { LeanLockError } from "../src/lean/lock.ts";
import { createRun } from "../src/lean/state.ts";

const { assert, failures } = makeAssert();
const ENV = "PI_ENSEMBLE_LEAN_MERGE";
const MARK = "PI_ENSEMBLE_LEAN_RUN";
const CLEAN = [ENV, MARK, "PI_ENSEMBLE_ROLE", "PI_ENSEMBLE_SUBAGENT_MODE"];

async function verb(argv: string[], env: Record<string, string> = {}, kept?: "allowed" | "never", held = false) {
  const before = Object.fromEntries(CLEAN.map((k) => [k, process.env[k]]));
  for (const k of CLEAN) delete process.env[k];
  Object.assign(process.env, env);
  const calls: Record<string, unknown>[] = [];
  const said: string[] = [];
  let childEnv = "";
  try {
    const ctx = { repoRoot: "/nonexistent", host: { sendUserMessage: (t: string) => void said.push(t) } } as never;
    const out = await runWorkLeanVerb(argv, ctx, async (_root, _issue, opts) => {
      calls.push({ ...opts });
      childEnv = (await execp("env", { argv: [] })).stdout;
      if (held) throw new LeanLockError("run already in progress (x) for issue 7");
      const run = createRun({ issue: 7, version: "t", models: {}, baseSha: "", branch: "", callerMerge: kept });
      const done = { ...run, state: "handed-back" as const, result: { code: 10, reason: "done" } };
      return { summary: "done", result: { run: done, code: 10, state: "handed-back" as const } };
    });
    return { out, calls, said: said.join("\n"), childEnv, markLeft: process.env[MARK] };
  } finally {
    for (const [k, v] of Object.entries(before))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
}

// ── what is parsed ─────────────────────────────────────────────────────────
for (const [argv, env, want] of [
  [["7"], {}, undefined],
  [["7", "--merge", "allowed"], {}, "allowed"],
  [["--merge", "never", "7"], {}, "never"],
  [["7"], { [ENV]: "allowed" }, "allowed"],
  [["7"], { [ENV]: "never" }, "never"],
  [["7", "--merge", "allowed"], { [ENV]: "never" }, "never"],
  [["7", "--merge", "never"], { [ENV]: "allowed" }, "never"],
] as [string[], Record<string, string>, string | undefined][]) {
  const label = `${argv.join(" ")} ${JSON.stringify(env)}`;
  const { out, calls, childEnv, markLeft } = await verb(argv, env);
  assert(
    out.exitCode === 10 && calls.length === 1 && calls[0]?.callerMerge === want,
    `${label}: the run is told ${String(want)} (${out.exitCode} ${JSON.stringify(calls)})`,
  );
  assert(!childEnv.includes(ENV), `${label}: absent from what a command of the run inherits`);
  assert(childEnv.includes(`${MARK}=1`), `${label}: a command of the run is marked as one`);
  assert(markLeft === undefined, `${label}: the mark ends with the run`);
}

// ── usage errors, before anything runs ─────────────────────────────────────
for (const [argv, env] of [
  [["7", "--merge", "yes"], {}],
  [["7", "--merge", "Allowed"], {}],
  [["7", "--merge", ""], {}],
  [["7", "--merge"], {}],
  [["--merge", "7"], {}],
  [["7", "--merge=allowed"], {}],
  [["7", "--merge", "never", "--merge", "allowed"], {}],
  [["7"], { [ENV]: "1" }],
  [["7"], { [ENV]: "" }],
  [["7", "--merge", "allowed"], { [ENV]: "1" }],
  // A child of a run, however it was told.
  [["7", "--merge", "allowed"], { [MARK]: "1" }],
  [["7"], { [ENV]: "allowed", [MARK]: "1" }],
  [["7", "--merge", "allowed"], { PI_ENSEMBLE_ROLE: "developer" }],
  [["7", "--merge", "allowed"], { PI_ENSEMBLE_SUBAGENT_MODE: "1" }],
] as [string[], Record<string, string>][]) {
  const { out, calls } = await verb(argv, env);
  const code = (out.doc.error as { code?: string } | undefined)?.code;
  assert(
    out.exitCode === 40 && code === "bad-arguments" && calls.length === 0,
    `${argv.join(" ")} ${JSON.stringify(env)}: exit 40 and nothing ran (${out.exitCode} ${String(code)} ${calls.length})`,
  );
}
for (const argv of [["7"], ["7", "--merge", "never"]]) {
  const { out } = await verb(argv, { [MARK]: "1" });
  assert(out.exitCode === 10, `${argv.join(" ")} inside a run: no grant, so it is not refused`);
}

// ── a word this call could not act on is said, not dropped ─────────────────
for (const [word, kept, want] of [
  ["never", "allowed", /had already ended.*--merge never changed nothing.*allowed/],
  ["never", undefined, /had already ended.*--merge never changed nothing.*not stated/],
  ["allowed", "never", /keeps its stored --merge \(never\)/],
  ["allowed", undefined, /keeps its stored --merge \(not stated\)/],
] as ["allowed" | "never", "allowed" | "never" | undefined, RegExp][]) {
  const { said } = await verb(["7", "--merge", word], {}, kept);
  assert(want.test(said), `--merge ${word} over a run that kept ${String(kept)}: the host is told (${said})`);
}
for (const [argv, told] of [
  [["7", "--merge", "never"], true],
  [["7", "--merge", "allowed"], false],
  [["7"], false],
] as [string[], boolean][]) {
  const { out, said } = await verb(argv, {}, undefined, true);
  const message = (out.doc.error as { message?: string } | undefined)?.message ?? "";
  const re = /--merge never did not reach the run in progress.*stop that run/;
  assert(
    out.exitCode === 40 && re.test(message) === told && re.test(said) === told && /in progress \(x\)/.test(message),
    `${argv.join(" ")} while another process holds the run: exit 40, told ${String(told)} (${message})`,
  );
}

// ── every model child, whichever session spawns it ─────────────────────────
for (const role of ["developer", "ops", "explore"]) {
  const env = forgeReadChildEnv({ PATH: "/bin", [ENV]: "allowed" }, role, undefined, "/nonexistent");
  assert(!(ENV in env) && env.PATH === "/bin", `${role}: the child's env does not carry ${ENV}`);
}

// ── nobody but the verb, the record and the landing reads it ───────────────
{
  const src = path.join(import.meta.dirname, "..", "src");
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));
  const naming = files.filter((f) => /callerMerge\b/.test(readFileSync(path.join(src, f), "utf8"))).sort();
  const allowed = [
    "headless/work-lean-fields.ts",
    "headless/work-lean-pr.ts",
    "headless/work-lean-result.ts",
    "headless/work-lean.ts",
    "lean-caller-merge.ts",
    "lean-direct-certificate-read.ts",
    "lean-direct-land.ts",
    "lean-direct-proof-review-prepare.ts",
    "lean-land-grant.ts",
    "lean/command.ts",
    "lean/engine.ts",
    "lean/land.ts",
    "lean/run-opts.ts",
    "lean/state.ts",
  ];
  assert(naming.join() === allowed.join(), `no prompt builder and no tool names it (${naming.join()})`);
}

process.exit(failures());
