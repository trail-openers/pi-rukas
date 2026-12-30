#!/usr/bin/env bun
/**
 * #2990 — the overflow comment must not carry a SECOND live `pi-spec v1` block.
 *
 * A compacted filing keeps the contract block in the description and moves the full
 * drafted text to the issue's first comment. When that comment carried its own
 * `pi-spec v1` opener, lean counted TWO blocks over body + comments and refused the
 * ticket as not-ready ("2 pi-spec v1 blocks, expected at most 1"), so every compacted
 * ticket needed a hand edit. The writer now renames the opener's INFO STRING and
 * nothing else, so the comment reads as prose while the body's block stays the one
 * contract in front of the counter.
 *
 * Rows drive a real compacted filing through `fileIssue` with a recording forge, so
 * what is asserted are the bytes a real comment received, and the lean counter over
 * exactly the text lean's read answers (`issueText(body, [comment])`).
 */
import { parsePiSpec } from "../src/lean/spec.ts";
import { leanIssueSection } from "../src/lean/issue-prose.ts";
import { fileIssue } from "../src/plan-filing.ts";
import {
  DEFAULT_PLAN_BODY_BYTES,
  overflowSpecText,
  utf8Bytes,
} from "../src/plan-body-budget.ts";
import {
  hasOverflowMarker,
  issueText,
  overflowMarker,
  withoutMarkerLine,
} from "../src/forge-overflow.ts";
import { PI_SPEC_OVERFLOW_INFO, renderPiSpecSection } from "../src/plan-pi-spec.ts";
import { opensFenceWith } from "../src/plan-pi-spec-fences.ts";
import type { Forge } from "../src/forge.ts";
import {
  type PiSpec,
  SPEC_INFO,
  hasSurvivingSpecShapedFence,
  parsePiSpec,
} from "../src/lean/spec.ts";

let exitCode = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exitCode = 1;
  }
}

const MARKER = overflowMarker();

/** Every line of `text` that OPENS a live `pi-spec v1` fence. */
function liveSpecOpeners(text: string): string[] {
  return text.split("\n").filter((l) => opensFenceWith(l, SPEC_INFO));
}

/** The label the overflow fence must carry: inert to both the counter and the prose seat. */
assert(
  PI_SPEC_OVERFLOW_INFO === "text",
  `the overflow label is the plain text label (got ${PI_SPEC_OVERFLOW_INFO})`,
);
assert(
  PI_SPEC_OVERFLOW_INFO !== SPEC_INFO && !PI_SPEC_OVERFLOW_INFO.startsWith(`${SPEC_INFO} `),
  "the label is neither the spec info nor the spec-info-plus-space shape the prose seat refuses",
);
// The label is inert under EVERY reader that decides readiness, not just the two
// predicates above. `text` is not the spec info and does not open a spec-shaped fence,
// so the counter sees no block in a fence opened with it and the prose seat keeps its
// text. Red on `pi-spec v1 x` (spec-info plus a space: the seat blanks the section) and
// on `pi-spec v1` (the counter counts a second block). The same check against the
// counter's own module lives in `test-lean-spec.ts`, beside the counter.
{
  const inert = "```" + PI_SPEC_OVERFLOW_INFO;
  const shaped = `${inert}\n{"problem":"p","criteria":[],"size":"S"}\n\`\`\``;
  const noBlock = parsePiSpec(shaped);
  assert(
    !noBlock.ok && noBlock.reason === "no pi-spec v1 block",
    `parsePiSpec counts zero blocks for a fence opened with the overflow label (${noBlock.ok ? "counted one!" : noBlock.reason})`,
  );
  assert(
    !hasSurvivingSpecShapedFence(shaped),
    "the overflow label does not leave a spec-shaped fence standing",
  );
  assert(
    leanIssueSection(shaped) !== "",
    "the prose seat keeps its section for a fence opened with the overflow label",
  );
}

/** A drafted body over the budget: the block, the scope, N criteria, and filler. */
function draftedBody(criteria: number, fillerBytes: number): string {
  const spec: PiSpec = {
    problem: "The transport refuses a description over a few kilobytes.",
    criteria: Array.from({ length: criteria }, (_, i) => ({
      id: `AC${String(i + 1)}`,
      text: `Criterion ${String(i + 1)} states a checkable outcome in enough words to cost bytes.`,
      verify: "test" as const,
    })),
    size: "M",
  };
  return [
    renderPiSpecSection(spec),
    "## Context & motivation",
    "",
    "x".repeat(Math.max(0, fillerBytes)),
    "",
    "## Acceptance criteria",
    "",
    ...Array.from({ length: criteria }, (_, i) => `- Criterion ${String(i + 1)} is checkable.`),
    "",
    "## References",
    "",
    "- extension/src/plan-filing.ts: the create seam",
    "",
  ].join("\n");
}

function recordingForge(): {
  forge: Forge;
  created: { title: string; body: string }[];
  comments: { number: number; body: string }[];
} {
  const created: { title: string; body: string }[] = [];
  const comments: { number: number; body: string }[] = [];
  const forge = {
    issueCreate: (title: string, body: string) => {
      created.push({ title, body });
      return Promise.resolve({ url: "https://github.com/test/test/issues/1", number: 1 });
    },
    issueComment: (number: number, body: string) => {
      comments.push({ number, body });
      return Promise.resolve("https://github.com/test/test/issues/1#note_1");
    },
  } as unknown as Forge;
  return { forge, created, comments };
}

const resolver = (forge: Forge) => () => Promise.resolve(forge);

const { mkdtemp } = await import("node:fs/promises");
const { tmpdir } = await import("node:os");
const repo = await mkdtemp(`${tmpdir()}/plan-2990-`);

const FULL = draftedBody(10, 30_000);
assert(utf8Bytes(FULL) > DEFAULT_PLAN_BODY_BYTES, "the fixture is over the byte budget");

// --------------------------------- AC1/AC2/AC4/AC5: the bytes the first send posts

{
  const { forge, created, comments } = recordingForge();
  const r = await fileIssue(repo, "Compacted filing", FULL, resolver(forge));
  assert(r.url !== undefined, "the compacted filing landed");
  assert(created.length === 1, `one create (got ${String(created.length)})`);
  assert(comments.length === 1, `one overflow comment (got ${String(comments.length)})`);
  const body = created[0]?.body ?? "";
  const comment = comments[0]?.body ?? "";

  // AC1: the comment carries no live pi-spec v1 fence at all.
  assert(
    liveSpecOpeners(comment).length === 0,
    `the posted comment opens zero pi-spec v1 fences (got ${String(liveSpecOpeners(comment).length)})`,
  );
  assert(
    !comment.includes("```pi-spec v1") && !comment.includes("~~~pi-spec v1"),
    "the posted comment carries no pi-spec v1 fence spelling of either character",
  );
  // AC1: only the info string changed — every other byte of the full text survives.
  assert(
    withoutMarkerLine(comment) === overflowSpecText(FULL),
    "the comment is the marker plus the neutralised full text",
  );
  assert(
    overflowSpecText(FULL).split("\n").length === FULL.split("\n").length,
    "neutralising changes no line count",
  );
  assert(
    withoutMarkerLine(comment).includes('"id": "AC10"'),
    "the criteria bytes survived — AC10 is still in the comment",
  );
  assert(
    withoutMarkerLine(comment).includes("## References") &&
      withoutMarkerLine(comment).includes("extension/src/plan-filing.ts: the create seam"),
    "the tail sections the description dropped are all in the comment",
  );
  // The comment must still be recognisable as ours, and must not collapse into the body.
  assert(hasOverflowMarker(comment), "the posted comment still opens with the marker line");
  assert(comment.startsWith(MARKER), "the marker line is the comment's first line");
  assert(comment !== body, "the comment is not byte-equal to the description");

  // AC2: the body keeps exactly one block; the issue as a whole keeps exactly one.
  assert(
    liveSpecOpeners(body).length === 1,
    `the description opens exactly one pi-spec v1 fence (got ${String(liveSpecOpeners(body).length)})`,
  );
  const issueText_ = issueText(body, [comment]);
  const counted = parsePiSpec(issueText_);
  assert(
    counted.ok,
    `lean's counter over body + comment accepts the ticket (${counted.ok ? "ok" : counted.reason})`,
  );
  assert(
    counted.ok && counted.spec.criteria.length === 5,
    "the one block lean reads is the description's, with the criteria the body may carry",
  );
  // A hand-written second live block is still refused — the rule stays fail-closed
  // (AC3). A comment the FILER would not have written, since a filed one is inert.
  const handWritten = `${MARKER}\n\n\`\`\`pi-spec v1\n${JSON.stringify({ problem: "x", criteria: [{ id: "AC1", text: "y", verify: "test" }], size: "S" })}\n\`\`\``;
  const doubled = parsePiSpec(issueText(created[0]?.body ?? "", [handWritten]));
  assert(
    !doubled.ok && /2 pi-spec v1 blocks/.test(doubled.ok ? "" : doubled.reason),
    `body + a hand-written live comment is still refused (${doubled.ok ? "accepted!" : doubled.reason})`,
  );
  // The prose seat is not blanked by the comment's fence.
  assert(
    leanIssueSection(issueText_) !== "" && leanIssueSection(body) !== "",
    "lean's issue section still has prose for a compacted ticket",
  );
  // The full contract is still recoverable from the comment's bytes.
  const restored = parsePiSpec(withoutMarkerLine(comment).replace("```text", "```pi-spec v1"));
  const drafted = parsePiSpec(FULL);
  assert(
    restored.ok && drafted.ok && JSON.stringify(restored.spec) === JSON.stringify(drafted.spec),
    `the comment's criteria bytes round-trip to the drafted spec (${restored.ok ? "ok" : restored.reason})`,
  );
}

// ---------------------------- AC4: the retry after a classified refusal posts it too

{
  const html403 =
    "<!DOCTYPE html><html><head><title>403 Forbidden</title></head><body><h1>Forbidden</h1><p>Request Entity Too Large 403</p></body></html>";
  const rejection = () => {
    const e = new Error("Command failed") as Error & { stdout?: string; stderr?: string };
    e.stdout = html403;
    e.stderr = "";
    return e;
  };
  const created: { title: string; body: string }[] = [];
  const comments: string[] = [];
  let n = 0;
  const forge = {
    issueCreate: (title: string, body: string) => {
      created.push({ title, body });
      n += 1;
      if (n === 1) return Promise.reject(rejection());
      return Promise.resolve({ url: "https://github.com/test/test/issues/1", number: 1 });
    },
    issueComment: (_n: number, body: string) => {
      comments.push(body);
      return Promise.resolve("https://github.com/test/test/issues/1#note_1");
    },
  } as unknown as Forge;
  const r = await fileIssue(repo, "Refused then retried", FULL, resolver(forge));
  assert(created.length === 2, `the classified refusal made 2 creates (${String(created.length)})`);
  assert(r.url !== undefined, "the retried filing landed");
  assert(comments.length === 1, `the retry posted one overflow comment (${String(comments.length)})`);
  assert(
    liveSpecOpeners(comments[0] ?? "").length === 0,
    "the comment posted on the RETRY arm opens zero pi-spec v1 fences",
  );
  assert(hasOverflowMarker(comments[0] ?? ""), "the retry's comment still opens with the marker");
}

// ------------------------------------- the writer's own arms: tilde fence and quotes

{
  // A tilde fence the shared grammar reads as info `pi-spec v1` is neutralised too.
  const tilde = `## Spec (pi-spec v1)\n\n~~~pi-spec v1\n{"problem":"p","criteria":[{"id":"AC1","text":"t","verify":"test"}],"size":"S"}\n~~~\n`;
  const neutralised = overflowSpecText(tilde);
  assert(
    liveSpecOpeners(neutralised).length === 0,
    "a tilde fence with the spec info is neutralised",
  );
  assert(
    neutralised.includes("~~~text") && !neutralised.includes("~~~pi-spec v1"),
    "the tilde run survives and only its info string changes",
  );
  // An indented opener is still a fence to the grammar, so it is neutralised too.
  const indented = "   ```pi-spec v1\n{}\n   ```\n";
  assert(
    liveSpecOpeners(overflowSpecText(indented)).length === 0 &&
      overflowSpecText(indented).startsWith("   ```text"),
    "an indented opener keeps its indent and loses its info",
  );
  // An already-inert label is left alone — the writer rewrites the contract shape only.
  const quoted = "```pi-spec v1-example\n{}\n```\n";
  assert(
    overflowSpecText(quoted) === quoted,
    "an example-labelled fence is already inert and is not rewritten",
  );
  // A longer fence that QUOTES a request holding a `pi-spec v1` fence and `> ` lines is
  // content: the readers see no opener inside it, so the writer passes it through
  // verbatim, and a live opener below the quote is still neutralised.
  const fencedQuote = [
    "````text",
    "> the request, quoted:",
    "```pi-spec v1",
    '{"problem":"quoted","criteria":[],"size":"S"}',
    "```",
    "> end of quote",
    "````",
    "",
  ].join("\n");
  assert(
    overflowSpecText(fencedQuote) === fencedQuote,
    "a pi-spec v1 fence quoted inside a longer fence passes through unchanged",
  );
  const quoteThenLive = `${fencedQuote}\n\`\`\`pi-spec v1\n{}\n\`\`\`\n`;
  assert(
    overflowSpecText(quoteThenLive) === `${fencedQuote}\n\`\`\`text\n{}\n\`\`\`\n`,
    "below the quoted fence a live opener is still renamed, and only that one",
  );
  // A CRLF body: the closer `\`\`\`\r` still closes, so a live opener after a closed
  // fence stands at depth 0 and is renamed, as the readers (which split on CRLF) see it.
  const crlf = "Intro\r\n```bash\r\necho hi\r\n```\r\n```pi-spec v1\r\n{}\r\n```\r\n";
  assert(
    overflowSpecText(crlf) ===
      `Intro\r\n\`\`\`bash\r\necho hi\r\n\`\`\`\r\n\`\`\`${PI_SPEC_OVERFLOW_INFO}\n{}\r\n\`\`\`\r\n`,
    "CRLF: a live opener after a closed fence is still renamed",
  );
  // A closing fence carries no info string and is never rewritten.
  assert(
    overflowSpecText("```pi-spec v1\n{}\n```\n").endsWith("```\n"),
    "the closing fence is untouched",
  );
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);
