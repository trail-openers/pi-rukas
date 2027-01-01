#!/usr/bin/env bun
/** Headless ask: one read-only explore turn and a resumable session. */

import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ASK_FLAGS, citedPaths, runAskVerb } from "../src/headless/ask.ts";
import { buildCapabilities } from "../src/headless/capabilities.ts";
import type { VerbContext } from "../src/headless/verb.ts";
import { codebaseMemoryProject, UNISOLATED_CHILD_ENV } from "../src/reviewer-tree.ts";
import { excludeToolListFor } from "../src/role-tools.ts";
import { buildChildArgs } from "../src/spawn.ts";
import { buildChildEnv } from "../src/spawn-child-env.ts";
import type { SpawnOptions } from "../src/pi-event-shapes.ts";
import type { DispatchResult, DispatchSpec } from "../src/types.ts";
import { firstReviewerWriteOutside, reviewerRootsFrom } from "../src/write-fence-reviewer.ts";
import { makeAssert, runVerb } from "./headless-verb-harness.ts";

const { assert, state } = makeAssert();
const root = await mkdtemp(path.join(os.tmpdir(), "headless-ask-"));
const repo = path.join(root, "checkout");
const sessions = path.join(root, "sessions");
await mkdir(repo);
await mkdir(sessions);
await writeFile(path.join(repo, "README.md"), "read only\n");
process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = sessions;

interface Call {
  spec: DispatchSpec;
  opts: SpawnOptions;
}
const calls: Call[] = [];
let childResult: (call: Call) => Promise<DispatchResult> = async (call) => {
  await mkdir(path.dirname(call.opts.transcriptPath ?? ""), { recursive: true });
  await writeFile(call.opts.transcriptPath ?? "", "stub session\n");
  return {
    role: "explore",
    ok: true,
    text: "The implementation is in `src/example.ts`.\n\n## Cited paths\n\n- `src/example.ts`",
    answerFromAssistant: true,
    toolUses: [],
    ms: 1,
    exitCode: 0,
  };
};
const child = async (spec: DispatchSpec, opts: SpawnOptions): Promise<DispatchResult> => {
  const call = { spec, opts };
  calls.push(call);
  if (calls.length === 3) {
    assert(calls[2]?.opts.transcriptPath !== transcript, "recovery uses a fresh transcript");
    assert(
      (await readFile(call.opts.transcriptPath ?? "", "utf8").catch(() => "")) === "",
      "a pending transcript is not replayed",
    );
  }
  return childResult(call);
};
const ask = (argv: readonly string[], ctx: VerbContext) => runAskVerb(argv, ctx, { child });

async function answerFile(text: string): Promise<string> {
  const file = path.join(sessions, `answer-${calls.length}.md`);
  await writeFile(file, text);
  return file;
}

async function treeSnapshot(): Promise<string> {
  const names = (await readdir(repo)).sort();
  const contents = await Promise.all(
    names.map(async (name) => `${name}:${await readFile(path.join(repo, name), "utf8")}`),
  );
  return JSON.stringify(contents);
}

const before = await treeSnapshot();
await chmod(repo, 0o555);
const first = await runVerb(
  "ask",
  ["How does the example work?", "--context", "Focus on the parser", "--json"],
  repo,
  ask,
);
assert(first.violations.length === 0, `first: output contract (${first.violations.join("; ")})`);
assert(first.code === 0, `first: answered exits 0 (got ${first.code})`);
assert(first.doc.subcommand === "ask" && first.doc.exitCode === 0, "first: subcommand and exitCode");
const firstSession = first.doc.session as { id?: string; turn?: number } | undefined;
const id = firstSession?.id ?? "";
assert(/^[0-9a-f-]{36}$/.test(id) && firstSession?.turn === 1, "first: session id and turn 1");
assert(
  typeof first.doc.text === "string" && first.doc.text.includes("src/example.ts"),
  "first: Markdown answer text",
);
assert(
  JSON.stringify(first.doc.paths) === JSON.stringify(["src/example.ts"]),
  "first: cited paths are projected",
);
assert(calls.length === 1, "first: exactly one child turn");
assert(
  calls[0]?.spec.role === "explore" && calls[0]?.spec.cwd === repo,
  "first: the child explores the working tree",
);
assert(
  calls[0]?.spec.prompt.includes("Focus on the parser") &&
    calls[0]?.spec.prompt.includes("How does the example work?"),
  "first: question and context reach the child",
);
assert(calls[0]?.spec.failOpen === true, "first: ask marks its child as read-only");
assert(
  calls[0]?.spec.prompt.includes(codebaseMemoryProject(repo)),
  "first: the prompt names the checkout's code-index project",
);
const askChildTmp = path.join(sessions, "ask-child-tmp");
await mkdir(askChildTmp);
const askEnv = buildChildEnv(
  "explore",
  {
    subagentGuardEnabled: false,
    trustChild: false,
    forge: { keepsLogin: false },
    ready: Promise.resolve(),
    stopForgeBroker: () => undefined,
  } as never,
  undefined,
  askChildTmp,
  calls[0]?.spec.failOpen,
);
assert(askEnv[UNISOLATED_CHILD_ENV] === "1", "first: the spawn env carries the narrowing marker");
assert(
  askEnv.PI_CODING_AGENT_SESSION_DIR === askChildTmp,
  "first: Pi session writes stay in the child scratch",
);
const askRoots = reviewerRootsFrom(askEnv, repo);
assert(
  firstReviewerWriteOutside("tee README.md", askRoots) !== undefined,
  "first: a shell write into the checkout is refused",
);
assert(
  firstReviewerWriteOutside(`tee ${path.join(askChildTmp, "ok.txt")}`, askRoots) === undefined,
  "first: the child scratch remains writable",
);
const transcript = calls[0]?.opts.transcriptPath ?? "";
assert(
  transcript.startsWith(sessions + path.sep) && calls[0]?.opts.tempRoot === sessions,
  "first: the child session and temporary files stay inside the session directory",
);
assert((await treeSnapshot()) === before, "first: the checkout is unchanged");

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
    `child argv structurally excludes ${tool}`,
  );
}
assert(childArgs.includes("builtin:mcp"), "child keeps the MCP/code-index tool surface");

await writeFile(transcript, "stale transcript from an earlier turn\n");
const second = await runVerb(
  "ask",
  ["--resume", id, "--answer", await answerFile("What about the parser's error handling?")],
  repo,
  ask,
);
assert(second.violations.length === 0, `resume: output contract (${second.violations.join("; ")})`);
assert(second.code === 0, `resume: answered exits 0 (got ${second.code}: ${JSON.stringify(second.doc)})`);
const secondSession = second.doc.session as { id?: string; turn?: number };
assert(
  secondSession.id === id && secondSession.turn === 2,
  "resume: same session, turn 2",
);
assert(calls.length === 2 && calls[1]?.opts.transcriptPath === transcript, "resume: resumes the child session");
assert(
  calls[1]?.spec.prompt.includes("How does the example work?") &&
    calls[1]?.spec.prompt.includes("The implementation is in `src/example.ts`."),
  "resume: the earlier question and answer reach the child",
);
const saved = JSON.parse(
  await readFile(path.join(sessions, `${id}.json`), "utf8"),
) as { turn: number; turns: Array<{ question: string; answer: string }> };
assert(
  saved.turn === 2 && saved.turns.length === 2 &&
    saved.turns[0]?.question === "How does the example work?" &&
    saved.turns[1]?.question.includes("error handling"),
  "resume: earlier turns remain in the session record",
);

// Simulate a crash after the child wrote its transcript but before the JSON
// commit. The pending marker must make the next turn start from the record.
const pendingRecordPath = path.join(sessions, `${id}.json`);
const pendingRecord = JSON.parse(await readFile(pendingRecordPath, "utf8")) as Record<string, unknown>;
pendingRecord.pending = { transcriptPath: transcript, turn: 3 };
await writeFile(pendingRecordPath, JSON.stringify(pendingRecord));
await writeFile(transcript, "uncommitted transcript\n");
const recovered = await runVerb(
  "ask",
  ["--resume", id, "--answer", await answerFile("Continue after the interrupted turn")],
  repo,
  ask,
);
assert(recovered.code === 0, `recovery answers from the committed record (${JSON.stringify(recovered.doc)})`);
assert(calls.length === 3, "recovery starts one child");
assert(
  (recovered.doc.session as { turn?: number } | undefined)?.turn === 3,
  "recovery commits turn 3 without losing earlier turns",
);
assert(
  calls[2]?.spec.prompt.includes("The implementation is in `src/example.ts`.") &&
    calls[2]?.spec.prompt.includes("error handling"),
  "recovery carries the committed history into the fresh child",
);

const missing = await runVerb(
  "ask",
  ["--resume", "00000000-0000-4000-8000-000000000000", "--answer", await answerFile("hello")],
  repo,
  ask,
);
assert(
  missing.code === 41 &&
    missing.doc.lost === true &&
    (missing.doc.session as { turn?: number } | undefined)?.turn === 0,
  "missing session exits 41 with turn 0",
);
assert(calls.length === 3, "missing session starts no child");

const escapedId = "11111111-1111-4111-8111-111111111111";
const escapedAnswer = path.join(sessions, "escaped-answer.md");
await writeFile(escapedAnswer, "try to escape");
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
  ["--resume", escapedId, "--answer", escapedAnswer],
  repo,
  ask,
);
assert(
  escaped.code === 41 && escaped.doc.lost === true,
  "a session transcript outside the session directory is lost, not followed",
);
assert(calls.length === 3, "an unsafe transcript path starts no child");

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

childResult = async () => ({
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

childResult = async () => ({
  role: "explore",
  ok: true,
  text: "Answer despite a nonzero child exit",
  answerFromAssistant: true,
  toolUses: [],
  ms: 1,
  exitCode: 1,
});
const nonzero = await runVerb("ask", ["Will this exit nonzero?"], repo, ask);
assert(
  nonzero.code === 40 &&
    (nonzero.doc.failure as { reason?: string } | undefined)?.reason === "child-failed",
  "a nonzero child exit is a failed ask even when text is present",
);
childResult = async () => ({
  role: "explore",
  ok: true,
  text: "Partial answer",
  answerFromAssistant: true,
  toolUses: [],
  ms: 1,
  exitCode: 0,
  stopReason: "length",
});
const truncated = await runVerb("ask", ["Will this be truncated?"], repo, ask);
assert(
  truncated.code === 40 &&
    (truncated.doc.failure as { reason?: string } | undefined)?.reason === "child-failed",
  "a length-stopped child is not a completed answer",
);

childResult = async () => ({
  role: "explore",
  ok: true,
  text: "(thinking content only - no text output)",
  answerFromAssistant: false,
  thinkingOnly: true,
  toolUses: [],
  ms: 1,
  exitCode: 0,
});
const thinkingOnly = await runVerb("ask", ["Will this only think?"], repo, ask);
assert(
  thinkingOnly.code === 40 &&
    (thinkingOnly.doc.failure as { reason?: string } | undefined)?.reason === "child-failed",
  "thinking-only output is not an answer",
);

childResult = async () => ({
  role: "explore",
  ok: true,
  text: "child stderr, not an assistant answer",
  answerFromAssistant: false,
  toolUses: [],
  ms: 1,
  exitCode: 0,
});
const stderrOnly = await runVerb("ask", ["Will this only write stderr?"], repo, ask);
assert(
  stderrOnly.code === 40 &&
    (stderrOnly.doc.failure as { reason?: string } | undefined)?.reason === "child-failed",
  "stderr fallback is not an answer",
);

childResult = async () => ({
  role: "explore",
  ok: true,
  text: "Synthetic text without answer provenance",
  toolUses: [],
  ms: 1,
  exitCode: 0,
});
const unproven = await runVerb("ask", ["Will this lack provenance?"], repo, ask);
assert(
  unproven.code === 40 &&
    (unproven.doc.failure as { reason?: string } | undefined)?.reason === "child-failed",
  "text without assistant provenance is not an answer",
);

assert(
  JSON.stringify(buildCapabilities().verbs.ask?.flags) === JSON.stringify([...ASK_FLAGS]),
  "capabilities publishes verbs.ask and its live flags",
);
assert(
  JSON.stringify(
    citedPaths("No path in the prose.", repo, [
      { name: "read", arguments: { path: "src/from-tool.ts" } },
    ]),
  ) === JSON.stringify(["src/from-tool.ts"]),
  "tool-read paths are a fallback when the answer has no citations",
);

await chmod(repo, 0o755);
await rm(root, { recursive: true, force: true });
process.exit(state.exit);
