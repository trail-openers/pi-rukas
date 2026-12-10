#!/usr/bin/env bun
/**
 * #2940 AC2 / AC7 — what a refused create SAYS, and when it is retried.
 *
 * AC2: an HTML refusal (or an empty-body refusal) is reported as a proxy or
 * body-too-large refusal carrying the exit code and the bytes sent; the HTTP status
 * is carried ONLY when the page names one in plain numeric form, else the report
 * says no status was readable; the page is never quoted.
 *
 * AC7: on a classified refusal the driver retries the create EXACTLY ONCE with the
 * compact body plus the full-text comment; an unclassified create error is never
 * retried, because it can mean the issue exists and only the read-back failed.
 *
 * No row configures a proxy: each feeds an already-refused reply through the
 * create seam.
 */

import { fileIssue } from "../src/plan-filing.ts";
import { DEFAULT_PLAN_BODY_BYTES } from "../src/plan-body-budget.ts";
import type { Forge } from "../src/forge.ts";
import { classifyForgeRejection, refusalDetailLines } from "../src/forge-refusal-classify.ts";
import { overflowMarker } from "../src/forge-overflow.ts";

let exitCode = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exitCode = 1;
  }
}

const HTML_403 =
  "<!DOCTYPE html><html><head><title>403 Forbidden</title></head><body><h1>Forbidden</h1><p>Request Entity Too Large 403</p></body></html>";
const HTML_413 =
  "<html><head><title>413 Request Entity Too Large</title></head><body>too large</body></html>";
/** A page that carries no number anywhere: prose only. */
const HTML_NO_STATUS =
  "<html><body><h1>Request blocked by the security gateway</h1><p>The gateway refused this request.</p></body></html>";
/** A page that names a status fewer bytes cannot fix — the class review round 1 found retried. */
const HTML_429 =
  "<html><head><title>429 Too Many Requests</title></head><body>slow down 429</body></html>";

/**
 * The floor a compact description sits far under, so the row that pins "the retry sent
 * different bytes" cannot be satisfied by a compaction that shaved a handful of bytes.
 */
const COMPACT_CEILING_HEADROOM = 2000;

/** An executor-shaped rejection: the CLI wrote a page on stdout and exited 1. */
function pageRejection(page: string, code = 1): unknown {
  const e = new Error("Command failed") as Error & { stdout?: string; stderr?: string; code?: number };
  e.stdout = page;
  e.stderr = "";
  e.code = code;
  return e;
}

/** A rejection that carried nothing at all on either stream. */
function emptyRejection(code = 1): unknown {
  const e = new Error("") as Error & { stdout?: string; stderr?: string; code?: number };
  e.stdout = "";
  e.stderr = "";
  e.code = code;
  return e;
}

// ------------------------------------------------------- AC2: classification

{
  const r = classifyForgeRejection(pageRejection(HTML_403, 1), 24_113);
  assert(r.kind === "html-refusal", "an HTML 403 page classifies as an html-refusal");
  assert(r.exitCode === 1, `the detail carries the child's exit code (got ${String(r.exitCode)})`);
  assert(r.bytesSent === 24_113, `the detail carries the bytes sent (got ${String(r.bytesSent)})`);
  assert(r.httpStatus === "403", `the page's own plain 403 is carried (got ${String(r.httpStatus)})`);
  const line = refusalDetailLines(r, false);
  assert(!line.includes("<html") && !line.includes("<!DOCTYPE"), "the page is never quoted");
  assert(
    line.includes("proxy or body-too-large refusal"),
    `the report names it a proxy/body-too-large refusal (${line})`,
  );
  assert(line.includes("24113 bytes sent"), "the bytes sent appear in the detail");
  assert(line.includes("exit code 1"), "the exit code appears in the detail");
  assert(
    line.includes("HTTP 403"),
    `the readable status appears in the detail (${line})`,
  );
}

{
  const r = classifyForgeRejection(pageRejection(HTML_413, 1), 9_000);
  assert(r.kind === "html-refusal", "an HTML 413 page classifies as a refusal");
  assert(r.httpStatus === "413", `the plain 413 is carried (got ${String(r.httpStatus)})`);
}

{
  // #2940 review round 1 (A1): a page is a SIZE refusal only when it names 403 or
  // 413. A page with no number, or one naming a status fewer bytes cannot fix, is a
  // create error — retrying it can file a duplicate the criteria forbid.
  const r = classifyForgeRejection(pageRejection(HTML_NO_STATUS, 1), 500);
  assert(r.kind === "create-error", `a page with no number is not size-shaped (got ${r.kind})`);
  assert(r.httpStatus === undefined, "no status is invented from prose");
  assert(
    r.detail.includes("security gateway") === false,
    "the page itself is still never quoted in the detail",
  );
  const rate = classifyForgeRejection(pageRejection(HTML_429, 1), 500);
  assert(rate.kind === "create-error", `an HTML 429 page is not size-shaped (got ${rate.kind})`);
}

{
  // The empty-body arm: no stdout, no stderr, no message. Silence is a refusal,
  // and the one case where a status genuinely cannot be read.
  const r = classifyForgeRejection(emptyRejection(1), 4_200);
  assert(r.kind === "html-refusal", "an empty-body refusal classifies as a refusal");
  assert(r.statusUnreadable === true, "the empty-body refusal says no status was readable");
  assert(r.bytesSent === 4_200, "the empty-body refusal still carries the bytes sent");
}

{
  // A CLI's own complaint is NOT a size refusal: the exit code must not be read as
  // an HTTP status, and the create may have landed.
  const e = new Error("gh: HTTP 403 (rate limit exceeded)") as Error & {
    stdout?: string;
    stderr?: string;
    code?: number;
  };
  e.stdout = "";
  e.stderr = "";
  e.code = 1;
  const r = classifyForgeRejection(e, 100);
  assert(
    r.kind === "create-error",
    `a rate-limit message with no page is a create error, not a refusal (got ${r.kind})`,
  );
  assert(r.httpStatus === undefined, "the exit code / CLI prose is never an HTTP status");
}

{
  // Markup embedded in an ordinary message is still not a page the transport echoed.
  const e = new Error("<html>the parser choked</html>") as Error & {
    stdout?: string;
    stderr?: string;
  };
  const r = classifyForgeRejection(e, 10);
  assert(
    r.kind === "create-error",
    `an Error whose MESSAGE carries markup is not a page (got ${r.kind})`,
  );
}

// --------------------------------------------- A stub forge that can be scripted

interface Rec {
  title: string;
  body: string;
}
function scriptedForge(opts: {
  /** What each create call does, in call order. */
  creates: ({ ok: true } | { ok: false; error: unknown })[];
  commentError?: unknown;
}): { forge: Forge; created: Rec[]; comments: string[] } {
  const created: Rec[] = [];
  const comments: string[] = [];
  let n = 0;
  const forge = {
    issueCreate: (title: string, body: string) => {
      created.push({ title, body });
      const step = opts.creates[Math.min(n, opts.creates.length - 1)] as
        | { ok: true }
        | { ok: false; error: unknown };
      n += 1;
      if (!step.ok) return Promise.reject(step.error);
      return Promise.resolve({ url: "https://github.com/test/test/issues/1", number: 1 });
    },
    issueComment: (_n: number, body: string) => {
      comments.push(body);
      return opts.commentError === undefined
        ? Promise.resolve("https://github.com/test/test/issues/1#note_1")
        : Promise.reject(opts.commentError);
    },
  } as unknown as Forge;
  return { forge, created, comments };
}

const { mkdtemp } = await import("node:fs/promises");
const { tmpdir } = await import("node:os");
/** The project the rows file into: a scratch tree, never the checkout under test. */
const repo = await mkdtemp(`${tmpdir()}/plan-2940-refusal-`);
const bigBody = `## Acceptance criteria\n\n${"- one\n".repeat(50)}\n${"y".repeat(20000)}`;
/**
 * A body UNDER the 4000-byte budget (so the first send files it unchanged) that still
 * carries a `pi-spec v1` block and a criteria section — the shape the compact
 * description can shed down to. The `criteriaMoved` clause below is what only the
 * overflow comment can carry, so a retry that re-sent the original bytes is visible.
 */
const UNDER_BODY = [
  "## Spec (pi-spec v1)",
  "",
  "```pi-spec v1",
  JSON.stringify({
    problem: "The proxy refuses the plan's description and the retry must send less.",
    criteria: [
      { id: "AC1", text: "A classified refusal is retried with a smaller description.", verify: "test" },
      { id: "AC2", text: "The retry posts the full text as the issue's first comment.", verify: "test" },
    ],
    size: "M",
  }),
  "```",
  "",
  "## Context & motivation",
  "",
  // ~1200 chars: the scope section is the first thing a compact description sheds, and
  // it is what makes the retry's description measurably smaller than the refused one.
  "s".repeat(1200),
  "",
  "## Acceptance criteria",
  "",
  "- A classified refusal is retried with a smaller description.",
  `- ${"c".repeat(200)}`,
  "- the full drafted criterion that only the comment carries: " + "z".repeat(200),
  "- another criterion the compact description drops: " + "w".repeat(200),
  "- a fourth criterion for the same reason: " + "v".repeat(200),
  "- a fifth: " + "u".repeat(200),
  "- a sixth that moved to the comment: " + "t".repeat(200),
].join("\n");
// The row is about the retry of an UNDER-budget first send, so the fixture must sit
// under the budget the filing measures against — the same knob and default the module
// reads, never a literal that can drift from it.
if (Buffer.byteLength(UNDER_BODY) > DEFAULT_PLAN_BODY_BYTES) {
  console.error(
    `fixture: UNDER_BODY must sit under the ${String(DEFAULT_PLAN_BODY_BYTES)}-byte budget (${Buffer.byteLength(
      UNDER_BODY,
    )})`,
  );
  exitCode = 1;
}
if (Buffer.byteLength(UNDER_BODY) <= COMPACT_CEILING_HEADROOM) {
  console.error(
    `fixture: UNDER_BODY must be big enough that compacting it is visible (${Buffer.byteLength(
      UNDER_BODY,
    )} > ${String(COMPACT_CEILING_HEADROOM)})`,
  );
  exitCode = 1;
}
const resolver = (forge: Forge) => () => Promise.resolve(forge);

// ------------------------------------------------- AC7: retry exactly once

{
  const { forge, created, comments } = scriptedForge({
    creates: [{ ok: false, error: pageRejection(HTML_403, 1) }, { ok: true }],
  });
  const r = await fileIssue(repo, "Refused then accepted", bigBody, resolver(forge));
  assert(created.length === 2, `an HTML 403 then success made exactly 2 creates (${created.length})`);
  assert(r.url === "https://github.com/test/test/issues/1", "the retried filing filed ONE issue");
  assert(comments.length === 1, "and posted ONE full-text comment");
  assert(
    comments[0]?.startsWith(overflowMarker()) === true,
    "the comment carries the fixed marker line",
  );
  assert(
    r.failure === undefined,
    `a retried filing that landed reports no failure (got ${String(r.failure?.reason)})`,
  );
  const first = created[0]?.body ?? "";
  const second = created[1]?.body ?? "";
  assert(
    Buffer.byteLength(second) <= Buffer.byteLength(first),
    "the retry carried a body no larger than the refused one",
  );
  assert(
    Buffer.byteLength(second) <= 4000,
    `the retry's body is within the budget (${String(Buffer.byteLength(second))})`,
  );
}

{
  // The retry is ONE call, not two: a refusal that repeats costs one create.
  const { forge, created } = scriptedForge({
    creates: [
      { ok: false, error: pageRejection(HTML_403, 1) },
      { ok: false, error: pageRejection(HTML_413, 1) },
      { ok: true },
    ],
  });
  const r = await fileIssue(repo, "Refused twice", bigBody, resolver(forge));
  assert(created.length === 2, `a repeated refusal is not retried again (${created.length})`);
  assert(
    r.failure?.reason === "create-refused",
    `the second refusal reports create-refused (got ${String(r.failure?.reason)})`,
  );
  assert(
    (r.failure?.detail ?? "").includes("retried once"),
    `the detail names the retry (${String(r.failure?.detail)})`,
  );
}

{
  // The load-bearing negative: a generic create error is NEVER retried.
  const { forge, created, comments } = scriptedForge({
    creates: [{ ok: false, error: new Error("gh: something went wrong") }, { ok: true }],
  });
  const r = await fileIssue(repo, "Generic error", bigBody, resolver(forge));
  assert(
    created.length === 1,
    `a generic create error made exactly ONE create call (${created.length}) — a retry could file a duplicate`,
  );
  assert(comments.length === 0, "nothing is commented after an unclassified error");
  assert(
    r.failure?.reason === "create-error",
    `an unclassified failure reports create-error (got ${String(r.failure?.reason)})`,
  );
  assert(r.url === undefined, "an unclassified failure filed nothing");
}

{
  // The empty-body 403 arm retries too (it is a classified refusal).
  const { forge, created } = scriptedForge({
    creates: [{ ok: false, error: emptyRejection(1) }, { ok: true }],
  });
  const r = await fileIssue(repo, "Empty refusal", bigBody, resolver(forge));
  assert(created.length === 2, `the empty-body refusal was retried once (${created.length})`);
  assert(r.url !== undefined, "the retried empty-body refusal landed");
}

{
  // #2940 review round 3 (M2, five lenses): the criterion is that a classified refusal
  // is retried with the SMALLEST compact description plus the full text as a comment.
  // The first cut asked `planFiledBodies` for a budget of 1 byte, which that function
  // can only ANSWER by refusing — so for an under-budget first send the retry re-sent
  // the SAME bytes the proxy had just refused. This row pins the difference: a smaller
  // description, and a comment carrying the text the description no longer holds.
  const { forge, created, comments } = scriptedForge({
    creates: [{ ok: false, error: pageRejection(HTML_403, 1) }, { ok: true }],
  });
  const r = await fileIssue(repo, "Under-budget body refused", UNDER_BODY, resolver(forge));
  assert(created.length === 2, `one classified refusal made 2 creates (${created.length})`);
  assert(r.url !== undefined, "and the retried filing filed ONE issue");
  const first = created[0]?.body ?? "";
  const second = created[1]?.body ?? "";
  assert(
    second !== first,
    `row: the retry sent DIFFERENT bytes, not the refused ones again (${Buffer.byteLength(
      second,
    )} vs ${Buffer.byteLength(first)})`,
  );
  assert(
    Buffer.byteLength(second) <= Buffer.byteLength(first),
    `row: the retry's description is smaller or equal (${Buffer.byteLength(second)} <= ${Buffer.byteLength(first)})`,
  );
  assert(
    Buffer.byteLength(second) <= 4000,
    `and within the budget (${Buffer.byteLength(second)})`,
  );
  assert(
    Buffer.byteLength(second) <= Buffer.byteLength(first) - 200,
    // The bound is what the shed can actually shed from THIS fixture: the scope
    // section (~1.2 KB) when a level still fits, or the criteria the widest fitting
    // level dropped. #2940 F1 made the shed stop at the widest fitting level, so the
    // margin here is the criteria the level sheds, not the whole scope section.
    `row: the retry's description is materially smaller, not a token trim (${Buffer.byteLength(
      second,
    )} vs ${Buffer.byteLength(first)})`,
  );
  assert(
    comments.length === 1 && comments[0]?.startsWith(overflowMarker()) === true,
    `row: the full text travelled as ONE marked comment (${comments.length})`,
  );
  assert(
    comments[0]?.includes("the full drafted criterion that only the comment carries") === true,
    "and that comment holds the text the compact description left out",
  );
}

{
  // The already-compact case: the first send was itself a compact + overflow pair, so
  // the retry has one compaction level to offer and re-sends THAT pair — same
  // description, same single comment, still one create each.
  const { forge, created, comments } = scriptedForge({
    creates: [{ ok: false, error: pageRejection(HTML_403, 1) }, { ok: true }],
  });
  const r = await fileIssue(repo, "Already-compact body refused", bigBody, resolver(forge));
  assert(created.length === 2, `the compact first send was retried once (${created.length})`);
  assert(r.url !== undefined, "and it landed");
  assert(
    created[0]?.body === created[1]?.body,
    "row: the retry re-sends the same compact description the first send carried",
  );
  assert(comments.length === 1, "row: with its one overflow comment");
}

{
  // The generic-error row, kept here beside the two above so the retry's shape is
  // pinned both ways: a refusal retries, an unclassified error never does.
  const { forge, created } = scriptedForge({
    creates: [{ ok: false, error: new Error("gh: backend exploded") }, { ok: true }],
  });
  const r = await fileIssue(repo, "Under-budget generic error", UNDER_BODY, resolver(forge));
  assert(
    created.length === 1,
    `row: an unclassified error on an under-budget body still makes ONE create (${created.length})`,
  );
  assert(
    r.failure?.reason === "create-error",
    `and reports create-error (got ${String(r.failure?.reason)})`,
  );
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);
