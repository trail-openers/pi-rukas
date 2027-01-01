#!/usr/bin/env bun
/** Headless `ask`: one read-only explore turn with a resumable session. */

import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildCapabilities } from "../src/headless/capabilities.ts";
import { readAskSession, writeAskSession } from "../src/headless/ask-session.ts";
import { ASK_FLAGS, citedPaths, runAskVerb } from "../src/headless/ask.ts";
import type { VerbContext } from "../src/headless/verb.ts";
import { excludeToolListFor } from "../src/role-tools.ts";
import { buildChildArgs } from "../src/spawn.ts";
import type { SpawnOptions } from "../src/pi-event-shapes.ts";
import type { DispatchResult, DispatchSpec } from "../src/types.ts";
import { makeAssert, runVerb } from "./headless-verb-harness.ts";

const { assert, state } = makeAssert();
const root = await mkdtemp(path.join(os.tmpdir(), "headless-ask-"));
const repo = path.join(root, "checkout");
const sessions = path.join(root, "sessions");
await mkdir(repo);
await mkdir(sessions);
await writeFile(path.join(repo, "README.md"), "read only\n");
process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = sessions;
process.env.PI_AGENT_DIR = path.join(root, "agent-must-not-be-used");

interface Call {
  spec: DispatchSpec;
  opts: SpawnOptions;
}
const calls: Call[] = [];
let result: (call: Call) => Promise<DispatchResult> = async (call) => {
  const transcript = call.opts.transcriptPath ?? "";
  await mkdir(path.dirname(transcript), { recursive: true });
  await writeFile(transcript, "stub session\n");
  return {
    role: "explore",
    ok: true,
    text: "The implementation is in `src/example.ts`.\n\n## Cited paths\n\n- `src/example.ts`",
    toolUses: [],
    ms: 1,
    exitCode: 0,
  };
};
const child = async (spec: DispatchSpec, opts: SpawnOptions): Promise<DispatchResult> => {
  const call = { spec, opts };
  calls.push(call);
  return result(call);
};
const ask = (argv: readonly string[], ctx: VerbContext) => runAskVerb(argv, ctx, { child });

async function answerFile(text: string): Promise<string> {
  const file = path.join(sessions, `answer-${calls.length}.md`);
  await writeFile(file, text);
  return file;
}

async function treeSnapshot(): Promise<string> {
  const names = (await readdir(repo)).sort();
  return JSON.stringify(
    await Promise.all(
      names.map(async (name) => `${name}:${await readFile(path.join(repo, name), "utf8")}`),
    ),
  );
}

const before = await treeSnapshot();
await chmod(repo, 0o555);
const first = await runVerb(
  "ask",
  ["How does the example work?", "--context", "Focus on the parser", "--json"],
  repo,
  ask,
);
assert(first.violations.length === 0, `first output contract (${first.violations.join("; ")})`);
assert(first.code === 0, `first answered exits 0 (got ${first.code})`);
assert(first.doc.subcommand === "ask" && first.doc.exitCode === 0, "subcommand and exitCode");
const firstSession = first.doc.session as { id?: string; turn?: number } | undefined;
const id = firstSession?.id ?? "";
assert(/^[0-9a-f-]{36}$/.test(id) && firstSession?.turn === 1, "session id and turn 1");
assert(
  typeof first.doc.text === "string" && first.doc.text.includes("src/example.ts"),
  "Markdown answer",
);
assert(JSON.stringify(first.doc.paths) === JSON.stringify(["src/example.ts"]), "cited paths");
assert(calls.length === 1, "exactly one child turn");
assert(calls[0]?.spec.role === "explore" && calls[0]?.spec.cwd === repo, "explore over checkout");
assert(calls[0]?.spec.prompt.includes("Focus on the parser"), "context reaches child");
assert(calls[0]?.spec.prompt.includes("How does the example work?"), "question reaches child");
const transcript = calls[0]?.opts.transcriptPath ?? "";
assert(transcript.startsWith(sessions + path.sep), "transcript stays in session directory");
assert(calls[0]?.opts.tempRoot === sessions, "spawn scratch stays in session directory");
assert((await treeSnapshot()) === before, "checkout unchanged");

const childArgs = buildChildArgs(
  calls[0]?.spec.role ?? "explore",
  path.join(root, "prompt.md"),
  transcript,
  { provider: undefined, model: undefined, source: "default" },
  false,
);
const excludedIndex = childArgs.indexOf("--exclude-tools");
const excluded = excludedIndex === -1 ? "" : (childArgs[excludedIndex + 1] ?? "");
for (const tool of ["write", "edit", "multiedit"]) {
  assert(
    excludeToolListFor(calls[0]?.spec.role ?? "").includes(tool) &&
      excluded.split(",").some((x) => x === tool || x === `${tool}*`),
    `child argv excludes ${tool}`,
  );
}
assert(childArgs.includes("builtin:mcp"), "MCP/code-index surface remains available");

const second = await runVerb(
  "ask",
  ["--resume", id, "--answer", await answerFile("What about the parser's error handling?")],
  repo,
  ask,
);
assert(second.violations.length === 0, `resume output contract (${second.violations.join("; ")})`);
assert(second.code === 0, `resume exits 0 (got ${second.code})`);
const secondSession = second.doc.session as { id?: string; turn?: number };
assert(secondSession.id === id && secondSession.turn === 2, "same session, turn 2");
assert(
  calls.length === 2 && calls[1]?.opts.transcriptPath === transcript,
  "resume reuses Pi session",
);
assert(
  calls[1]?.spec.prompt.includes("How does the example work?") &&
    calls[1]?.spec.prompt.includes("The implementation is in `src/example.ts`."),
  "earlier turns reach resumed child",
);
const saved = JSON.parse(await readFile(path.join(sessions, `${id}.json`), "utf8")) as {
  turn: number;
  turns: Array<{ question: string; answer: string }>;
};
assert(saved.turn === 2 && saved.turns.length === 2, "session record carries both turns");

const missing = await runVerb(
  "ask",
  ["--resume", "00000000-0000-4000-8000-000000000000", "--answer", await answerFile("hello")],
  repo,
  ask,
);
assert(
  missing.code === 41 && missing.doc.lost === true && missing.doc.session.turn === 0,
  "missing session exits 41 with a turn",
);
assert(calls.length === 2, "missing session starts no child");

const escapedId = "11111111-1111-4111-8111-111111111111";
await writeFile(
  path.join(sessions, `${escapedId}.json`),
  JSON.stringify({
    v: 1,
    id: escapedId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    turn: 1,
    transcriptPath: path.join(root, "outside-transcript.json"),
    turns: [{ question: "old", answer: "old answer", paths: [] }],
  }),
);
const escaped = await runVerb(
  "ask",
  ["--resume", escapedId, "--answer", await answerFile("try to escape")],
  repo,
  ask,
);
assert(escaped.code === 41 && escaped.doc.lost === true, "unsafe transcript path is lost");
assert(calls.length === 2, "unsafe session starts no child");

const linkedId = "22222222-2222-4222-8222-222222222222";
const outsideTranscript = path.join(root, "outside-transcript.json");
await writeFile(outsideTranscript, "outside\n");
await symlink(outsideTranscript, path.join(sessions, `${linkedId}.child.json`));
await writeFile(
  path.join(sessions, `${linkedId}.json`),
  JSON.stringify({
    v: 1,
    id: linkedId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    turn: 1,
    transcriptPath: path.join(sessions, `${linkedId}.child.json`),
    turns: [{ question: "old", answer: "old answer", paths: [] }],
  }),
);
const linked = await runVerb(
  "ask",
  ["--resume", linkedId, "--answer", await answerFile("try a symlink")],
  repo,
  ask,
);
assert(linked.code === 41 && linked.doc.lost === true, "symlinked transcript is lost");
assert(calls.length === 2, "symlinked session starts no child");

for (const argv of [
  [],
  ["--unknown"],
  ["--resume", id],
  ["--resume", "../bad", "--answer", await answerFile("x")],
  ["--resume", id, "--answer", path.join(sessions, "missing.md")],
]) {
  const bad = await runVerb("ask", argv, repo, ask);
  assert(
    bad.code === 40 &&
      (bad.doc.failure as { reason?: string } | undefined)?.reason === "bad-arguments" &&
      (bad.doc.error as { code?: string } | undefined)?.code === "bad-arguments",
    `bad arguments [${argv.join(" ")}] exit 40 with failure`,
  );
}

result = async () => ({
  role: "explore",
  ok: false,
  text: "",
  toolUses: [],
  ms: 1,
  exitCode: 1,
});
const failed = await runVerb("ask", ["Will this fail?"], repo, ask);
assert(
  failed.code === 40 &&
    (failed.doc.failure as { reason?: string } | undefined)?.reason === "child-failed",
  "failed child exits 40 with failure",
);

result = async () => ({
  role: "explore",
  ok: true,
  text: "Answer despite a nonzero child exit",
  toolUses: [],
  ms: 1,
  exitCode: 1,
});
const nonzero = await runVerb("ask", ["Will this exit nonzero?"], repo, ask);
assert(
  nonzero.code === 40 &&
    (nonzero.doc.failure as { reason?: string } | undefined)?.reason === "child-failed",
  "a nonzero child exit is a failed ask even when the result text is present",
);

result = async () => ({
  role: "explore",
  ok: true,
  text: "Partial answer cut off by the output limit",
  toolUses: [],
  ms: 1,
  exitCode: 0,
  stopReason: "length",
});
const truncated = await runVerb("ask", ["Will this be truncated?"], repo, ask);
assert(
  truncated.code === 40 &&
    (truncated.doc.failure as { reason?: string } | undefined)?.reason === "child-failed",
  "a length-stopped child is a failed ask, not a completed answer",
);

assert(
  JSON.stringify(buildCapabilities().verbs.ask?.flags) === JSON.stringify([...ASK_FLAGS]),
  "capabilities publishes verbs.ask",
);
assert(
  JSON.stringify(
    citedPaths("No path in the prose.", repo, [
      { name: "read", arguments: { path: "src/from-tool.ts" } },
    ]),
  ) === JSON.stringify(["src/from-tool.ts"]),
  "tool-read paths are a fallback without citations",
);

const symlinkSessionId = "33333333-3333-4333-8333-333333333333";
const outsideSessionWrite = path.join(root, "outside-session-write");
await writeFile(outsideSessionWrite, "unchanged\n");
await symlink(
  outsideSessionWrite,
  path.join(sessions, `${symlinkSessionId}.json.${process.pid}.tmp`),
);
await writeAskSession(sessions, {
  v: 1,
  id: symlinkSessionId,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  turn: 0,
  transcriptPath: path.join(sessions, `${symlinkSessionId}.child.json`),
  turns: [],
});
assert(
  (await readFile(outsideSessionWrite, "utf8")) === "unchanged\n",
  "session temp files cannot follow a pre-existing symlink outside the session directory",
);

const traversalTarget = path.join(root, "escaped-session.json");
let traversalRejected = false;
try {
  await writeAskSession(sessions, {
    v: 1,
    id: "../escaped-session",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    turn: 0,
    transcriptPath: path.join(sessions, "escaped.child.json"),
    turns: [],
  });
} catch {
  traversalRejected = true;
}
assert(traversalRejected, "session ids cannot escape the session directory");
assert(
  (await readFile(traversalTarget, "utf8").catch(() => "")) === "",
  "an invalid session id writes no outside file",
);
assert(
  (await readAskSession(sessions, "../escaped-session")) === "missing",
  "an invalid session id is not read from outside the session directory",
);

await chmod(repo, 0o755);
await rm(root, { recursive: true, force: true });
process.exit(state.exit);
