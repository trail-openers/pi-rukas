#!/usr/bin/env bun
/**
 * `plan --template <file>`: a caller's layout for the planned body
 * (plan-template.ts), with stub dispatch and a stub forge:
 *
 *   each refusal              → no template, a message naming the fault; through the
 *                               verb: 40 `bad-arguments`, nothing dispatched
 *   a template that folds the → the contract in `<details>` above the prose, read
 *   contract in <details>       back from the final body, every section kept once
 *   an epic                   → no contract, its empty fold left out
 *   a session                 → the template kept in the session record: a --retry
 *                               turn lays out the same, --resume refuses
 *                               --template, the confirm files the shown bytes
 *   the digest                → changes with the template; without one it is the
 *                               tuple it was before the term
 *   capabilities              → `--template` is listed among the plan flags
 *
 * The default layout's bytes are held by test-plan-layout-default.ts.
 */

import { createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Forge } from "../src/forge.ts";
import { PLAN_FLAGS } from "../src/headless/plan.ts";
import { readSession } from "../src/headless/plan-session.ts";
import { fencedBlocks, parsePiSpec } from "../src/lean/spec.ts";
import { reviewedDigestOf } from "../src/plan-filing-claim.ts";
import { setPlanForge } from "../src/plan-filing.ts";
import { finalDraftBody } from "../src/plan-gap-disclosure.ts";
import type { PlanProvenance } from "../src/plan-provenance.ts";
import { renderProvenance } from "../src/plan-provenance.ts";
import { type PlanTemplate, parsePlanTemplate } from "../src/plan-template.ts";
import { makeAssert, runVerb } from "./headless-verb-harness.ts";
import { draftBody, draftBodyWithDescriptor } from "./lib/plan-pi-spec-fixture.ts";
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

const dir = await mkdtemp(path.join(os.tmpdir(), "plan-template-"));
process.env.PI_ENSEMBLE_PLAN_SESSION_DIR = dir;

const FOLDED = [
  "<details>",
  "<summary>Machine contract</summary>",
  "",
  "{{contract}}",
  "",
  "{{original}}",
  "",
  "</details>",
  "",
  "TEMPLATE-LAID-OUT",
  "",
  "{{summary}}",
  "",
  "{{size}}",
  "",
  "{{done_when}}",
  "",
  "{{where}}",
  "",
  "{{out_of_scope}}",
  "",
  "{{open_questions}}",
  "",
  "{{rest}}",
  "",
].join("\n");

function checked(text: string): PlanTemplate {
  const t = parsePlanTemplate(text);
  if ("error" in t) throw new Error(`the test template is refused: ${t.error}`);
  return t;
}

// Each refusal names its fault, and no template comes back.
{
  const refusals: [string, string, RegExp][] = [
    ["no contract slot", "{{summary}}\n\n{{rest}}\n", /\{\{contract\}\}/],
    ["no rest slot", "{{contract}}\n\n{{summary}}\n", /\{\{rest\}\}/],
    ["an unclosed fence", "{{contract}}\n\n```text\n{{rest}}\n", /line 3 opens a markdown block/],
    ["an unclosed comment", "{{contract}}\n\n<!-- note\n\n{{rest}}\n", /line 3 carries "<"/],
    ["a pi-spec v1 fence", "```pi-spec v1\n{}\n```\n\n{{contract}}\n\n{{rest}}\n", /line 1 opens a markdown block/],
    [
      "a pi-original fence",
      "{{contract}}\n\n````text pi-original v1\nx\n````\n{{rest}}\n",
      /line 3 opens a markdown block/,
    ],
    [
      "a provenance marker",
      '{{contract}}\n\n{{rest}}\n\n<!-- pi-rukas:provenance v1 plan-session="x" -->\n',
      /line 5 carries "<"/,
    ],
    [
      "a slot inside a fence",
      "{{contract}}\n\n```\n{{summary}}\n```\n\n{{rest}}\n",
      /line 3 opens a markdown block/,
    ],
    ["a slot inside a comment", "{{contract}}\n\n<!--\n{{summary}}\n-->\n\n{{rest}}\n", /line 3 carries "<"/],
    [
      "prose above the contract",
      "{{summary}}\n\n{{contract}}\n\n{{rest}}\n",
      /\{\{summary\}\} stands above/,
    ],
    [
      "prose above the original",
      "{{contract}}\n\n{{rest}}\n\n{{original}}\n",
      /\{\{rest\}\} stands above/,
    ],
    ["an unknown slot", "{{contract}}\n\n{{body}}\n\n{{rest}}\n", /unknown slot/],
    ["a repeated slot", "{{contract}}\n\n{{rest}}\n\n{{rest}}\n", /twice/],
    [
      "a slot inside a line",
      "{{contract}}\n\nsee {{summary}} here\n\n{{rest}}\n",
      /line of its own/,
    ],
    ["a BOM", "\uFEFF{{contract}}\n\n{{rest}}\n", /BOM/],
    ["a lone CR", "Intro\r~~~~\n\n{{contract}}\n\n{{rest}}\n", /lone CR/],
    ["a format character", "{{contract}}\n\na\u200bb\n\n{{rest}}\n", /U\+200B/],
  ];
  for (const [name, text, why] of refusals) {
    const t = parsePlanTemplate(text);
    const error = "error" in t ? t.error : "";
    assert(error !== "" && why.test(error), `refused: ${name} (${error || "accepted"})`);
  }
  assert(!("error" in parsePlanTemplate(FOLDED)), "the folded template is accepted");
  const crlf = parsePlanTemplate(FOLDED.replace(/\n/g, "\r\n"));
  assert(
    !("error" in crlf) && crlf.sha256 === checked(FOLDED).sha256,
    "the hash is over LF-joined text",
  );
}

const PROVENANCE: PlanProvenance = {
  line: "Planned by the template test",
  marker: { "plan-session": "template-test" },
};
const CRITERIA = ["the planner fills the template", "a dry run never files"];
const NONE = { risk: undefined, sourceIssue: undefined };

/** The `## ` headings of a body, outside fences. */
function headings(body: string): string[] {
  return body.split("\n").filter((l) => /^## /.test(l));
}

// A template that folds the contract in <details>: the block stays the one live
// contract, above every prose part, read back from the final body.
{
  const drafted = draftBodyWithDescriptor(CRITERIA, "fill a caller's layout");
  const piSpec = { type: "feature" as const, title: "Plan body: a caller's layout" };
  const plain = finalDraftBody(drafted, [], [], undefined, [], PROVENANCE, NONE, piSpec);
  const laid = finalDraftBody(
    drafted,
    [],
    [],
    undefined,
    [],
    PROVENANCE,
    NONE,
    piSpec,
    checked(FOLDED),
  );
  const back = parsePiSpec(laid);
  const plainBack = parsePiSpec(plain);
  assert(back.ok, `folded: the block reads back (${back.ok ? "" : back.reason})`);
  assert(
    back.ok && plainBack.ok && JSON.stringify(back.spec) === JSON.stringify(plainBack.spec),
    "folded: the same contract as the default layout",
  );
  assert(
    fencedBlocks(laid)
      .filter((b) => b.info.startsWith("pi-spec"))
      .map((b) => b.info)
      .join() === "pi-spec v1",
    "folded: one contract fence, its info exactly pi-spec v1",
  );
  const at = (s: string) => laid.indexOf(s);
  assert(
    at("<details>") < at("```pi-spec v1") &&
      at("```pi-spec v1") < at("</details>") &&
      at("</details>") < at("TEMPLATE-LAID-OUT") &&
      at("TEMPLATE-LAID-OUT") < at("## Summary") &&
      at("## Summary") < at("## Acceptance criteria") &&
      at("## Acceptance criteria") < at("## References") &&
      at("## Out of scope") < at("## Open Questions") &&
      at("## Open Questions") < at("## Test surface"),
    "folded: the contract inside <details>, then the prose in the template's order",
  );
  assert(
    laid.startsWith("_Planned by the template test_\n\n<details>") &&
      laid.trimEnd().endsWith("-->"),
    "folded: the provenance wrapped around the whole, the marker last",
  );
  assert(
    // The summary the contract states stands in for the drafted context section.
    JSON.stringify(headings(laid).sort()) ===
      JSON.stringify(
        headings(plain)
          .map((h) => (h === "## Context & motivation" ? "## Summary" : h))
          .sort(),
      ),
    `folded: every section of the default body is kept once (${headings(laid).join(" | ")})`,
  );
  assert(!laid.includes("{{"), "folded: no slot is left in the body");
}

// An epic: no contract, and the empty slot takes its line with it.
{
  const laid = finalDraftBody(
    draftBody(CRITERIA),
    [],
    [],
    undefined,
    [],
    undefined,
    NONE,
    { type: "epic", title: "Layouts" },
    checked(FOLDED),
  );
  assert(!parsePiSpec(laid).ok, "epic: no contract block");
  assert(
    laid.startsWith("TEMPLATE-LAID-OUT\n") && !laid.includes("<details>"),
    "epic: the fold of the empty contract and original slots is left out whole",
  );
}

// The digest changes with the template, and without one it is the old tuple.
{
  const a = checked(FOLDED);
  const b = checked(FOLDED.replace("TEMPLATE-LAID-OUT", "ANOTHER LAYOUT"));
  const none = reviewedDigestOf("t", "body");
  assert(
    none !== reviewedDigestOf("t", "body", { template: a.sha256 }),
    "digest: a template changes it",
  );
  assert(
    reviewedDigestOf("t", "body", { template: a.sha256 }) !==
      reviewedDigestOf("t", "body", { template: b.sha256 }),
    "digest: another template changes it again",
  );
  const old = createHash("sha256")
    .update(
      JSON.stringify([
        "plan-reviewed-v3",
        "t",
        "body",
        "[]",
        JSON.stringify(renderProvenance(undefined)),
        "",
      ]),
    )
    .digest("hex")
    .slice(0, 16);
  assert(none === old, "digest: without a template it is the tuple it was before");
}

assert((PLAN_FLAGS as readonly string[]).includes("--template"), "capabilities: --template listed");

// Through the verb, in a session.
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
const forgeStub = {
  issueCreate: (title: string, body: string) => {
    created.push({ title, body });
    return Promise.resolve({ url: "https://github.com/test/test/issues/7", number: 7 });
  },
  issueSearch: () => Promise.resolve([]),
  issueView: (n: number) => Promise.resolve({ number: n, title: "", body: "", url: "" }),
};
setPlanForge(() => Promise.resolve(forgeStub as unknown as Forge));

const good = path.join(dir, "layout.md");
await writeFile(good, FOLDED);
const bad = path.join(dir, "no-contract.md");
await writeFile(bad, "{{summary}}\n\n{{rest}}\n");

{
  const r = await runVerb("plan", [DESC, "--dry-run", "--template", bad], await FILING_ROOT);
  const error = r.doc.error as { code?: string; message?: string } | undefined;
  assert(
    r.code === 40 &&
      error?.code === "bad-arguments" &&
      /\{\{contract\}\}/.test(error.message ?? ""),
    `verb: a refused template exits 40 bad-arguments (${r.code} ${error?.message})`,
  );
  assert(prompts.length === 0, "verb: a refused template plans nothing");
  const s = await runVerb("plan", [DESC, "--start", "--template", bad], await FILING_ROOT);
  assert(
    s.code === 40 && prompts.length === 0,
    "verb: --start with a refused template plans nothing",
  );
}

type Session = { id?: string; turn?: number };
const start = await runVerb("plan", [DESC, "--start", "--template", good], await FILING_ROOT);
const id = (start.doc.session as Session | undefined)?.id ?? "";
{
  assert(start.code === 12, `session: the first turn shows a plan (${start.code})`);
  const spec = String(start.doc.spec);
  assert(
    spec.includes("TEMPLATE-LAID-OUT\n") && parsePiSpec(spec).ok,
    "session: shown in the template",
  );
  const s = await readSession(dir, id);
  assert(typeof s === "object" && s.template === FOLDED, "session: the record keeps the template");
}
{
  const r = await runVerb(
    "plan",
    ["--resume", id, "--retry", "--template", good],
    await FILING_ROOT,
  );
  assert(
    r.code === 40 && (r.doc.error as { code?: string })?.code === "bad-arguments",
    "session: --resume refuses --template",
  );
}
const retry = await runVerb("plan", ["--resume", id, "--retry"], await FILING_ROOT);
{
  assert(retry.code === 12, `session: --retry shows a plan (${retry.code})`);
  assert(
    String(retry.doc.spec).includes("TEMPLATE-LAID-OUT\n"),
    "session: --retry keeps the template",
  );
  const confirm = await runVerb("plan", ["--resume", id, "--confirm"], await FILING_ROOT);
  assert(
    confirm.code === 0,
    `session: the confirm files (${confirm.code} ${JSON.stringify(confirm.doc.error ?? "")})`,
  );
  assert(
    created.length === 1 && created[0]?.body === retry.doc.spec,
    "session: the shown bytes filed",
  );
}

process.exit(state.exit);
