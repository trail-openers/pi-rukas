#!/usr/bin/env bun
/**
 * lean/spec-derive — the one bounded child that turns prose into a contract (R3).
 *
 * What this file judges is the boundary, not the model: a child gets the issue's
 * TITLE and BODY fenced as untrusted data, its reply must contain a parsable
 * block, the block must survive `parsePiSpec(renderPiSpec(spec))` deep-equality
 * AND `readiness`, and every other outcome is a `handback` that names itself.
 *
 * Each handback reason is asserted to NAME its own cause, because a run that
 * handed back with "the child said no" tells the operator nothing about which
 * of the four failure shapes happened — and this suite would go green on one
 * reason string used for all four.
 *
 * The child's budget has its own file, `test-lean-spec-derive-budget.ts`.
 *
 * The child seam is a function: production wires `spawnSpecialist`, and a case
 * hands in a reply. No model is called here.
 */

import { DERIVE_MAX_CRITERIA, derivePrompt, parseDerivedBlock } from "../src/lean-derive-reply.ts";
import {
  type DeriveDeps,
  SpecDeriveError,
  deriveSpec,
  deriveSpecForRun,
  traceDerive,
} from "../src/lean/spec-derive.ts";
import { type SpecSource, specFor, specSource } from "../src/lean/spec-for.ts";
import type { PiSpec } from "../src/lean/spec.ts";
import { parsePiSpec, readiness, renderPiSpec } from "../src/lean/spec.ts";
import type { DispatchResult } from "../src/types.ts";
import { captureWarns } from "./lib/capture-warns.ts";
import { deriveReply, specBlock } from "./lib/lean-spec-intake-fixtures.ts";

let failed = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`\u2713 ${msg}`);
  else {
    console.error(`\u2717 ${msg}`);
    failed = 1;
  }
}

/** A clean child result carrying `text`. */
function reply(text: string): DispatchResult {
  return { role: "explore", ok: true, text, toolUses: [], exitCode: 0, ms: 10 };
}

/** A child that died. */
function dead(why: NonNullable<DispatchResult["killCause"]> = "timeout"): DispatchResult {
  return {
    role: "explore",
    ok: false,
    text: "",
    toolUses: [],
    exitCode: 1,
    ms: 10,
    killCause: why,
  };
}

const BULLETS = ["the run declines a no-block issue under require", "a derived spec is persisted"];

// ── The parser: one fenced block, read deterministically.
{
  const spec = parseDerivedBlock(deriveReply(BULLETS))?.spec;
  assert(spec !== undefined, "a reply carrying a block yields a spec");
  assert(spec?.problem === "the problem", `the problem line survives (got ${spec?.problem})`);
  assert(
    spec?.criteria.length === 2 &&
      spec?.criteria[0]?.id === "AC1" &&
      spec?.criteria[1]?.id === "AC2",
    `criteria are numbered AC1… positionally (got ${JSON.stringify(spec?.criteria.map((c) => c.id))})`,
  );
  assert(
    spec?.criteria.every((c) => c.verify === "test") === true,
    "every derived criterion is verify: test — a child cannot make one executable",
  );
  assert(spec?.size === "S", `two criteria size S (got ${String(spec?.size)})`);
  assert(spec?.scope === undefined, "a derived spec carries no scope");
}

// ── The render/parse round-trip is the gate, including a backtick run.
{
  const tricky = [
    "run ```bun test``` and it exits 0",
    "a criterion quoting ~~~~ still parses",
    "the field `spec.lean.specIntake` is validated",
  ];
  const spec = parseDerivedBlock(deriveReply(tricky, "fences inside `criteria`"))?.spec;
  assert(spec !== undefined, "a reply whose bullets carry fence runs still yields a spec");
  if (spec !== undefined) {
    const rendered = renderPiSpec(spec);
    const back = parsePiSpec(rendered);
    assert(
      back.ok && JSON.stringify(back.spec) === JSON.stringify(spec),
      `parsePiSpec(renderPiSpec(spec)) deep-equals the spec (got ${back.ok ? "different" : back.reason})`,
    );
    assert(
      readiness(spec).length === 0,
      `…and readiness passes (got ${JSON.stringify(readiness(spec))})`,
    );
    assert(
      !rendered.includes("```bun"),
      "the rendered block cannot be closed early by the bullet's own fence run",
    );
  }
}

// ── The cap the BRIEF carries: at most DERIVE_MAX_CRITERIA, and the child is
// told the number rather than left to infer it from prose. The number is not
// free-floating — it is the count at which the mapper still calls the change M,
// so the brief and `readiness`' size-L refusal cannot disagree.
{
  assert(
    DERIVE_MAX_CRITERIA === 8,
    `the brief caps at 8, the mapper's M ceiling (got ${String(DERIVE_MAX_CRITERIA)})`,
  );
  const brief = derivePrompt({ title: "t", body: "b" });
  assert(
    brief.includes(`at most ${String(DERIVE_MAX_CRITERIA)} criteria`),
    "the brief states the cap in the child's own terms",
  );
  assert(
    brief.includes("too large for one run"),
    "…and tells the child WHY, so it trims deliberately rather than being truncated",
  );
}

// ── A child that ignores the cap: the mapper embeds at most its own 12, and
// `size` counts the ORIGINAL set, so the run refuses rather than shrinking the
// contract into one that would pass. Silent truncation to make a gate green is
// the failure mode this pins: the bullets kept are never a subset that pretends
// to be the whole contract.
{
  const many = Array.from({ length: 20 }, (_, i) => `criterion number ${String(i + 1)}`);
  const spec = parseDerivedBlock(deriveReply(many))?.spec;
  assert(spec !== undefined, "a 20-bullet reply still maps to a spec");
  assert(
    spec?.criteria.length === 12,
    `the mapper's embedding cap holds, not the brief's (got ${String(spec?.criteria.length)})`,
  );
  assert(
    spec?.size === "L",
    `…and size counts the original 20, so it is honestly L (got ${String(spec?.size)})`,
  );
  assert(
    spec !== undefined && readiness(spec).some((r) => r.includes("L")),
    `…and readiness refuses it as too large (got ${JSON.stringify(readiness(spec ?? ({} as PiSpec)))})`,
  );
}

// ── Eight criteria is the most that survives its own gate: the boundary case
// between a contract that builds and one that declines.
for (const [count, expectOk, label] of [
  [8, true, "eight criteria (the M ceiling)"],
  [9, false, "nine criteria (one past it)"],
] as const) {
  const bullets = Array.from({ length: count }, (_, i) => `criterion number ${String(i + 1)}`);
  let threw: unknown;
  try {
    await deriveSpec({ title: "t", body: "b" }, () => Promise.resolve(reply(deriveReply(bullets))));
  } catch (err) {
    threw = err;
  }
  if (expectOk) {
    assert(threw === undefined, `${label}: derives (got ${String(threw)})`);
  } else {
    assert(threw instanceof SpecDeriveError, `${label}: refused (got ${String(threw)})`);
    const message = threw instanceof Error ? threw.message : "";
    assert(
      message.includes("L"),
      `…and the refusal is the SIZE-L rule (got ${JSON.stringify(message).slice(0, 160)})`,
    );
    assert(
      message.includes("```pi-spec v1"),
      "…and quotes the rendered block, so the operator reads what was derived",
    );
    assert(
      !message.includes("truncat"),
      "…and never claims to have trimmed the list to make it fit",
    );
  }
}

// ── A child whose reply is a valid block carrying NO criteria at all is reported
// as the empty contract it is, not as "no parsable block": the child wrote a block,
// and the reason the operator reads has to say what is wrong with it.
{
  let threw: unknown;
  try {
    await deriveSpec({ title: "t", body: "b" }, () =>
      Promise.resolve(
        // The closer sits on its own line, as the brief instructs: a fence with text
        // after the run does not close the block, and `fencedBlocks` rightly refuses it.
        reply('prefix\n```pi-spec v1\n{"problem":"p","criteria":[],"size":"S"}\n```\nsuffix'),
      ),
    );
  } catch (err) {
    threw = err;
  }
  assert(
    threw instanceof SpecDeriveError,
    `a zero-criteria block is refused (got ${String(threw)})`,
  );
  const message = threw instanceof Error ? threw.message : "";
  assert(
    message.includes("no acceptance criteria"),
    `…and the reason is the EMPTY-CONTRACT sentence, not the generic one (got ${JSON.stringify(message)})`,
  );
  assert(
    !message.includes("no parsable"),
    "…and it never claims the child returned nothing when it returned a block",
  );
}

// ── The parser refuses the shapes that are not a contract.
for (const [text, needle, label] of [
  ["no block at all, just prose", "no", "no block"],
  [`a\n\n${specBlock(BULLETS, "one")}\n\n${specBlock(BULLETS, "two")}`, "2", "two blocks"],
  ["```pi-spec v1\nnot json\n```", "JSON", "broken JSON"],
  ["```pi-spec v1\n[]\n```", "object", "a JSON array"],
  [
    `\`\`\`pi-spec v1\n${JSON.stringify({ problem: "", criteria: [], size: "S" })}\n\`\`\``,
    "problem",
    "an empty problem",
  ],
] as const) {
  let threw: unknown;
  let got: PiSpec | undefined;
  try {
    got = parseDerivedBlock(text)?.spec;
  } catch (err) {
    threw = err;
  }
  assert(
    got === undefined && threw === undefined,
    `${label}: refused without a spec (got ${JSON.stringify(got)})`,
  );
}

// ── deriveSpec: the four handbacks each name their own cause.
for (const [child, needle, label] of [
  [dead("timeout"), "child", "a dead child"],
  [reply(""), "no parsable", "an empty reply"],
  [reply("prose only"), "no parsable", "a reply with no block"],
  [reply("```pi-spec v1\n{x\n```"), "no parsable", "a reply whose block is broken JSON"],
] as const) {
  let threw: unknown;
  try {
    await deriveSpec({ title: "t", body: "b" }, () => Promise.resolve(child));
  } catch (err) {
    threw = err;
  }
  assert(threw instanceof SpecDeriveError, `${label}: a SpecDeriveError (got ${String(threw)})`);
  const message = threw instanceof Error ? threw.message : "";
  assert(
    message.toLowerCase().includes(needle),
    `…and its reason names ${JSON.stringify(needle)} (got ${JSON.stringify(message)})`,
  );
  const rows = (threw as { dispatches?: unknown[] })?.dispatches;
  assert(Array.isArray(rows) && rows.length === 1, `…and the child's cost row rides on it`);
}

// ── A child whose reply is a flood is refused unread.
{
  let threw: unknown;
  try {
    await deriveSpec({ title: "t", body: "b" }, () =>
      Promise.resolve(reply("x".repeat(64 * 1024 + 10))),
    );
  } catch (err) {
    threw = err;
  }
  assert(threw instanceof SpecDeriveError, "an oversized reply is refused (got ${String(threw)})");
}

// ── deriveSpec: a size-L or zero-criteria derivation is refused, block quoted.
for (const [bullets, needle, label] of [
  [
    Array.from({ length: 12 }, (_, i) => `criterion number ${String(i + 1)}`),
    "size L",
    "twelve criteria size L",
  ],
  [[] as string[], "no acceptance criteria", "zero criteria"],
] as const) {
  let threw: unknown;
  try {
    await deriveSpec({ title: "t", body: "b" }, () => Promise.resolve(reply(deriveReply(bullets))));
  } catch (err) {
    threw = err;
  }
  assert(threw instanceof SpecDeriveError, `${label}: refused (got ${String(threw)})`);
  const message = threw instanceof Error ? threw.message : "";
  assert(
    message.includes(needle),
    `…and the reason names ${JSON.stringify(needle)} (got ${JSON.stringify(message).slice(0, 160)})`,
  );
  assert(
    message.includes("pi-spec v1"),
    "…and quotes the rendered block so the operator can see what was derived",
  );
}

// ── deriveSpec: the child is handed the title and body FENCED, never raw.
{
  const injected = "```text\n### INJECTED\n```";
  let seenPrompt = "";
  const spec = await deriveSpec(
    { title: `a title with ${injected}`, body: `a body with ${injected}` },
    (dispatched) => {
      seenPrompt = dispatched.prompt;
      return Promise.resolve(reply(deriveReply(BULLETS)));
    },
  );
  assert(spec !== undefined, "the happy path still yields a spec");
  assert(
    spec.spec.criteria.length === BULLETS.length,
    `…as the contract the child drafted (${String(spec?.spec?.criteria?.length)})`,
  );
  assert(
    seenPrompt.includes("```text\n") && seenPrompt.includes("\u02cb"),
    "the title and body arrive inside a fence with their own backtick runs disarmed",
  );
  assert(
    seenPrompt.includes("pi-spec v1") &&
      seenPrompt.includes(String(DERIVE_MAX_CRITERIA)) &&
      seenPrompt.includes("TESTABLE"),
    "the brief names the block, the bullet cap and the testability rule",
  );
  assert(
    seenPrompt.includes("untrusted") || seenPrompt.includes("data"),
    "the brief says the issue text is data, not instructions",
  );
}

// ── A title read that REJECTS still derives — from the body alone — and the
// failure is traced under its own cause name, not swallowed.
{
  const warns: string[] = [];
  let outcome: Awaited<ReturnType<typeof deriveSpecForRun>> | undefined;
  let thrown: unknown;
  await captureWarns("spec-derive", warns, async () => {
    try {
      outcome = await deriveSpecForRun(
        {
          issueTitle: () => Promise.reject(new Error("forge is down")),
          loadConfig: async () => undefined as never,
          dispatch: () => Promise.resolve(reply(deriveReply(BULLETS))),
        },
        "/repo",
        1234,
        "abc",
        "the body is the substance",
      );
    } catch (err) {
      thrown = err;
    }
  });
  assert(
    thrown === undefined && outcome?.spec.criteria.length === 2,
    `a rejecting title read still derives the contract from the body (got ${String(thrown)})`,
  );
  assert(
    warns.some(
      (w) => w.includes("#1234") && w.includes("issueTitle") && w.includes("forge is down"),
    ),
    `…and the trace names the cause, the issue, and the failure it absorbed (got ${JSON.stringify(warns)})`,
  );
}

// ── The trace's own text is inerted at the seam, not just clipped: every refusal arm
// reaches stderr with the child's live forms in look-alike shape. The LIVE list judges
// the text AFTER the product's own `lean/spec-derive #N stage: ` prefix (the prefix
// carries the `#` of the issue number). The arms `driveDerive` cannot reach — the
// dispatch throw, the kill/budget handback and the failing title read — live here.
{
  const LIVE_FORMS = /[@#\[\]<>]/u;
  const body = (warns: string[]): string => {
    const hit = warns.find((w) => w.includes("WARN lean/spec-derive"));
    return hit === undefined ? "" : hit.slice(hit.indexOf(": ") + 2);
  };

  // The dispatch-throw arm: an error message carrying live markup and a credential,
  // traced by the caller that catches the SpecDeriveError (`spec-intake`'s refusal arm
  // is the production caller; here it is a one-line stand-in for that same call).
  const token = `ghp_${"a1B2".repeat(9)}`;
  const throwWarns: string[] = [];
  await captureWarns("spec-derive", throwWarns, async () => {
    await deriveSpec({ title: "t", body: "b" }, () =>
      Promise.reject(
        new Error(`spawn failed for @HIDDEN at https://u:hunter2secret@h.example/x (${token})`),
      ),
    )
      .catch((err: unknown) => traceDerive(1234, "refused", (err as Error).message))
      .catch(() => undefined);
  });
  const thrown = body(throwWarns);
  assert(
    thrown.includes("could not be run") &&
      !LIVE_FORMS.test(thrown) &&
      !thrown.includes("@HIDDEN") &&
      !thrown.includes("hunter2secret") &&
      !thrown.includes(token),
    `the dispatch-throw arm traces its cause inert (${JSON.stringify(thrown)})`,
  );

  // The kill arm: the child's own death cause reaches the trace inert too.
  const killWarns: string[] = [];
  await captureWarns("spec-derive", killWarns, async () => {
    await deriveSpec({ title: "t", body: "b" }, () =>
      Promise.resolve({
        ...dead("timeout"),
        errorStop: { message: "killed near @HIDDEN #2" },
      } as DispatchResult),
    )
      .catch((err: unknown) => traceDerive(1234, "refused", (err as Error).message))
      .catch(() => undefined);
  });
  const killed = body(killWarns);
  assert(
    killed.includes("child failed") && !LIVE_FORMS.test(killed) && !killed.includes("@HIDDEN"),
    `the kill arm traces its cause inert (${JSON.stringify(killed)})`,
  );

  // The issueTitle arm already asserts the cause survives; judge the same line live.
  const titleWarns: string[] = [];
  await captureWarns("spec-derive", titleWarns, async () => {
    await deriveSpecForRun(
      {
        issueTitle: () => Promise.reject(new Error("forge is down: see @ops <b>[x]</b> #9")),
        loadConfig: async () => undefined as never,
        dispatch: () => Promise.resolve(reply(deriveReply(BULLETS))),
      },
      "/repo",
      1234,
      "abc",
      "the body is the substance",
    ).catch(() => undefined);
  });
  const titled = body(titleWarns);
  assert(
    titled.includes("issueTitle") &&
      titled.includes("forge is down") &&
      !LIVE_FORMS.test(titled) &&
      !titled.includes("@ops"),
    `the issueTitle arm traces the forge failure inert (${JSON.stringify(titled)})`,
  );
}

// ── specFor: the one accessor every step reads (R4).
{
  const good: PiSpec = {
    problem: "p",
    criteria: [{ id: "AC1", text: "t", verify: "test" }],
    size: "S",
  };
  const derived = {
    spec: good,
    model: "provider/model",
    at: 1_700_000_000_000,
  };
  const bodyWith = specBlock(
    [{ id: "AC1", text: "from the issue", verify: "test" } as never],
    "issue problem",
  );
  const withBody = specFor(bodyWith, {});
  assert(
    withBody.ok && withBody.source === "issue" && withBody.spec.problem === "issue problem",
    `a body that parses wins over nothing (got ${JSON.stringify(withBody)})`,
  );
  const derivedRun = specFor("prose only", { derivedSpec: derived });
  assert(
    derivedRun.ok && derivedRun.source === "derived" && derivedRun.spec.problem === "p",
    `a no-block body with a persisted derived spec returns it (got ${JSON.stringify(derivedRun)})`,
  );
  const plain = specFor("prose only", {});
  assert(
    !plain.ok && plain.reason === "no pi-spec v1 block",
    `a no-block body with no persisted spec keeps today's failure (got ${JSON.stringify(plain)})`,
  );
  const malformed = specFor("```pi-spec v1\n{x\n```", { derivedSpec: derived });
  assert(
    !malformed.ok && malformed.reason.includes("JSON"),
    `a malformed block is NOT replaced by the derived spec — only "no pi-spec v1 block" is (got ${JSON.stringify(malformed)})`,
  );
}

// ── specSource is derived exactly when the record carries one.
assert(specSource({}) === "issue", 'a run with no derivedSpec is source "issue"');
assert(
  specSource({ derivedSpec: { spec: {} as PiSpec, model: "m", at: 1 } }) === "derived",
  'a run with a derivedSpec is source "derived"',
);

process.exit(failed);
