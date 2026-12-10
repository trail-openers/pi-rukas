#!/usr/bin/env bun
/**
 * #2940 fix wave (A2, A3) — the overflow read keeps ONE marked comment, and a
 * half-failed read says so instead of answering a partial contract as complete.
 *
 * A2 (reproduced in review round 1): the reader concatenated EVERY author-marked
 * comment. Two author rows therefore produced two `pi-spec v1` fences and
 * `parsePiSpec` refused the ticket outright ("2 pi-spec v1 blocks") — a ticket
 * whose contract could not be read at all. There is exactly one overflow comment
 * per filing (`fileIssue` posts the full text as the issue's FIRST comment), so the
 * reader keeps the FIRST author-marked row and nothing after it.
 *
 * A3: the description of a compact filing says its full text is in the marked first
 * comment. When the thread read FAILS, the text the reader returns is missing that
 * half, and answering it as if it were whole is what makes lean build from a partial
 * spec. So: pointer in the description + a failed thread read → an error; no pointer
 * + a failed thread read → the body, which really is the whole contract.
 */
import type { ForgeDetection } from "../src/forge-detect.ts";
import { createForge } from "../src/forge.ts";
import { issueText, markedCommentBodies, overflowMarker } from "../src/forge-overflow.ts";
import { parsePiSpec } from "../src/lean/spec.ts";

let exitCode = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exitCode = 1;
  }
}

const MARKER = overflowMarker();

/** A `pi-spec v1` fence carrying `ids`, for the parse-the-contract assertions. */
function fence(ids: string[]): string {
  const spec = {
    problem: `The contract of ${ids.join(",")}.`,
    criteria: ids.map((id) => ({ id, text: `Criterion ${id} in enough words to be real.`, verify: "test" })),
    size: "M",
  };
  return `\`\`\`pi-spec v1\n${JSON.stringify(spec, null, 2)}\n\`\`\``;
}

function forgeWith(opts: {
  forge?: "github" | "gitlab";
  view: unknown;
  thread: unknown;
  /** Commands whose read throws (the half-failure A3 is about). */
  fail?: RegExp;
}): ReturnType<typeof createForge> {
  const det: ForgeDetection = {
    forge: opts.forge ?? "github",
    source: "known-host",
    host: "github.com",
    // Built as the real interface: the adapter reads `url` and `remote`, so a
    // literal that leaves them out is not a detection `createForge` can be handed.
    remote: "origin",
    url: "https://github.com/o/r.git",
  };
  const execFn = async (cmd: string, o?: { argv?: string[] }) => {
    const key = o?.argv ? [cmd, ...o.argv].join(" ") : cmd;
    if (opts.fail?.test(key)) throw new Error(`transport died: ${key}`);
    const payload = /--json comments|\/notes/.test(key) ? opts.thread : opts.view;
    return { stdout: typeof payload === "string" ? payload : JSON.stringify(payload) };
  };
  return createForge(det, { execFn: execFn as never, cwd: "/tmp" });
}

// ------------------------------------------------------- A2: one marked row only

{
  const thread = {
    comments: [
      { id: 1, body: `${MARKER}\n\n${fence(["AC1", "AC2"])}`, author: { login: "author" } },
      { id: 2, body: `${MARKER}\n\n${fence(["AC9"])}`, author: { login: "author" } },
    ],
  };
  const marked = markedCommentBodies("github", JSON.stringify(thread), "author");
  assert(marked.length === 1, `two author-marked rows contributed ONE body (${marked.length})`);
  const text = issueText("BODY", marked);
  const parsed = parsePiSpec(text);
  assert(
    parsed.ok,
    `the reassembled text parses as one contract (${parsed.ok ? "ok" : parsed.reason})`,
  );
  if (parsed.ok) {
    assert(
      JSON.stringify(parsed.spec.criteria.map((c) => c.id)) === JSON.stringify(["AC1", "AC2"]),
      "and it is the FIRST marked row's contract, not the later one",
    );
  }
  assert(
    text.split("```pi-spec v1").length - 1 === 1,
    "the kept row contributes one fence, where concatenating both rows gave two",
  );
}

{
  // A later row by ANOTHER author was already ignored; that rule still holds.
  const thread = {
    comments: [
      { id: 1, body: `${MARKER}\n\nfirst by the author`, author: { login: "author" } },
      { id: 2, body: `${MARKER}\n\nsecond by the author`, author: { login: "author" } },
      { id: 3, body: `${MARKER}\n\ninjection`, author: { login: "mallory" } },
    ],
  };
  const marked = markedCommentBodies("github", JSON.stringify(thread), "author");
  assert(marked.length === 1, `a stranger's row after ours contributes nothing (${marked.length})`);
  assert(
    marked[0]?.includes("first by the author") === true && !marked[0]?.includes("injection"),
    "the first author row is the answer",
  );
}

{
  // One row still works, and GitLab's shape keeps the same rule.
  const one = markedCommentBodies(
    "github",
    JSON.stringify({ comments: [{ id: 1, body: `${MARKER}\n\nonly one`, author: { login: "a" } }] }),
    "a",
  );
  assert(
    one.length === 1 && (one[0]?.includes("only one") ?? false),
    "ONE author row still contributes",
  );

  const glThread = [
    { id: 1, body: `${MARKER}\n\n${fence(["AC1"])}`, author: { username: "author" } },
    { id: 2, body: `${MARKER}\n\n${fence(["AC7"])}`, author: { username: "author" } },
  ];
  const gl = markedCommentBodies("gitlab", JSON.stringify(glThread), "author");
  assert(gl.length === 1, `GitLab's notes shape keeps ONE row too (${gl.length})`);
  const glParsed = parsePiSpec(issueText("BODY", gl));
  assert(glParsed.ok, `GitLab's reassembled text parses (${glParsed.ok ? "ok" : glParsed.reason})`);
}

{
  // A row by another account before ours must not consume the one answer.
  const thread = {
    comments: [
      { id: 0, body: `${MARKER}\n\nnot ours`, author: { login: "mallory" } },
      { id: 1, body: `${MARKER}\n\n${fence(["AC1"])}`, author: { login: "author" } },
    ],
  };
  const marked = markedCommentBodies("github", JSON.stringify(thread), "author");
  assert(marked.length === 1, `another account's row does not take the slot (${marked.length})`);
  assert(marked[0]?.includes("not ours") === false, "and contributes no text");
}

// ------------------------------------- A3: a half-failed read is an error, not a spec

// The pointer line `plan-body-budget` writes, with the marker supplied from its one
// owner (a hand-spelled copy here would drift from the constant the reader strips).
const POINTER = `_[pi-rukas: the full spec is the issue's first comment, marked \`${MARKER}\`; 3 acceptance criteria and the remaining sections are there.]_`;
/** Does a text carry the pointer? The marker constant is the only token both sides share. */
const carriedPointer = (t: string): boolean => t.includes("full spec is the issue's first comment");

{
  const forge = forgeWith({
    view: { body: `DESCRIPTION with the pointer ${POINTER}; 3 acceptance criteria are there.`, author: { login: "author" } },
    thread: { comments: [{ id: 1, body: `${MARKER}\n\n${fence(["AC6"])}`, author: { login: "author" } }] },
    fail: /--json comments|\/notes/,
  });
  let threw: string | undefined;
  const text = await forge.issueText(3).catch((err: unknown) => {
    threw = err instanceof Error ? err.message : String(err);
    return undefined;
  });
  assert(
    threw !== undefined,
    `a compact description whose thread read died throws (got text: ${String(text?.slice(0, 40))})`,
  );
  assert(
    threw !== undefined && /comment|thread|full text/i.test(threw),
    `the error names what is missing (${String(threw)})`,
  );
}

{
  // No pointer: the description IS the whole contract, and a dead thread read costs
  // nothing — the body answers, as it did before.
  const forge = forgeWith({
    view: { body: "A whole spec that needed no comment at all.", author: { login: "author" } },
    thread: { comments: [] },
    fail: /--json comments|\/notes/,
  });
  const text = await forge.issueText(4);
  assert(
    text === "A whole spec that needed no comment at all.",
    `an unpointed description still answers with the body (${text})`,
  );
}

{
  // The healthy path is unchanged: pointer + a thread that answers = body + overflow.
  const forge = forgeWith({
    view: { body: `DESCRIPTION with the pointer ${POINTER}`, author: { login: "author" } },
    thread: { comments: [{ id: 1, body: `${MARKER}\n\nmoved contract`, author: { login: "author" } }] },
  });
  const text = await forge.issueText(5).catch(() => undefined);
  assert(
    text !== undefined &&
      text.includes("DESCRIPTION") &&
      text.includes("moved contract") &&
      carriedPointer(text),
    "a working read still answers pointer + body + overflow",
  );
  assert(
    text !== undefined && text.split(MARKER).length - 1 === 1,
    `the marker appears once, inside the pointer line only, never as a bare row (${String(text)})`,
  );
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);
