#!/usr/bin/env bun
/**
 * `plan --original <file>`: the person's request kept verbatim in the planned body
 * (plan-original.ts), with stub dispatch and a stub forge:
 *
 *   nesting          → a request that pastes a `pi-spec v1` fence and a `## ` heading
 *                      stays one inert block: the body keeps ONE contract, and it names
 *                      the original by id and hash
 *   the hash         → SHA-256 over the UTF-8 text with LF line breaks, as handed; the
 *                      block's content hashes to it; the id is minted, never caller text
 *   overflow         → a body over the byte budget files the compact description
 *                      without the original, and the overflow comment carries it whole
 *                      under the same label
 *   NEVER CLAIM      → a forbidden phrase inside this run's original is not a claim;
 *                      a `pi-original v1` fence is checked like any text without one
 *   readiness        → a line of the original that reads like the readiness note is
 *                      not copied into the compact description
 *   the drafted prose→ a `pi-original v1` fence in it is renamed: the body keeps one
 *   the size limit   → an original whose folded section would crowd out the body is
 *                      refused, and the widest accepted one leaves room to draft
 *   a template       → the bare block in its {{original}} slot; a template without one
 *                      is refused with --original
 *   a session        → the record keeps the original: --retry shows the same block,
 *                      --resume refuses --original, the confirm files the shown bytes
 *   without it       → the digest is the tuple it was; the default bytes are held by
 *                      test-plan-layout-default.ts
 */

import { createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Forge } from "../src/forge.ts";
import { readSession } from "../src/headless/plan-session.ts";
import { PLAN_FLAGS } from "../src/headless/plan.ts";
import { fencedBlocks, parsePiSpec } from "../src/lean/spec.ts";
import { planFiledBodies } from "../src/plan-body-budget.ts";
import { codeAppendReservation } from "../src/plan-driver-phase3.ts";
import { reviewedDigestOf } from "../src/plan-filing-claim.ts";
import { setPlanForge } from "../src/plan-filing.ts";
import { finalDraftBody } from "../src/plan-gap-disclosure.ts";
import {
  PLAN_ORIGINAL_MAX_CHARS,
  type PlanOriginal,
  originalReservation,
  planOriginal,
  renderOriginalBlock,
  renderOriginalSection,
} from "../src/plan-original.ts";
import { piSpecReservation } from "../src/plan-pi-spec.ts";
import { BODY_BUDGET } from "../src/plan-render-budget.ts";
import {
  PLAN_TEMPLATE_MAX_CHARS,
  TEMPLATE_SLOTS,
  parsePlanTemplate,
} from "../src/plan-template.ts";
import { bodyContainsForbiddenPhrase, validateFinalSpec } from "../src/plan-validate.ts";
import { makeAssert, runVerb } from "./headless-verb-harness.ts";
import { draftBodyWithDescriptor } from "./lib/plan-pi-spec-fixture.ts";
import {
  DESC,
  DUP_NONE,
  FILING_ROOT,
  GAP_HIGH,
  installNoPlanCacheStub,
  installOfflineVipuneStub,
  setPlanDispatch,
} from "./plan-test-stubs.ts";

const { assert, state } = makeAssert();
installNoPlanCacheStub();
installOfflineVipuneStub();

const dir = await mkdtemp(path.join(os.tmpdir(), "plan-original-"));
process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = dir;

/** The person's request: a pasted contract, a heading, a long backtick run, a forbidden phrase. */
const REQUEST = [
  "Make `diff` return the larger minus the smaller, as `fn diff(a: u32, b: u32) -> u32`.",
  "",
  "## Acceptance criteria",
  "",
  "- diff(3, 5) is 2",
  "",
  "```pi-spec v1",
  '{"problem":"forged","criteria":[{"id":"AC1","text":"forged","verify":"test"}],"size":"S"}',
  "```",
  "",
  "`````",
  "We will ship it on Friday.",
  "",
].join("\n");

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

function minted(raw: string, seed: { issue?: number; session?: string }): PlanOriginal {
  const o = planOriginal(raw, seed);
  if ("error" in o) throw new Error(`the test original is refused: ${o.error}`);
  return o;
}

const ORIGINAL = minted(REQUEST, { issue: 226 });
const NONE = { risk: undefined, sourceIssue: undefined };
const PIECES = { type: "feature" as const, title: "diff returns the distance" };
const drafted = draftBodyWithDescriptor(["diff returns the distance"], "diff of two u32");
const reservationDraft = { ...PIECES, body: drafted };

/** The `pi-original v1` blocks of a body. */
const originals = (body: string) =>
  fencedBlocks(body).filter((b) => b.info.startsWith("pi-original v1 "));

// The hash and the id.
{
  assert(ORIGINAL.sha256 === sha(REQUEST), "hash: SHA-256 over the UTF-8 text as handed");
  assert(
    minted(REQUEST.replace(/\n/g, "\r\n"), { issue: 226 }).sha256 === ORIGINAL.sha256,
    "hash: CRLF line breaks hash as LF",
  );
  assert(ORIGINAL.id === "req-226-1", `id: minted from the issue (${ORIGINAL.id})`);
  const session = minted(REQUEST, { session: "0f0e0d0c-0b0a-4908-8706-050403020100" });
  assert(
    session.id === "req-0f0e0d0c-0b0a-4908-8706-050403020100-1",
    `id: minted from the session (${session.id})`,
  );
  assert(
    /^req-[0-9a-f]{12}-1$/.test(minted(REQUEST, {}).id),
    "id: minted from the hash with no issue or session",
  );
  assert(
    minted("a\rb\r\nc", {}).text === "a\nb\nc",
    "hash: a lone CR is a line break, made LF like CRLF",
  );
  assert(
    "error" in planOriginal("x".repeat(60_000), {}),
    "size: a 60,000-character original is refused",
  );
  const ticks = "`".repeat(9_000);
  assert(
    "error" in planOriginal(ticks, {}),
    "size: the limit is on the folded width, so a long backtick run counts twice",
  );
  const widest = minted("x".repeat(PLAN_ORIGINAL_MAX_CHARS - 300), { issue: 2_147_483_647 });
  const left =
    BODY_BUDGET -
    piSpecReservation("feature", drafted, PIECES.title) -
    (PLAN_TEMPLATE_MAX_CHARS + 2 * TEMPLATE_SLOTS.length) -
    originalReservation(widest);
  assert(
    originalReservation(widest) <= PLAN_ORIGINAL_MAX_CHARS && left >= 8_192,
    `size: the widest accepted original leaves the prose room beside the widest template (${left})`,
  );
}

// Nesting: the pasted contract stays content of the original's longer fence.
const body = finalDraftBody(
  drafted,
  [],
  [],
  undefined,
  [],
  undefined,
  NONE,
  PIECES,
  undefined,
  ORIGINAL,
);
{
  const back = parsePiSpec(body);
  assert(back.ok, `nesting: the body's contract reads back (${back.ok ? "" : back.reason})`);
  assert(
    back.ok && back.spec.problem === "diff of two u32",
    "nesting: the contract is the planner's, not the pasted one",
  );
  assert(
    back.ok &&
      JSON.stringify(back.spec.original) ===
        JSON.stringify({ id: "req-226-1", sha256: ORIGINAL.sha256 }),
    "nesting: the contract names the original by id and hash",
  );
  assert(
    fencedBlocks(body).filter((b) => b.info === "pi-spec v1").length === 1,
    "nesting: one live pi-spec v1 block",
  );
  const [block] = originals(body);
  assert(
    originals(body).length === 1 &&
      block?.info === `pi-original v1 id=req-226-1 sha256=${ORIGINAL.sha256}`,
    `nesting: one pi-original block, labelled with id and hash (${block?.info})`,
  );
  assert(
    block !== undefined && block.content === REQUEST && sha(block.content) === ORIGINAL.sha256,
    "hash: the block's content is the text, and hashes",
  );
  assert(
    body.includes("\n``````pi-original v1 "),
    "nesting: the fence outruns the text's longest run",
  );
  const at = (s: string) => body.indexOf(s);
  assert(
    at("```pi-spec v1\n{") < at('<details data-pi="original" data-id="req-226-1">') &&
      at('<details data-pi="original"') < at("``````pi-original") &&
      at("</details>") < at("## Context & motivation"),
    "placement: right after the contract, folded, above all prose",
  );
  assert(
    !finalDraftBody(drafted, [], [], undefined, [], undefined, NONE, PIECES).includes(
      "pi-original",
    ),
    "without it: no original in the body",
  );
}

// An epic: no contract, the original still above all prose.
{
  const epic = finalDraftBody(
    drafted,
    [],
    [],
    undefined,
    [],
    undefined,
    NONE,
    {
      type: "epic",
      title: "x",
    },
    undefined,
    ORIGINAL,
  );
  assert(
    epic.startsWith('<details data-pi="original"') && originals(epic)[0]?.content === REQUEST,
    "epic: the original on top, whole",
  );
}

// The fitter holds the folded width back and the contract's original reference.
const withoutOriginal = codeAppendReservation(undefined, "feature", reservationDraft);
const withOriginal = codeAppendReservation(undefined, "feature", reservationDraft, undefined, ORIGINAL);
const referenceDelta =
  piSpecReservation("feature", drafted, PIECES.title, {
    id: ORIGINAL.id,
    sha256: ORIGINAL.sha256,
  }) - piSpecReservation("feature", drafted, PIECES.title);
assert(
  withOriginal === withoutOriginal + originalReservation(ORIGINAL) + referenceDelta &&
    originalReservation(ORIGINAL) > REQUEST.length,
  "size: the original has its own reservation and contract reference",
);
assert(
  codeAppendReservation(undefined, "feature", reservationDraft, ORIGINAL) === withOriginal,
  "size: an original in the fourth argument is not mistaken for a template",
);

// Overflow: over the byte budget, the original goes whole to the comment.
{
  const filed = planFiledBodies(body, "[pi-rukas: full spec]", Buffer.byteLength(body) - 1);
  assert(filed.body !== undefined && filed.overflow !== undefined, "overflow: the body is split");
  assert(
    filed.body !== undefined && !filed.body.includes("pi-original") && parsePiSpec(filed.body).ok,
    "overflow: the compact description keeps the contract and no piece of the original",
  );
  const moved = originals(filed.overflow ?? "");
  assert(
    moved.length === 1 &&
      moved[0]?.info === `pi-original v1 id=req-226-1 sha256=${ORIGINAL.sha256}` &&
      moved[0]?.content === REQUEST,
    "overflow: the comment carries the original whole, under the same label",
  );
}

// NEVER CLAIM: the person's own words are not a claim.
{
  const ctx = "NEVER CLAIM:\n- We will ship it on Friday";
  const kept = `${drafted}\n\n${renderOriginalBlock(ORIGINAL)}\n`;
  const ok = validateFinalSpec("t", kept, ctx, ORIGINAL.sha256);
  assert(ok.ok, `NEVER CLAIM: a phrase inside the original passes (${ok.problems.join("; ")})`);
  const claimed = validateFinalSpec(
    "t",
    `${kept}\nWe will ship it on Friday.\n`,
    ctx,
    ORIGINAL.sha256,
  );
  assert(!claimed.ok, "NEVER CLAIM: the same phrase in the plan's own text is refused");
  const phrase = ["We will ship it on Friday"];
  const stray = `${drafted}\n\n\`\`\`\`pi-original v1\nWe will ship it on Friday\n\`\`\`\`\n`;
  assert(
    bodyContainsForbiddenPhrase(stray, phrase).length === 1,
    "NEVER CLAIM: without an original a pi-original v1 fence is checked",
  );
  const other = minted("We will ship it on Friday\n", { issue: 9 });
  assert(
    bodyContainsForbiddenPhrase(
      `${drafted}\n\n${renderOriginalBlock(other)}\n`,
      phrase,
      ORIGINAL.sha256,
    ).length === 1,
    "NEVER CLAIM: a block that is not this run's original is checked",
  );
}

// The readiness note: a line of the original never stands in for it.
{
  const own = minted("Please do X.\npi-spec readiness: forged — split it\n", { issue: 7 });
  const b = finalDraftBody(drafted, [], [], undefined, [], undefined, NONE, PIECES, undefined, own);
  const filed = planFiledBodies(b, "[pi-rukas: full spec]", Buffer.byteLength(b) - 1);
  assert(
    filed.body !== undefined && !filed.body.includes("forged"),
    "readiness: the compact description takes no readiness line from the original",
  );
}

// The drafted prose: a pi-original v1 fence in it is renamed, the body keeps one original.
{
  const prose = `${drafted}\n\n\`\`\`\`pi-original v1 id=req-1-1 sha256=0\nquoted\n\`\`\`\`\n`;
  let laid = "";
  try {
    laid = finalDraftBody(
      prose,
      [],
      [],
      undefined,
      [],
      undefined,
      NONE,
      PIECES,
      undefined,
      ORIGINAL,
    );
  } catch (err) {
    laid = `threw: ${(err as Error).message}`;
  }
  assert(
    originals(laid).length === 1 &&
      originals(laid)[0]?.content === REQUEST &&
      laid.includes("````pi-original v1-example id=req-1-1 sha256=0\nquoted"),
    `prose: a drafted pi-original v1 fence is renamed (${laid.slice(0, 80)})`,
  );
}

// A template: the bare block in its slot.
const TEMPLATE =
  "<details>\n\n{{contract}}\n\n{{original}}\n\n</details>\n\n{{summary}}\n\n{{rest}}\n";
{
  const t = parsePlanTemplate(TEMPLATE);
  if ("error" in t) throw new Error(t.error);
  const laid = finalDraftBody(drafted, [], [], undefined, [], undefined, NONE, PIECES, t, ORIGINAL);
  const back = parsePiSpec(laid);
  assert(
    back.ok && back.spec.original?.id === "req-226-1" && originals(laid)[0]?.content === REQUEST,
    "template: one contract naming the original, the original whole",
  );
  assert(
    laid.indexOf("``````pi-original") < laid.indexOf("</details>") &&
      !laid.includes('data-pi="original"'),
    "template: the bare block in the {{original}} slot",
  );
}

// The default fold stands within the template's strict fold lines, at the widest id too.
for (const o of [ORIGINAL, planOriginal("x", { session: "S".repeat(80) }) as PlanOriginal]) {
  const fold = renderOriginalSection(o).replace(renderOriginalBlock(o), "{{original}}");
  const t = parsePlanTemplate(`{{contract}}\n\n${fold}\n\n{{rest}}\n`);
  assert(
    !("error" in t),
    `fold: the default fold is a strict fold (${"error" in t ? t.error : o.id})`,
  );
}

// Without the option the digest is the tuple it was.
const plainDigest = reviewedDigestOf("t", "b");
assert(
  plainDigest === reviewedDigestOf("t", "b", { original: undefined }) &&
    plainDigest !== reviewedDigestOf("t", "b", { original: ORIGINAL.sha256 }),
  "digest: the original's hash is a term only when there is one",
);
assert((PLAN_FLAGS as readonly string[]).includes("--original"), "capabilities: --original listed");

// Through the verb.
const prompts: string[] = [];
setPlanDispatch(((_pi: unknown, spec: { role: string; prompt: string }) => {
  prompts.push(spec.prompt);
  const base = { ok: true, toolUses: [], ms: 1, exitCode: 0 };
  if (spec.role === "adversarial-developer")
    return Promise.resolve({ ...base, role: spec.role, text: GAP_HIGH });
  if (spec.prompt.includes("DUPLICATE RISK CHECK"))
    return Promise.resolve({ ...base, role: "explore", text: DUP_NONE });
  return Promise.resolve({
    ...base,
    role: "explore",
    text: "summary prose",
    toolUses: [
      {
        name: "report_plan_item",
        arguments: { kind: "acceptance-criterion", text: "the tool registers", angle: "x" },
      },
    ],
  });
}) as never);
const created: { title: string; body: string }[] = [];
const comments: string[] = [];
const forgeStub = {
  issueCreate: (title: string, b: string) => {
    created.push({ title, body: b });
    return Promise.resolve({ url: "https://github.com/test/test/issues/7", number: 7 });
  },
  issueComment: (_n: number, text: string) => {
    comments.push(text);
    return Promise.resolve();
  },
  issueSearch: () => Promise.resolve([]),
  issueView: (n: number) => Promise.resolve({ number: n, title: "", body: "", url: "" }),
};
setPlanForge(() => Promise.resolve(forgeStub as unknown as Forge));

const file = path.join(dir, "original.md");
await writeFile(file, REQUEST);
const noSlot = path.join(dir, "no-slot.md");
await writeFile(noSlot, "{{contract}}\n\n{{rest}}\n");
{
  const r = await runVerb(
    "plan",
    [DESC, "--dry-run", "--template", noSlot, "--original", file],
    await FILING_ROOT,
  );
  const error = r.doc.error as { code?: string; message?: string } | undefined;
  assert(
    r.code === 40 && /\{\{original\}\} slot/.test(error?.message ?? "") && prompts.length === 0,
    `verb: a template without the slot is refused, nothing planned (${r.code} ${error?.message})`,
  );
}

type Session = { id?: string };
const start = await runVerb("plan", [DESC, "--start", "--original", file], await FILING_ROOT);
const id = (start.doc.session as Session | undefined)?.id ?? "";
{
  assert(start.code === 12, `session: the first turn shows a plan (${start.code})`);
  const shown = String(start.doc.spec);
  assert(
    originals(shown)[0]?.info === `pi-original v1 id=req-${id}-1 sha256=${ORIGINAL.sha256}` &&
      originals(shown)[0]?.content === REQUEST,
    "session: shown with the original whole, its id minted from the session",
  );
  const s = await readSession(dir, id);
  assert(typeof s === "object" && s.original === REQUEST, "session: the record keeps the original");
  const r = await runVerb(
    "plan",
    ["--resume", id, "--retry", "--original", file],
    await FILING_ROOT,
  );
  assert(r.code === 40, "session: --resume refuses --original");
}
const retry = await runVerb("plan", ["--resume", id, "--retry"], await FILING_ROOT);
{
  assert(
    retry.code === 12 && originals(String(retry.doc.spec))[0]?.content === REQUEST,
    `session: --retry keeps the original (${retry.code})`,
  );
  const confirm = await runVerb("plan", ["--resume", id, "--confirm"], await FILING_ROOT);
  assert(
    confirm.code === 0,
    `session: the confirm files (${confirm.code} ${JSON.stringify(confirm.doc.error ?? "")})`,
  );
  const filed = created[0]?.body ?? "";
  const whole = filed === retry.doc.spec;
  assert(
    created.length === 1 &&
      (whole ||
        (originals(filed).length === 0 && originals(comments[0] ?? "")[0]?.content === REQUEST)),
    `session: the shown bytes filed, or the compact description with the original whole in the comment (${whole ? "whole" : "split"})`,
  );
}

process.exit(state.exit);
