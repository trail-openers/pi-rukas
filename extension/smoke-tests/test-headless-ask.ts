#!/usr/bin/env bun
/** Headless `ask`: one read-only explore turn, persistent turns, and JSON results. */

import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { citedPaths, codeIndexProject, runAskVerb } from "../src/headless/ask.ts";
import { NO_TEXT_PLACEHOLDER } from "../src/lens-review-incomplete.ts";
import { collapseEvents } from "../src/spawn-collapse-events.ts";
import { codebaseMemoryProject } from "../src/reviewer-tree.ts";
import { buildChildArgs } from "../src/spawn-support.ts";
import type { DispatchResult, DispatchSpec } from "../src/types.ts";
import { makeAssert, runVerb } from "./headless-verb-harness.ts";

const { assert, state } = makeAssert();
const dir = await mkdtemp(path.join(os.tmpdir(), "headless-ask-"));
const repo = path.join(dir, "repo");
const sessions = path.join(dir, "sessions");
const outside = path.join(dir, "outside");
const outsideAgent = path.join(outside, "agent");
const outsideCache = path.join(outside, "cache");
process.env.PI_AGENT_DIR = outsideAgent;
process.env.TMPDIR = path.join(outside, "tmp");
process.env.TMP = path.join(outside, "tmp");
process.env.TEMP = path.join(outside, "tmp");
process.env.PI_ENSEMBLE_HOST_SPAWN_DIR = path.join(outside, "slots");
process.env.CBM_CACHE_DIR = outsideCache;
process.env.VIPUNE_DATABASE_PATH = path.join(outside, "vipune.db");
await mkdir(repo, { recursive: true });
await writeFile(path.join(repo, "README.md"), "# fixture\n");
process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = sessions;

const calls: Array<{ spec: DispatchSpec; opts: Record<string, unknown>; env: NodeJS.ProcessEnv }> = [];
let spawnError: Error | undefined;
let reply: DispatchResult = {
  role: "explore",
  ok: true,
  text: "See `src/example.ts` and `README.md`.",
  toolUses: [],
  ms: 1,
  exitCode: 0,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
  stopReason: "stop",
};
const spawn = async (spec: DispatchSpec, opts: Record<string, unknown>) => {
  calls.push({ spec, opts, env: { ...process.env } });
  if (spawnError) throw spawnError;
  return reply;
};
const seams = {
  spawn: spawn as never,
  codeIndex: async () => "fixture-project",
};
const ask = (argv: readonly string[], ctx: Parameters<typeof runAskVerb>[1]) =>
  runAskVerb(argv, ctx, seams);
const run = (argv: readonly string[]) => runVerb("ask", [...argv], repo, ask);
const answerFile = async (text: string) => {
  const file = path.join(dir, `answer-${calls.length}-${Math.random().toString(36).slice(2)}.md`);
  await writeFile(file, text);
  return file;
};

assert(
  JSON.stringify(citedPaths("See `src/a.ts` and README.md.")) ===
    JSON.stringify(["src/a.ts", "README.md"]),
  "plain filenames at sentence end are cited",
);
assert(
  JSON.stringify(citedPaths("README.md.bak")) === JSON.stringify(["README.md.bak"]),
  "multi-dot filenames remain whole",
);

{
  const r = await run(["How does the example work?", "--context", "fixture context", "--json"]);
  assert(r.violations.length === 0, `ask output contract (${r.violations.join("; ")})`);
  assert(r.code === 0 && r.doc.subcommand === "ask", "a successful ask exits 0");
  assert(r.doc.exitCode === 0 && r.doc.status === "answered", "answered status and exitCode");
  assert(
    typeof r.doc.text === "string" && String(r.doc.text).includes("src/example.ts"),
    "Markdown answer text",
  );
  assert(
    JSON.stringify(r.doc.paths) === JSON.stringify(["src/example.ts", "README.md"]),
    "cited paths",
  );
  const session = r.doc.session as { id?: string; turn?: number };
  assert(typeof session.id === "string" && session.turn === 1, "session id and first turn");
  assert(calls.length === 1 && calls[0]?.spec.role === "explore", "one explore child");
  assert(
    String(calls[0]?.spec.prompt).includes("How does the example work?"),
    "question reaches child",
  );
  assert(String(calls[0]?.spec.prompt).includes("fixture context"), "context reaches child");
  assert(
    String(calls[0]?.spec.prompt).includes("fixture-project"),
    "cached code index project reaches child",
  );
  assert(String(calls[0]?.spec.prompt).includes("read-only"), "child is told to stay read-only");
  assert(
    (calls[0]?.opts.writeFence as { root?: string })?.root === sessions,
    "writes are fenced to the session directory",
  );
  assert(
    ["bash", "codemode"].every((name) =>
      (calls[0]?.opts.excludeTools as readonly string[] | undefined)?.includes(name),
    ),
    "the ask child has no shell or codemode execution path",
  );
  const spawnEnv = calls[0]?.env;
  assert(
    spawnEnv?.PI_AGENT_DIR?.startsWith(sessions) === true &&
      spawnEnv.TMPDIR?.startsWith(sessions) === true &&
      spawnEnv.PI_ENSEMBLE_HOST_SPAWN_DIR?.startsWith(sessions) === true &&
      spawnEnv.VIPUNE_DATABASE_PATH?.startsWith(sessions) === true,
    "spawn artifacts are redirected into the session directory",
  );
  assert(spawnEnv?.CBM_CACHE_DIR === outsideCache, "the code index cache remains readable");
  assert(
    process.env.PI_AGENT_DIR === outsideAgent &&
      process.env.TMPDIR === path.join(outside, "tmp") &&
      process.env.PI_ENSEMBLE_HOST_SPAWN_DIR === path.join(outside, "slots") &&
      process.env.VIPUNE_DATABASE_PATH === path.join(outside, "vipune.db"),
    "the caller environment is restored after the turn",
  );
}

{
  const cache = path.join(dir, "cache");
  await mkdir(cache, { recursive: true });
  const project = codebaseMemoryProject(repo);
  await writeFile(path.join(cache, `${project}.db`), "cache");
  assert((await codeIndexProject(repo, cache)) === project, "an existing code index cache is used");
  const args = buildChildArgs(
    "explore",
    "/tmp/prompt.md",
    "/tmp/transcript.json",
    { provider: undefined, model: undefined, source: "default" },
    false,
    [],
    ["bash", "codemode"],
  );
  const excluded = args[args.indexOf("--exclude-tools") + 1] ?? "";
  assert(
    args.includes("--exclude-tools") &&
      ["write", "edit", "multiedit", "bash", "codemode"].every((name) =>
        excluded.includes(name),
      ),
    "the ask child's argv structurally excludes writes, shell and codemode",
  );
}

const first = await run(["First question"]);
const id = (first.doc.session as { id?: string }).id ?? "";
assert(first.code === 0 && id.length > 0, "first session can be resumed");

{
  const before = calls.length;
  const r = await run(["--resume", id, "--answer", await answerFile("Follow-up answer")]);
  assert(
    r.code === 0 && (r.doc.session as { id?: string; turn?: number }).id === id,
    "resume keeps session id",
  );
  assert((r.doc.session as { turn?: number }).turn === 2, "resume increments turn");
  assert(calls.length === before + 1, "resume runs exactly one child");
  const prompt = String(calls.at(-1)?.spec.prompt);
  assert(
    prompt.includes("First question") && prompt.includes("Follow-up answer"),
    "resume carries earlier turns and new input",
  );
  assert(prompt.includes("See `src/example.ts`"), "resume carries the earlier answer");
}

{
  const before = calls.length;
  const missing = "00000000-0000-4000-8000-000000000000";
  const r = await run(["--resume", missing, "--answer", await answerFile("hello")]);
  assert(
    r.code === 41 && r.doc.lost === true && r.doc.status === "lost",
    "missing session exits 41",
  );
  assert(calls.length === before, "missing session runs no child");
}

{
  const corrupt = "00000000-0000-4000-8000-000000000001";
  await writeFile(path.join(sessions, `${corrupt}.json`), "not json");
  const before = calls.length;
  const r = await run(["--resume", corrupt, "--answer", await answerFile("hello")]);
  assert(r.code === 41 && r.doc.lost === true, "corrupt session exits 41");
  assert(calls.length === before, "corrupt session runs no child");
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
    r.code === 40 && (r.doc.error as { code?: string })?.code === "bad-arguments",
    `bad arguments [${argv.join(" ")}]`,
  );
  assert(!!r.doc.failure, `bad arguments carry failure [${argv.join(" ")}]`);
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
  assert(r.code === 40 && !!r.doc.failure, "child failure exits 40 with failure");
  reply = { ...reply, ok: true, text: "ok", errorStop: undefined };
}

{
  const previous = reply;
  const stderrOnly = collapseEvents(null, null, "explore", 1, 0, "warning only");
  reply = stderrOnly;
  const r = await run(["stderr only"]);
  assert(r.code === 40 && !!r.doc.failure, "stderr without an assistant turn is a failed ask");
  reply = {
    ...stderrOnly,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
    stopReason: "stop",
  };
  const emptyAssistant = await run(["stderr with an empty assistant turn"]);
  assert(
    emptyAssistant.code === 40 && !!emptyAssistant.doc.failure,
    "stderr is not promoted to an answer after an empty assistant turn",
  );
  reply = previous;
}

{
  spawnError = new Error("spawn failed");
  const r = await run(["spawn failure"]);
  spawnError = undefined;
  assert(r.code === 40 && !!r.doc.failure, "a thrown spawn exits 40 with failure");
  assert(
    process.env.PI_AGENT_DIR === outsideAgent &&
      process.env.TMPDIR === path.join(outside, "tmp") &&
      process.env.PI_ENSEMBLE_HOST_SPAWN_DIR === path.join(outside, "slots") &&
      process.env.VIPUNE_DATABASE_PATH === path.join(outside, "vipune.db"),
    "the caller environment is restored after a thrown spawn",
  );
}

for (const placeholder of ["(no output)", NO_TEXT_PLACEHOLDER]) {
  reply = { ...reply, ok: true, text: placeholder, errorStop: undefined };
  const r = await run(["no answer"]);
  assert(r.code === 40 && !!r.doc.failure, `placeholder ${JSON.stringify(placeholder)} is a failed turn`);
}
reply = { ...reply, ok: true, text: "ok", errorStop: undefined };

{
  const files = await readFile(path.join(repo, "README.md"), "utf8");
  assert(files === "# fixture\n", "ask leaves the working tree unchanged");
}

{
  const readme = path.join(repo, "README.md");
  await chmod(readme, 0o444);
  await chmod(repo, 0o555);
  try {
    const r = await run(["read-only checkout"]);
    assert(r.code === 0, "ask answers on a read-only checkout");
    assert(
      JSON.stringify(await readdir(repo)) === JSON.stringify(["README.md"]),
      "no file is written in the checkout",
    );
    const sessionFiles = await readdir(sessions);
    assert(
      sessionFiles.every((name) => name.endsWith(".json")),
      "persistent writes stay in the session directory",
    );
  } finally {
    await chmod(repo, 0o755);
    await chmod(readme, 0o644);
  }
}

await rm(dir, { recursive: true, force: true });
process.exit(state.exit);
