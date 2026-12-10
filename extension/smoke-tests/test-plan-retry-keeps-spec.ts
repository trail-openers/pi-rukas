#!/usr/bin/env bun
/**
 * #2940 second micro-fix (F1) — what the retried create CARRIES.
 *
 * The final review found `compactBodies` shed to `kept = 0` unconditionally, with no
 * floor arm: for wide criteria the retried description was the pointer line plus an
 * EMPTY block, so the contract lived only in the overflow comment — against the
 * binding rule that the `pi-spec v1` block and the first criteria never leave the
 * body. So the shed now walks the levels from the widest and stops at the FIRST one
 * whose assembled description still carries a fitting block within the byte budget;
 * when no level can do that (or the body has no block / no criteria section to
 * compact toward) the retry re-sends the ORIGINAL description beside the same
 * overflow comment, and never a pointer-only description.
 *
 * Rows feed a refused create through the filing seam, so what is asserted are the
 * bytes a real create received.
 */
import { fileIssue } from "../src/plan-filing.ts";
import {
  COMPACT_CRITERIA_MAX,
  DEFAULT_PLAN_BODY_BYTES,
  planBodyBytes,
  utf8Bytes,
} from "../src/plan-body-budget.ts";
import type { Forge } from "../src/forge.ts";
import { overflowMarker } from "../src/forge-overflow.ts";
import { parsePiSpec } from "../src/lean/spec.ts";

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

/** An executor-shaped rejection: the CLI wrote a page on stdout and exited 1. */
function pageRejection(page: string, code = 1): unknown {
  const e = new Error("Command failed") as Error & {
    stdout?: string;
    stderr?: string;
    code?: number;
  };
  e.stdout = page;
  e.stderr = "";
  e.code = code;
  return e;
}

interface Rec {
  title: string;
  body: string;
}
function scriptedForge(opts: {
  creates: ({ ok: true } | { ok: false; error: unknown })[];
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
      return Promise.resolve("https://github.com/test/test/issues/1#note_1");
    },
  } as unknown as Forge;
  return { forge, created, comments };
}

const { mkdtemp } = await import("node:fs/promises");
const { tmpdir } = await import("node:os");
/** The project the rows file into: a scratch tree, never the checkout under test. */
const repo = await mkdtemp(`${tmpdir()}/plan-2940-retry-`);
const resolver = (forge: Forge) => () => Promise.resolve(forge);

const FENCE = "```pi-spec v1";

/** The machine block, with `n` criteria each ~`len` chars wide. */
function specJson(n: number, len: number): string {
  return JSON.stringify({
    problem: "The proxy refuses the plan's description and the retry must send less.",
    criteria: Array.from({ length: n }, (_unused, i) => ({
      id: `AC${String(i + 1)}`,
      text: `criterion ${String(i)} `.padEnd(len, "x"),
      verify: "test",
    })),
    size: "M",
  });
}

/** A drafted body: a block, a scope section and a criteria section. */
function drafted(opts: {
  criteria: number;
  criterionBytes: number;
  scope?: number;
  block?: number;
  /** The block's criteria count when it differs from the section's. */
  provenance?: boolean;
}): string {
  const scope = opts.scope ?? 1200;
  const blockN = opts.block ?? opts.criteria;
  return [
    ...(opts.provenance
      ? ["_Commissioned by the operator for a compiled /plan run._", ""]
      : []),
    "## Spec (pi-spec v1)",
    "",
    FENCE,
    specJson(blockN, opts.criterionBytes),
    "```",
    "",
    ...(scope > 0 ? ["## Context & motivation", "", "s".repeat(scope), ""] : []),
    "## Acceptance criteria",
    "",
    ...Array.from(
      { length: opts.criteria },
      (_unused, i) => `- criterion ${String(i)} ${"c".repeat(opts.criterionBytes - 14)}`,
    ),
    ...(opts.provenance
      ? ["", "<!-- pi-rukas:provenance v1 commissioned-by=operator run=2940 -->"]
      : []),
  ].join("\n");
}

/** A drafted body with NEITHER a pi-spec block NOR a criteria section. */
const NO_CONTRACT = `## Context & motivation\n\n${"n".repeat(4200)}`;

// ------------------------------------------------- (a) wide criteria keep the block

{
  // The reproduced defect: eight criteria ~220 chars wide, a scope section present.
  // The shed used to run to `kept = 0`, so the retried description was a pointer line
  // and an empty block — the contract lived only in the comment. The retry must still
  // carry a parseable block with AT MOST the cap's criteria, inside the budget.
  const body = drafted({ criteria: 8, criterionBytes: 220 });
  const { forge, created, comments } = scriptedForge({
    creates: [{ ok: false, error: pageRejection(HTML_403, 1) }, { ok: true }],
  });
  const r = await fileIssue(repo, "Wide criteria refused", body, resolver(forge));
  assert(created.length === 2, `row a: one classified refusal made 2 creates (${created.length})`);
  assert(r.url !== undefined, "row a: the retried filing landed");
  const retry = created[1]?.body ?? "";
  assert(
    retry.includes(FENCE),
    "row a: the retried description STILL carries the pi-spec v1 fence",
  );
  const parsed = parsePiSpec(retry);
  assert(parsed.ok === true, `row a: the retried block parses (${parsed.ok ? "" : parsed.error})`);
  const n = parsed.ok ? parsed.spec.criteria.length : -1;
  assert(
    n >= 1 && n <= COMPACT_CRITERIA_MAX,
    `row a: the block carries between 1 and the cap's criteria (${String(n)})`,
  );
  assert(
    utf8Bytes(retry) <= planBodyBytes(),
    `row a: the retried description fits the budget (${String(utf8Bytes(retry))} <= ${String(
      planBodyBytes(),
    )})`,
  );
  assert(
    Buffer.byteLength(retry) < Buffer.byteLength(body),
    `row a: it is smaller than the refused description (${String(Buffer.byteLength(retry))} < ${String(
      Buffer.byteLength(body),
    )})`,
  );
  assert(
    comments.length === 1 && comments[0]?.startsWith(overflowMarker()) === true,
    `row a: the full text travelled as ONE marked comment (${comments.length})`,
  );
  assert(
    comments[0]?.includes("criterion 7") === true,
    "row a: the comment holds the criteria the description dropped",
  );
}

// --------------------------------- (b) no block and no criteria: the original is sent

{
  // Nothing to compact TOWARD: a description assembled from an absent block and an
  // absent criteria section is a pointer line, and a pointer line is never a contract.
  // So the retry is the SAME pair the first send carried — and it is still only sent
  // for a classified 403/413.
  const { forge, created, comments } = scriptedForge({
    creates: [{ ok: false, error: pageRejection(HTML_403, 1) }, { ok: true }],
  });
  const r = await fileIssue(repo, "No contract section refused", NO_CONTRACT, resolver(forge));
  assert(created.length === 2, `row b: a classified 403 made 2 creates (${created.length})`);
  assert(r.url !== undefined, "row b: the retried filing landed");
  assert(
    created[1]?.body === NO_CONTRACT,
    "row b: the retried description is the ORIGINAL — never a pointer-only description",
  );
  assert(
    created[1]?.body.includes("[pi-rukas: the full spec is the issue's first comment") === false,
    "row b: the retry carries no pointer line of its own",
  );
  assert(
    comments.length === 1 && comments[0]?.startsWith(overflowMarker()) === true,
    `row b: the overflow comment is unchanged (${comments.length})`,
  );
}

{
  // The load-bearing negative beside row b: the same body with an UNCLASSIFIED error
  // is never retried, so the "2 creates" above is a property of the classified 403/413.
  const { forge, created } = scriptedForge({
    creates: [{ ok: false, error: new Error("gh: backend exploded") }, { ok: true }],
  });
  const r = await fileIssue(repo, "No contract generic error", NO_CONTRACT, resolver(forge));
  assert(created.length === 1, `row b: an unclassified error made ONE create (${created.length})`);
  assert(
    r.failure?.reason === "create-error",
    `row b: and reports create-error (got ${String(r.failure?.reason)})`,
  );
}

{
  // 413 is the other classified size refusal; row b's rule holds for it too.
  const { forge, created } = scriptedForge({
    creates: [{ ok: false, error: pageRejection("<html>413 Request Entity Too Large</html>", 1) }, { ok: true }],
  });
  await fileIssue(repo, "No contract refused 413", NO_CONTRACT, resolver(forge));
  assert(created.length === 2, `row b: a classified 413 made 2 creates (${created.length})`);
  assert(created[1]?.body === NO_CONTRACT, "row b: the 413 retry also re-sends the original");
}

// ---------------------------------------------- (c) an already-compact pair is re-sent

{
  // The first send was itself over budget, so `planFiledBodies` already produced the
  // compact + overflow pair. The retry has one compaction level to offer and re-sends
  // THAT pair — the same description, one create each, one comment.
  const body = drafted({ criteria: 12, criterionBytes: 400, block: 12 });
  assert(
    utf8Bytes(body) > DEFAULT_PLAN_BODY_BYTES,
    `row c: the fixture is over the budget so the first send is compact (${String(utf8Bytes(body))})`,
  );
  const { forge, created, comments } = scriptedForge({
    creates: [{ ok: false, error: pageRejection(HTML_403, 1) }, { ok: true }],
  });
  const r = await fileIssue(repo, "Already compact refused", body, resolver(forge));
  assert(created.length === 2, `row c: the compact first send was retried once (${created.length})`);
  assert(r.url !== undefined, "row c: and it landed");
  assert(
    created[0]?.body === created[1]?.body,
    "row c: the retry re-sends the SAME compact description the first send carried",
  );
  assert(comments.length === 1, "row c: with its one overflow comment");
  assert(
    (created[1]?.body ?? "").includes(FENCE),
    "row c: the re-sent description still carries the block",
  );
}

// --------------------------- (d) a block that cannot fit: the original is re-sent

{
  // The block's own JSON is larger than the whole budget, so NO level — not even 0
  // criteria — yields a description that carries the block within budget. Filing the
  // shed would file a pointer with no contract, so the retry re-sends the ORIGINAL
  // description (the fence is in it) beside the same comment.
  process.env.PI_ENSEMBLE_PLAN_BODY_BYTES = "700";
  try {
    const body = drafted({ criteria: 6, criterionBytes: 260 });
    assert(
      utf8Bytes(body) > planBodyBytes(),
      `row d: the fixture is over the tight budget (${String(utf8Bytes(body))} > ${String(planBodyBytes())})`,
    );
    const { forge, created, comments } = scriptedForge({
      creates: [{ ok: false, error: pageRejection(HTML_403, 1) }, { ok: true }],
    });
    const r = await fileIssue(repo, "Block cannot fit", body, resolver(forge));
    assert(created.length === 2, `row d: the classified refusal was retried once (${created.length})`);
    assert(r.url !== undefined, "row d: and the retried filing landed");
    assert(
      created[1]?.body === body,
      "row d: the retry re-sends the ORIGINAL description, not a pointer-only one",
    );
    assert(
      (created[1]?.body ?? "").includes(FENCE),
      "row d: the re-sent description contains the fence — it is not a pointer line",
    );
    assert(
      comments.length === 1 && comments[0]?.startsWith(overflowMarker()) === true,
      `row d: the overflow comment is the same one (${comments.length})`,
    );
  } finally {
    delete process.env.PI_ENSEMBLE_PLAN_BODY_BYTES;
  }
}

console.log(exitCode === 0 ? "\nOK" : "\nFAILURES");
process.exit(exitCode);
