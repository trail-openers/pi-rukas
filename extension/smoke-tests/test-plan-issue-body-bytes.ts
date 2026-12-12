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
  DEFAULT_PLAN_BODY_BYTES,
  PLAN_BODY_BYTES_ENV,
  compactBodies,
  planBodyBytes,
  planFiledBodies,
  utf8Bytes,
} from "../src/plan-body-budget.ts";
import { COMPACT_CRITERIA_MAX, DRAFTED_BLOCK_CEILING } from "../src/plan-body-level.ts";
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
function draftedBody(criteria: number, fillerBytes: number, pad = "x", criterionText?: (i: number) => string): string {
  const text = criterionText ?? ((i: number) => `Criterion ${String(i + 1)} is checkable.`);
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
    ...Array.from({ length: criteria }, (_, i) => `- ${text(i)}`),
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

import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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

// ------------------------------------------- #2976 AC2: the refusal names a MEASUREMENT

{
  // Every level that still carries a criterion is bigger than the budget, so the filing
  // refuses. The detail must name the MEASURED bytes of the smallest such description and
  // the budget in force — never the `MINIMUM_COMPACT_BODY_BYTES` constant (240) the old
  // shape quoted, which was a size this filing had never assembled.
  const body = draftedBody(10, 30_000);
  const refusal = planFiledBodies(body, MARKER, 40);
  assert(refusal.body === undefined, "AC2: a budget no contract fits is refused");
  const scopeBytes = utf8Bytes(sectionBytes(body, "## Context & motivation"));
  const criteriaBytes = utf8Bytes(sectionBytes(body, "## Acceptance criteria"));
  const blockBytes = utf8Bytes(sectionBytes(body, "## Spec (pi-spec v1)"));
  const fixture = `block ${String(blockBytes)}B / scope ${String(scopeBytes)}B / criteria ${String(criteriaBytes)}B`;
  const { forge, created } = recordingForge();
  const saved = process.env[PLAN_BODY_BYTES_ENV];
  process.env[PLAN_BODY_BYTES_ENV] = "40";
  const r = await fileIssue(repo, "AC2 refuses", body, resolver(forge));
  if (saved === undefined) delete process.env[PLAN_BODY_BYTES_ENV];
  else process.env[PLAN_BODY_BYTES_ENV] = saved;
  assert(r.failure?.reason === "body-too-large", `AC2: the filing reports body-too-large (${String(r.failure?.reason)})`);
  assert(created.length === 0, `AC2: nothing was sent to the transport (${String(created.length)} creates)`);
  assert(r.url === undefined, "AC2: no issue exists");
  const detail = r.failure?.detail ?? "";
  // Narrowed to the refusal arm before the numbers are read: `FiledBodies` is the union and
  // the two measurements exist only where the compaction REFUSED.
  const refused = refusal.body === undefined ? refusal : undefined;
  assert(refused !== undefined, "AC2: the compaction answered the refusal arm");
  assert(
    detail.includes(String(refused?.minimumBytes)) && detail.includes(String(refused?.budgetBytes)),
    `AC2: the detail names the measured bytes and the budget (${String(refused?.minimumBytes)} / ${String(refused?.budgetBytes)}) [fixture ${fixture}]`,
  );
  assert(
    detail.includes("4000") === false || refused?.budgetBytes === 4000,
    `AC2: the detail names no budget nobody applied (${detail.slice(0, 160)}) [fixture ${fixture}]`,
  );
}

// ------------------------------------------- #2976 AC3: compactBodies takes the budget

{
  // The budget is a PARAMETER. A knob read inside the retry would measure the candidate
  // against a number the transport never applied to the bytes it is replacing, so this row
  // sets the knob to a value that REFUSES and passes a budget that FITS: if the retry read
  // the knob, the arm would flip to the refusal and both assertions below would go red.
  const body = draftedBody(10, 30_000);
  const first = planFiledBodies(body, MARKER, DEFAULT_PLAN_BODY_BYTES);
  assert(first.body !== undefined, "AC3: the first send produced a compact description");
  if (first.body === undefined) {
    console.error("✗ AC3: the first send must compact, not refuse");
    exitCode = 1;
  } else {
    const filed = first.body;
    const fits = utf8Bytes(filed);
    const refuseTo = 40; // below every level that still carries a criterion
    const scopeBytes = utf8Bytes(sectionBytes(body, "## Context & motivation"));
    const criteriaBytes = utf8Bytes(sectionBytes(body, "## Acceptance criteria"));
    const blockBytes = utf8Bytes(sectionBytes(body, "## Spec (pi-spec v1)"));
    const fixture = `block ${String(blockBytes)}B / scope ${String(scopeBytes)}B / criteria ${String(criteriaBytes)}B`;
    const saved = process.env[PLAN_BODY_BYTES_ENV];
    process.env[PLAN_BODY_BYTES_ENV] = String(refuseTo);
    const ok = compactBodies(filed, MARKER, fits);
    const refused = compactBodies(filed, MARKER, refuseTo);
    if (saved === undefined) delete process.env[PLAN_BODY_BYTES_ENV];
    else process.env[PLAN_BODY_BYTES_ENV] = saved;
    assert(
      ok.body !== undefined && utf8Bytes(ok.body) <= fits,
      `AC3: the passed budget decides, not the knob (${String(ok.body === undefined ? 1 / 0 : utf8Bytes(ok.body))} <= ${String(fits)}) [fixture ${fixture}]`,
    );
    const refusalArm = refused.body === undefined ? refused : undefined;
    assert(
      refusalArm !== undefined && refusalArm.minimumBytes === utf8Bytes(filed) && refusalArm.budgetBytes === refuseTo,
      `AC3: with no level inside it, the answer is a refusal naming the first send's bytes and the budget (${String(refusalArm?.minimumBytes)} / ${String(refusalArm?.budgetBytes)}) [fixture ${fixture}]`,
    );
  }
}

{
  // The knob is read ONCE per filing, so the two calls cannot disagree by reading it
  // twice; what makes the retry honour the FIRST send's number is that the caller passes
  // it. That argument is the seam, so the row reads it — a retry that re-read the knob
  // (or dropped the argument and took the default) would change the text below.
  const filing = readFileSync(join(import.meta.dirname, "..", "src", "plan-filing.ts"), "utf8");
  const retryCall = /[\s\S]{0,120}compactBodies\(filedBody,.*?\n/.exec(filing)?.[0] ?? "";
  assert(
    /compactBodies\(filedBody,\s*overflowMarker\(\),\s*budget\s*\)/.test(retryCall),
    `AC3: the retry is passed the filing's budget, not a re-read of the knob — ${retryCall.trim().slice(-90)}`,
  );

  // The refusal arm at the create seam: the first send was a PLAIN under-budget body (so
  // there is no compact pair to re-send), the proxy refused those bytes, and no level carries
  // a criterion inside the budget the first send was held to. Nothing is re-sent — a retry of
  // the same bytes is refused for the same reason and may file a duplicate — and the detail
  // names BOTH numbers, with no url.
  //
  // The fixture needs its bytes in the parts the shed CANNOT drop — the block's problem and
  // the kept criterion — because every level otherwise measures under the body's own size and
  // the loop would accept one. Multi-byte text supplies them: three bytes a character puts the
  // level sizes above any budget the drafted body itself still clears.
  const wide = (i: number) => `Criterion ${String(i + 1)} ${"字".repeat(400)}`;
  const body = draftedBody(1, 10, "x", wide);
  const BUDGET = utf8Bytes(body);
  assert(
    BUDGET < DEFAULT_PLAN_BODY_BYTES,
    `AC3: the fixture is under the shipped default (${String(BUDGET)}B), so the first send files it whole`,
  );
  assert(
    planFiledBodies(body, MARKER, BUDGET).body === body,
    `AC3: the first send files the fixture UNCHANGED at ${String(BUDGET)}B`,
  );
  const narrowCheck = compactBodies(body, MARKER, BUDGET);
  const narrowArm = narrowCheck.body === undefined ? narrowCheck : undefined;
  assert(
    narrowArm !== undefined && narrowArm.minimumBytes === BUDGET && narrowArm.budgetBytes === BUDGET,
    `AC3: no level this body can be shed to fits its own bytes, so the retry is the refusal arm (${String(narrowArm?.minimumBytes)} / ${String(narrowArm?.budgetBytes)})`,
  );
  const { forge, created, comments } = recordingForge();
  forge.issueCreate = ((title: string, b: string) => {
    created.push({ title, body: b });
    const e = new Error("Command failed") as Error & { stdout?: string; stderr?: string; code?: number };
    e.stdout = "<!DOCTYPE html><html><body><h1>Forbidden</h1><p>Request Entity Too Large 403</p></body></html>";
    e.stderr = "";
    e.code = 1;
    return Promise.reject(e);
  }) as Forge["issueCreate"];
  const saved = process.env[PLAN_BODY_BYTES_ENV];
  process.env[PLAN_BODY_BYTES_ENV] = String(BUDGET);
  const r = await fileIssue(repo, "AC3 retry refused", body, resolver(forge));
  if (saved === undefined) delete process.env[PLAN_BODY_BYTES_ENV];
  else process.env[PLAN_BODY_BYTES_ENV] = saved;
  const sent = utf8Bytes(created[0]?.body ?? "");
  const fixture = `block ${String(utf8Bytes(sectionBytes(body, "## Spec (pi-spec v1)")))}B / scope ${String(utf8Bytes(sectionBytes(body, "## Context & motivation")))}B / criteria ${String(utf8Bytes(sectionBytes(body, "## Acceptance criteria")))}B`;
  assert(sent === BUDGET, `AC3: the first send measured ${String(sent)}B at the ${String(BUDGET)}B budget [fixture ${fixture}]`);
  assert(
    created.length === 1,
    `AC3: no second create is attempted — created.length stays 1 (${String(created.length)}) [fixture ${fixture}]`,
  );
  assert(comments.length === 0, `AC3: and no comment is posted (${String(comments.length)})`);
  assert(r.url === undefined, "AC3: the refusal files no issue");
  assert(r.failure?.reason === "body-too-large", `AC3: the reason is body-too-large (${String(r.failure?.reason)})`);
  const detail = r.failure?.detail ?? "";
  assert(
    detail.includes(String(sent)) && detail.includes(String(BUDGET)),
    `AC3: the detail names the first send's measured bytes and the budget (${String(sent)} / ${String(BUDGET)}) — ${detail.slice(0, 180)}`,
  );
}

/** One `## ` section of a body (heading excluded) — the row names the bytes it measures. */
function sectionBytes(body: string, heading: string): string {
  const lines = body.split("\n");
  const at = lines.findIndex((l) => l.trim() === heading);
  if (at < 0) return "";
  const rest = lines.slice(at + 1);
  const end = rest.findIndex((l) => /^##\s/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);
