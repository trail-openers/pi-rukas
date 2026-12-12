#!/usr/bin/env bun
/**
 * #2940 AC1 / AC6 / AC11 — the issue-body BYTE budget at the create seam.
 *
 * Pins, in the order the criteria state them:
 *   - default+1 byte files compact; default-1 and exactly-default file UNCHANGED;
 *   - a body far over the budget still files, with the pointer line intact;
 *   - a multi-byte body under the CHARACTER gate and over the BYTE budget compacts
 *     (the divergence the character-counted `FORGE_BODY_MAX` cannot see);
 *   - `PI_ENSEMBLE_PLAN_BODY_BYTES` overrides, and a non-positive-integer value
 *     falls back to 4000 with a trace naming the rejected value;
 *   - the compact body carries AT MOST 5 criteria, in the pi-spec block and in the
 *     `## Acceptance criteria` section, and states how many moved;
 *   - a 24 KB body with 10 criteria files a description of at most 4000 bytes
 *     carrying 5, and the first comment carries the rest;
 *   - the body stays the contract: block + criteria 1..5 are never moved out.
 *
 * No row configures a proxy or a server: each feeds bytes to the create seam and
 * reads what the seam handed the transport.
 */

import {
  COMPACT_CRITERIA_MAX,
  DEFAULT_PLAN_BODY_BYTES,
  DRAFTED_BLOCK_CEILING,
  planBodyBytes,
  planFiledBodies,
  utf8Bytes,
} from "../src/plan-body-budget.ts";
import { fileIssue } from "../src/plan-filing.ts";
import type { Forge } from "../src/forge.ts";
import {
  hasOverflowMarker,
  overflowMarker,
  withoutMarkerLine,
} from "../src/forge-overflow.ts";
import { renderPiSpecSection } from "../src/plan-pi-spec.ts";
import type { PiSpec } from "../src/lean/spec.ts";

let exitCode = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exitCode = 1;
  }
}

/** The marker the overflow comment is written under — ONE constant, read from its owner. */
const MARKER = overflowMarker();

/** A drafted spec body: the machine block, the scope, N criteria, and filler to size it. */
function draftedBody(criteria: number, fillerBytes: number, pad = "x"): string {
  const spec: PiSpec = {
    problem: "The transport refuses a description over a few kilobytes.",
    criteria: Array.from({ length: criteria }, (_, i) => ({
      id: `AC${String(i + 1)}`,
      text: `Criterion ${String(i + 1)} states a checkable outcome in enough words to cost bytes.`,
      verify: "test" as const,
    })),
    size: "M",
  };
  const block =
    criteria <= DRAFTED_BLOCK_CEILING
      ? renderPiSpecSection(spec)
      : // The ceiling the drafter may use is 12 (`pi-spec-map.ts`); a row that asks
        // for more renders the block directly so the BODY really carries them all.
        `## Spec (pi-spec v1)\n\n\`\`\`pi-spec v1\n${JSON.stringify(spec, null, 2)}\n\`\`\`\n`;
  return [
    block,
    "## Context & motivation",
    "",
    pad.repeat(Math.max(0, fillerBytes)),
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

/** A body whose UTF-8 byte length is exactly `bytes` (multi-byte where asked). */
function bodyOfBytes(bytes: number, pad = "x"): string {
  const head = "## Acceptance criteria\n\n- one\n\n";
  const filler = pad.repeat(Math.max(0, bytes - utf8Bytes(head)));
  return `${head}${filler}`;
}

/** A forge stub that records every description and comment it is handed. */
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

/**
 * The drafted text as it travels to the overflow comment (#2990): every byte of it,
 * with the opener of a live `pi-spec v1` fence relabelled so the comment never opens a
 * second contract. Spelled here rather than imported, so these rows still pin the
 * writer's output independently of the writer.
 */
function neutraliseOverflow(full: string): string {
  return full
    .split("\n")
    .map((l) => (/^ {0,3}(?:`{3,}|~{3,})pi-spec v1$/.test(l) ? `${l.slice(0, l.indexOf("p"))}text` : l))
    .join("\n");
}

// ---------------------------------------------------------------- the budget

{
  assert(
    DEFAULT_PLAN_BODY_BYTES === 4000,
    `the documented default is 4000 bytes (got ${String(DEFAULT_PLAN_BODY_BYTES)})`,
  );
  const saved = process.env.PI_ENSEMBLE_PLAN_BODY_BYTES;
  delete process.env.PI_ENSEMBLE_PLAN_BODY_BYTES;
  assert(planBodyBytes() === 4000, "unset knob answers the default");
  process.env.PI_ENSEMBLE_PLAN_BODY_BYTES = "1234";
  assert(planBodyBytes() === 1234, "PI_ENSEMBLE_PLAN_BODY_BYTES overrides the default");
  process.env.PI_ENSEMBLE_PLAN_BODY_BYTES = "0";
  assert(planBodyBytes() === 4000, "0 is not a positive integer — the default answers");
  process.env.PI_ENSEMBLE_PLAN_BODY_BYTES = "-7";
  assert(planBodyBytes() === 4000, "a negative value falls back to the default");
  process.env.PI_ENSEMBLE_PLAN_BODY_BYTES = "4000.5";
  assert(planBodyBytes() === 4000, "a non-integer falls back to the default");
  process.env.PI_ENSEMBLE_PLAN_BODY_BYTES = "abc";
  assert(planBodyBytes() === 4000, "junk falls back to the default");
  if (saved === undefined) delete process.env.PI_ENSEMBLE_PLAN_BODY_BYTES;
  else process.env.PI_ENSEMBLE_PLAN_BODY_BYTES = saved;
}

// ------------------------------------------- the three boundary rows (AC1)

{
  const over = bodyOfBytes(DEFAULT_PLAN_BODY_BYTES + 1);
  const under = bodyOfBytes(DEFAULT_PLAN_BODY_BYTES - 1);
  const exact = bodyOfBytes(DEFAULT_PLAN_BODY_BYTES);
  const overOut = planFiledBodies(over, MARKER);
  assert(overOut.overflow !== undefined, "default + 1 byte takes the COMPACT arm");
  assert(overOut.body !== over, "the compact arm files a different description");
  const underOut = planFiledBodies(under, MARKER);
  assert(
    underOut.overflow === undefined && underOut.body === under,
    "default - 1 byte files UNCHANGED (same string, no comment)",
  );
  const exactOut = planFiledBodies(exact, MARKER);
  assert(
    exactOut.overflow === undefined && exactOut.body === exact,
    "exactly the default files UNCHANGED (the boundary is >, not >=)",
  );
}

// ------------------------------------------- far over still files + pointer

{
  const body = draftedBody(3, 40_000);
  const out = planFiledBodies(body, MARKER);
  assert(out.body !== undefined, "a 40 KB body still files a description");
  if (out.body === undefined) {
    console.error("✗ a 40 KB body must file, not refuse");
    exitCode = 1;
  }
  assert(
    out.body !== undefined && utf8Bytes(out.body) <= DEFAULT_PLAN_BODY_BYTES,
    "a 40 KB body files within the budget",
  );
  assert(out.body?.includes(MARKER) === true, "the pointer line names the comment's marker");
  assert(
    out.body?.includes("the full spec is the issue's first comment") === true,
    "the pointer line says where the full text is",
  );
  // #2990: the copy that travels has its spec fence relabelled, so the comparison is
  // on every byte the label rewrite does not touch.
  assert(out.overflow === neutraliseOverflow(body), "the comment carries the WHOLE drafted text");
}

// ------------------------------------- multi-byte: under the char gate, over the bytes

{
  // Each CJK character is 1 UTF-16 unit and 3 UTF-8 bytes: 1500 characters sit far
  // under the 65 536-CHARACTER gate and over the 4 000-BYTE budget at once.
  const body = bodyOfBytes(4500, "字");
  assert(utf8Bytes(body) > DEFAULT_PLAN_BODY_BYTES, "the row is over the byte budget");
  assert(body.length < 65_536 - 4_096, "the same row is under the character-counted gate");
  const out = planFiledBodies(body, MARKER);
  assert(out.overflow !== undefined, "a multi-byte body over the BYTE budget compacts");
}

// ------------------------------------------- the 5-criteria cap (AC6, AC11)

{
  const body = draftedBody(10, 30_000);
  const out = planFiledBodies(body, MARKER);
  assert(
    out.body !== undefined && utf8Bytes(out.body) <= 4000,
    `a 24 KB-class body filed ${String(out.body === undefined ? 1 / 0 : utf8Bytes(out.body))} bytes`,
  );
  const acSection = (out.body ?? "").split("## Acceptance criteria")[1] ?? "";
  const bullets = acSection
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^[-*]\s+/.test(l));
  assert(bullets.length === COMPACT_CRITERIA_MAX, `the body carries exactly ${String(COMPACT_CRITERIA_MAX)} criteria bullets`);
  assert(
    bullets.every((b, i) => b.includes(`Criterion ${String(i + 1)} `)),
    "the kept criteria are the FIRST five, verbatim",
  );
  assert(
    out.criteriaMoved === 5,
    `the filing counts 5 moved criteria (got ${String(out.criteriaMoved)})`,
  );
  assert(
    out.body?.includes("5 further acceptance criteria are in the issue's first comment") === true,
    "the compact body STATES how many criteria moved",
  );
  // AC11: block and criteria 1-5 stay in the body; the overflow carries only what moved.
  assert(
    out.body?.includes("## Spec (pi-spec v1)") === true && out.body?.includes("```pi-spec v1") === true,
    "the pi-spec block stayed in the body",
  );
  const blockCriteria = JSON.parse(
    /```pi-spec v1\n([\s\S]*?)\n```/.exec(out.body ?? "")?.[1] ?? "{}",
  ) as PiSpec;
  assert(
    blockCriteria.criteria.length === COMPACT_CRITERIA_MAX,
    "the BLOCK also carries at most 5 criteria",
  );
  assert(
    blockCriteria.criteria.map((c) => c.id).join(",") === "AC1,AC2,AC3,AC4,AC5",
    `the block kept AC1-AC5 (got ${blockCriteria.criteria.map((c) => c.id).join(",")})`,
  );
  assert(out.body?.includes("Criterion 6 is checkable") === false, "criterion 6 is not in the description");
  assert(
    (out.overflow ?? "").includes("- Criterion 6 is checkable."),
    "criterion 6 is in the first comment",
  );
  // #2990: the copy that travels has its spec fence relabelled, so the comparison is
  // on every byte the label rewrite does not touch.
  assert(
    out.overflow === neutraliseOverflow(body),
    "the comment is the whole drafted text (its spec fence relabelled), not a cut-down copy",
  );
}

// ------------------------------------------- the create seam receives the bodies

const { mkdtemp } = await import("node:fs/promises");
const { tmpdir } = await import("node:os");
/** A filing writes its kept artefacts into the project it was handed. */
const repo = await mkdtemp(`${tmpdir()}/plan-2940-`);
/**
 * A filing writes its kept artefacts into the project it was handed, so a row
 * never drops files into the checkout it runs from — the same isolation the
 * dropped-artefact rows keep (`mkdtemp`, never `process.cwd()`).
 */

{
  const body = draftedBody(10, 30_000);
  const { forge, created, comments } = recordingForge();
  const r = await fileIssue(repo, "Refuse the large body", body, resolver(forge));
  assert(r.url === "https://github.com/test/test/issues/1", "the filing filed one issue");
  assert(created.length === 1, `exactly one create call (got ${String(created.length)})`);
  assert(
    utf8Bytes(created[0]?.body ?? "") <= 4000,
    `the create received at most 4000 bytes (${String(utf8Bytes(created[0]?.body ?? ""))})`,
  );
  assert(comments.length === 1, "the full text was posted as the issue's first comment");
  assert(
    comments[0]?.body.startsWith(MARKER) === true,
    "the comment opens with the fixed marker line",
  );
  assert(
    hasOverflowMarker(comments[0]?.body ?? ""),
    "the reader still recognises the posted comment as ours",
  );
  assert(
    withoutMarkerLine(comments[0]?.body ?? "") === neutraliseOverflow(body),
    "the comment carries the whole drafted text after the marker, with only its spec fence relabelled",
  );
  assert(r.keptSpec !== undefined, "the filing names the kept spec it wrote");
}

// ------------------------------------------- an under-budget filing sends one body

{
  const body = draftedBody(2, 10);
  const { forge, created, comments } = recordingForge();
  const r = await fileIssue(repo, "Small plan", body, resolver(forge));
  assert(created[0]?.body === body, "an under-budget description is filed UNCHANGED");
  assert(comments.length === 0, "no overflow comment for an unsplit filing");
  assert(r.criteriaMoved === 0, "criteriaMoved is 0 for an unsplit filing");
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);
