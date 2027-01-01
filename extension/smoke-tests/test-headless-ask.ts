#!/usr/bin/env bun
/**
 * Headless `ask`: one read-only explore turn over the working tree, with a
 * resumable session kept beside the plan sessions. The child is stubbed; the
 * real spawn seam is checked for the explore tool exclusions and MCP roster.
 */

import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, chmod } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { buildCapabilities } from "../src/headless/capabilities.ts";
import { ASK_FLAGS, citedPaths, runAskVerb } from "../src/headless/ask.ts";
import type { VerbContext } from "../src/headless/verb.ts";
import { excludeToolListFor } from "../src/role-tools.ts";
import { UNISOLATED_CHILD_ENV } from "../src/reviewer-tree.ts";
import { buildChildArgs } from "../src/spawn.ts";
import { buildChildEnv } from "../src/spawn-child-env.ts";
import {
  firstReviewerWriteOutside,
  registerReviewerWriteGuard,
  reviewerRootsFrom,
} from "../src/write-fence-reviewer.ts";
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
let childResult: (call: Call) => Promise<DispatchResult> = async (call) => {
  await mkdir(path.dirname(call.opts.transcriptPath ?? ""), { recursive: true });
  await writeFile(call.opts.transcriptPath ?? "", "stub session\n");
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
assert(calls[0]?.spec.failOpen === true, "first: ask marks its child as unisolated");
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
const askRoots = reviewerRootsFrom(askEnv, repo);
assert(
  firstReviewerWriteOutside("tee README.md", askRoots) !== undefined,
  "first: a shell write into the checkout is refused",
);
assert(
  firstReviewerWriteOutside(`tee ${path.join(askChildTmp, "ok.txt")}`, askRoots) === undefined,
  "first: the child scratch remains writable",
);
type ToolHandler = (event: {
  toolName: string;
  input?: unknown;
}) => Promise<{ block?: boolean; reason?: string } | undefined>;
const mcpHooks: ToolHandler[] = [];
registerReviewerWriteGuard(
  {
    on: (_event: string, handler: ToolHandler) => mcpHooks.push(handler),
    getAllTools: () => [
      { name: "mcp__files__read", annotations: { readOnlyHint: true } },
      { name: "mcp__files__write", annotations: { readOnlyHint: false } },
      { name: "mcp__codebase_memory__search_code" },
    ],
  } as never,
  { env: { ...askEnv, PI_ENSEMBLE_ROLE: "explore" } as never, cwd: repo },
);
assert(mcpHooks.length === 1, "first: the ask child has the read-only tool guard");
assert(
  (await mcpHooks[0]?.({ toolName: "mcp__files__write", input: {} }))?.block === true,
  "first: a write-capable MCP tool is refused",
);
assert(
  (await mcpHooks[0]?.({ toolName: "mcp__files__read", input: {} })) === undefined,
  "first: an annotated read-only MCP tool remains available",
);
assert(
  (await mcpHooks[0]?.({ toolName: "mcp__codebase_memory__search_code", input: {} })) ===
    undefined,
  "first: the code-index read tools remain available without annotations",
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
const agents = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, "..", "..", "agents.json"), "utf8"),
) as {
  agent: { explore: { permission: Record<string, unknown> } };
};
assert(
  agents.agent.explore.permission.forge_read === "allow" &&
    agents.agent.explore.permission.write === "deny" &&
    agents.agent.explore.permission.edit === "deny" &&
    agents.agent.explore.permission.multiedit === "deny",
  "explore allows forge reads and denies file writes",
);

const second = await runVerb(
  "ask",
  ["--resume", id, "--answer", await answerFile("What about the parser's error handling?")],
  repo,
  ask,
);
assert(second.violations.length === 0, `resume: output contract (${second.violations.join("; ")})`);
assert(second.code === 0, `resume: answered exits 0 (got ${second.code})`);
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

const missing = await runVerb(
  "ask",
  ["--resume", "00000000-0000-4000-8000-000000000000", "--answer", await answerFile("hello")],
  repo,
  ask,
);
assert(missing.code === 41 && missing.doc.lost === true, "missing session exits 41");
assert(calls.length === 2, "missing session starts no child");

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
assert(calls.length === 2, "an unsafe transcript path starts no child");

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
