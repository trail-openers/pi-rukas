#!/usr/bin/env bun
/** Offline contract tests for the headless, read-only `ask` verb. */

import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { citedPaths, runAskVerb } from "../src/headless/ask.ts";
import { NO_TEXT_PLACEHOLDER } from "../src/lens-review-incomplete.ts";
import { collapseEvents } from "../src/spawn-collapse-events.ts";
import { codebaseMemoryProject } from "../src/reviewer-tree.ts";
import { buildChildArgs } from "../src/spawn-support.ts";
import type { DispatchResult, DispatchSpec } from "../src/types.ts";
import { makeAssert, runVerb } from "./headless-verb-harness.ts";

const execFileP = promisify(execFile);
const { assert, state } = makeAssert();
const dir = await mkdtemp(path.join(os.tmpdir(), "headless-ask-"));
const repo = path.join(dir, "repo");
const sessions = path.join(dir, "sessions");
const outside = path.join(dir, "outside");
await mkdir(repo, { recursive: true });
await writeFile(path.join(repo, "README.md"), "# fixture\n");
process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = sessions;
process.env.PI_AGENT_DIR = path.join(outside, "agent");
process.env.TMPDIR = path.join(outside, "tmp");
process.env.PI_ENSEMBLE_HOST_SPAWN_DIR = path.join(outside, "slots");
process.env.VIPUNE_DATABASE_PATH = path.join(outside, "vipune.db");
process.env.CBM_CACHE_DIR = path.join(outside, "cache");

const calls: Array<{
  spec: DispatchSpec;
  opts: Record<string, unknown>;
  env: NodeJS.ProcessEnv;
}> = [];
let reply: DispatchResult = {
  role: "explore",
  ok: true,
  text: "See `src/example.ts` and README.md.",
  toolUses: [],
  ms: 1,
  exitCode: 0,
  stopReason: "stop",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    turns: 1,
  },
};
let spawnError: Error | undefined;
const spawn = async (spec: DispatchSpec, opts: Record<string, unknown>) => {
  calls.push({ spec, opts, env: { ...process.env } });
  if (spawnError) throw spawnError;
  return reply;
};
const seams = {
  spawn: spawn as never,
  codeIndex: async () => "fixture-project",
};
const run = (argv: readonly string[]) =>
  runVerb("ask", [...argv], repo, (args, ctx) => runAskVerb(args, ctx, seams));
const answerFile = async (text: string) => {
  const file = path.join(dir, `answer-${calls.length}-${Math.random().toString(36).slice(2)}.md`);
  await writeFile(file, text);
  return file;
};

assert(
  JSON.stringify(citedPaths("See `src/a.ts` and README.md.")) ===
    JSON.stringify(["src/a.ts", "README.md"]),
  "cited repo-relative paths are returned in order",
);
assert(
  JSON.stringify(citedPaths("README.md.bak")) === JSON.stringify(["README.md.bak"]),
  "multi-dot filenames remain whole",
);
assert(
  JSON.stringify(citedPaths("README.md then `src/a.ts`")) ===
    JSON.stringify(["README.md", "src/a.ts"]),
  "citations retain their textual order",
);
assert(
  JSON.stringify(citedPaths("See `src/my file.ts` and `src/a.ts`.")) ===
    JSON.stringify(["src/my file.ts", "src/a.ts"]),
  "backtick citations keep spaces without emitting path fragments",
);
{
  const started = performance.now();
  assert(citedPaths("[".repeat(80_000)).length === 0, "unmatched Markdown brackets cite nothing");
  assert(
    performance.now() - started < 1_000,
    "citation parsing is linear on unmatched Markdown brackets",
  );
}

{
  const r = await run(["How does the example work?", "--context", "fixture context", "--json"]);
  assert(r.violations.length === 0, `ask output contract (${r.violations.join("; ")})`);
  assert(
    r.code === 0 && r.doc.subcommand === "ask" && r.doc.exitCode === 0,
    "a successful ask exits 0 with its JSON document",
  );
  assert(
    r.doc.status === "answered" && String(r.doc.text).includes("src/example.ts"),
    "the Markdown answer is in text",
  );
  assert(
    JSON.stringify(r.doc.paths) === JSON.stringify(["src/example.ts", "README.md"]),
    "the cited paths are in paths",
  );
  const session = r.doc.session as { id?: string; turn?: number };
  assert(typeof session.id === "string" && session.turn === 1, "session id and first turn");
  assert(calls.length === 1 && calls[0]?.spec.role === "explore", "one explore child");
  assert(
    String(calls[0]?.spec.prompt).includes("How does the example work?"),
    "the question reaches the child",
  );
  assert(String(calls[0]?.spec.prompt).includes("fixture context"), "context reaches the child");
  assert(
    String(calls[0]?.spec.prompt).includes("Forge reads are allowed"),
    "the ask prompt permits forge reads without permitting forge writes",
  );
  assert(
    String(calls[0]?.spec.prompt).includes("fixture-project"),
    "a cached code index project reaches the child",
  );
  assert(
    (calls[0]?.opts.writeFence as { root?: string })?.root === sessions,
    "spawn writes are fenced to the session directory",
  );
  assert(
    calls[0]?.opts.excludeTools === undefined,
    "the ask child uses the explore role's structural exclusions",
  );
  const askArgs = calls[0]?.opts.extraArgs as string[] | undefined;
  for (const tool of [
    "start_plan_driver",
    "start_work_driver",
    "start_lean_driver",
    "mcp__codebase_memory__delete_project",
    "mcp__codebase_memory__index_repository",
  ]) {
    assert(
      askArgs?.some((arg) => arg.split(",").includes(tool)) === true,
      `the ask child structurally excludes ${tool}`,
    );
  }
  assert(
    calls[0]?.env.PI_AGENT_DIR?.startsWith(sessions) === true &&
      calls[0]?.env.TMPDIR?.startsWith(sessions) === true &&
      calls[0]?.env.PI_ENSEMBLE_HOST_SPAWN_DIR?.startsWith(sessions) === true &&
      calls[0]?.env.XDG_DATA_HOME?.startsWith(sessions) === true &&
      calls[0]?.env.XDG_RUNTIME_DIR?.startsWith(sessions) === true &&
      calls[0]?.env.VIPUNE_DATABASE_PATH?.startsWith(sessions) === true,
    "spawn artifacts are redirected into the session directory",
  );
  assert(
    calls[0]?.env.CBM_CACHE_DIR === path.join(outside, "cache") &&
      calls[0]?.env.HOME === process.env.HOME &&
      calls[0]?.env.PI_CODING_AGENT_DIR === process.env.PI_CODING_AGENT_DIR,
    "the code index cache and provider configuration remain readable",
  );
  assert(
    process.env.PI_AGENT_DIR === path.join(outside, "agent") &&
      process.env.TMPDIR === path.join(outside, "tmp") &&
      process.env.PI_ENSEMBLE_HOST_SPAWN_DIR === path.join(outside, "slots") &&
      process.env.VIPUNE_DATABASE_PATH === path.join(outside, "vipune.db"),
    "the caller environment is restored after the turn",
  );
}

{
  const noCache = { ...seams, codeIndex: async () => undefined };
  const r = await runVerb("ask", ["no cached index"], repo, (args, ctx) =>
    runAskVerb(args, ctx, noCache),
  );
  assert(r.code === 0, "ask works without a code-index cache");
  assert(
    calls.at(-1)?.env.CBM_CACHE_DIR?.startsWith(sessions) === true,
    "an absent cache is redirected into the session directory",
  );
}

{
  const cache = path.join(dir, "cache");
  await mkdir(cache, { recursive: true });
  const project = codebaseMemoryProject(repo);
  await writeFile(path.join(cache, `${project}.db`), "cache");
  const { codeIndexProject } = await import("../src/headless/ask.ts");
  assert((await codeIndexProject(repo, cache)) === project, "an existing code index cache is used");
  const args = buildChildArgs(
    "explore",
    "/tmp/prompt.md",
    "/tmp/transcript.json",
    { provider: undefined, model: undefined, source: "default" },
    false,
    [],
  );
  const excluded = args[args.indexOf("--exclude-tools") + 1] ?? "";
  assert(
    args.includes("--exclude-tools") &&
      ["write", "edit", "multiedit"].every((name) => excluded.includes(name)) &&
      !excluded.includes("bash") &&
      !excluded.includes("codemode"),
    "the child argv excludes writes but keeps the explore shell and codemode tools",
  );
}

const first = await run(["First question"]);
const id = (first.doc.session as { id?: string }).id ?? "";
assert(first.code === 0 && id.length > 0, "first session can be resumed");
{
  const before = calls.length;
  const r = await run(["--resume", id, "--answer", await answerFile("Follow-up answer")]);
  assert(
    r.code === 0 && (r.doc.session as { id?: string }).id === id,
    "resume keeps the session id",
  );
  assert((r.doc.session as { turn?: number }).turn === 2, "resume increments the turn");
  assert(calls.length === before + 1, "resume runs exactly one child");
  const prompt = String(calls.at(-1)?.spec.prompt);
  assert(
    prompt.includes("First question") &&
      prompt.includes("Follow-up answer") &&
      prompt.includes("See `src/example.ts`"),
    "resume carries earlier turns and new input",
  );
}
{
  const corrupt = "00000000-0000-4000-8000-000000000001";
  await writeFile(path.join(sessions, `${corrupt}.json`), "not json");
  const before = calls.length;
  const r = await run(["--resume", corrupt, "--answer", await answerFile("hello")]);
  assert(r.code === 41 && r.doc.lost === true, "a corrupt session exits 41");
  assert(calls.length === before, "a corrupt session runs no child");
}
{
  const before = calls.length;
  const missing = "00000000-0000-4000-8000-000000000000";
  const r = await run(["--resume", missing, "--answer", await answerFile("hello")]);
  assert(
    r.code === 41 && r.doc.lost === true && r.doc.status === "lost",
    "a missing session exits 41",
  );
  assert(calls.length === before, "a missing session runs no child");
}
for (const argv of [
  [],
  ["one", "two"],
  ["--resume", id],
  ["--answer", await answerFile("x")],
  ["--resume", "../bad", "--answer", await answerFile("x")],
  ["--resume", id, "--context", "not allowed"],
  ["--unknown"],
]) {
  const before = calls.length;
  const r = await run(argv);
  assert(
    r.code === 40 &&
      (r.doc.error as { code?: string })?.code === "bad-arguments" &&
      !!r.doc.failure,
    `bad arguments [${argv.join(" ")}] exit 40 with failure`,
  );
  assert(calls.length === before, "bad arguments run no child");
}
{
  reply = {
    ...reply,
    ok: false,
    text: "provider failed",
    errorStop: { reason: "error", message: "provider failed" },
  };
  const r = await run(["failure"]);
  assert(r.code === 40 && !!r.doc.failure, "a failed child exits 40 with failure");
  reply = { ...reply, ok: true, text: "ok", errorStop: undefined };
}
{
  reply = collapseEvents(null, null, "explore", 1, 0, "warning only");
  const r = await run(["stderr only"]);
  assert(r.code === 40 && !!r.doc.failure, "stderr without an assistant answer is a failure");
}
for (const placeholder of ["(no output)", NO_TEXT_PLACEHOLDER]) {
  reply = { ...reply, ok: true, text: placeholder, errorStop: undefined, textFromStderr: undefined, stopReason: "stop" };
  const r = await run(["no answer"]);
  assert(r.code === 40 && !!r.doc.failure, `placeholder ${JSON.stringify(placeholder)} is a failed turn`);
}
reply = { ...reply, ok: true, text: "ok", errorStop: undefined, textFromStderr: undefined, stopReason: "stop" };
{
  spawnError = new Error("spawn failed");
  const r = await run(["spawn failure"]);
  spawnError = undefined;
  assert(r.code === 40 && !!r.doc.failure, "a thrown spawn exits 40 with failure");
  assert(
    process.env.PI_AGENT_DIR === path.join(outside, "agent") &&
      process.env.TMPDIR === path.join(outside, "tmp"),
    "environment is restored after a thrown spawn",
  );
}
{
  assert(
    (await readFile(path.join(repo, "README.md"), "utf8")) === "# fixture\n",
    "ask leaves the working tree unchanged",
  );
  await chmod(path.join(repo, "README.md"), 0o444);
  await chmod(repo, 0o555);
  try {
    const r = await run(["read-only checkout"]);
    assert(r.code === 0, "ask answers on a read-only checkout");
    assert(
      JSON.stringify(await readdir(repo)) === JSON.stringify(["README.md"]),
      "no file is written in the checkout",
    );
    assert(
      (await readdir(sessions)).every((name) => name.endsWith(".json")),
      "persistent writes stay in the session directory",
    );
  } finally {
    await chmod(repo, 0o755);
    await chmod(path.join(repo, "README.md"), 0o644);
  }
}

{
  const defaultRepo = path.join(dir, "default-readonly");
  await execFileP("git", ["init", "-q", defaultRepo]);
  const previous = process.env.PI_ENSEMBLE_PLAN_SESSION_DIR;
  delete process.env.PI_ENSEMBLE_PLAN_SESSION_DIR;
  await chmod(path.join(defaultRepo, ".git"), 0o555);
  await chmod(defaultRepo, 0o555);
  const before = calls.length;
  try {
    const r = await runVerb("ask", ["read-only default"], defaultRepo, (args, ctx) =>
      runAskVerb(args, ctx, seams),
    );
    assert(r.code === 0, "ask answers without an override on a read-only checkout");
    assert(calls.length === before + 1, "the default read-only turn reaches the explore child");
    assert(
      !(await readdir(path.join(defaultRepo, ".git"))).includes("pi-plan-sessions"),
      "the fallback session directory is outside the checkout",
    );
    const session = r.doc.session as { id?: string; turn?: number };
    const resumed = await runVerb(
      "ask",
      ["--resume", session.id ?? "", "--answer", await answerFile("follow-up")],
      defaultRepo,
      (args, ctx) => runAskVerb(args, ctx, seams),
    );
    assert(
      resumed.code === 0 && (resumed.doc.session as { turn?: number }).turn === 2,
      "a default-location session resumes on the read-only checkout",
    );
  } finally {
    if (previous === undefined) delete process.env.PI_ENSEMBLE_PLAN_SESSION_DIR;
    else process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = previous;
    await chmod(path.join(defaultRepo, ".git"), 0o755).catch(() => {});
    await chmod(defaultRepo, 0o755).catch(() => {});
  }
}

{
  const main = path.join(dir, "main");
  const worktree = path.join(dir, "worktree");
  const cache = path.join(dir, "worktree-cache");
  await mkdir(main, { recursive: true });
  await mkdir(cache, { recursive: true });
  await execFileP("git", ["init", "-q", main]);
  await execFileP("git", [
    "-C",
    main,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.com",
    "commit",
    "--allow-empty",
    "-m",
    "fixture",
  ]);
  await execFileP("git", ["-C", main, "worktree", "add", "-q", "--detach", worktree]);
  const mainProject = codebaseMemoryProject(main);
  await writeFile(path.join(cache, `${mainProject}.db`), "cache");
  const { codeIndexProject } = await import("../src/headless/ask.ts");
  assert(
    (await codeIndexProject(worktree, cache)) === undefined,
    "a linked worktree never uses the main checkout's code index",
  );
}

await rm(dir, { recursive: true, force: true });
process.exit(state.exit);
