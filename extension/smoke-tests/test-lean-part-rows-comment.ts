#!/usr/bin/env bun
/**
 * test-lean-part-rows-comment — the parts of the issue no test checks reach the PR by the review's own
 * step, on every path that ends the review, and only there.
 *
 * One review, two parts of a two criterion issue: the reviewer breaks one part of each criterion, and
 * the judge finds the first held by a test and the second seen by none.
 *
 *  - (READY) a clean certificate with the land switch on: the parts go in a comment of their own,
 *    which holds the exact row of the unseen part, and neither the held part nor its test; the counts
 *    line says one part has a test; the findings comment the PR is marked ready with holds no part;
 *  - (REFUSED PARTS) the forge refuses the parts comment: the findings comment is still posted, the PR
 *    still marked ready, and the review ends as before;
 *  - (WITHHELD) the same rows under a certificate withheld by a manual criterion: the PR is not marked
 *    ready, and a comment of its own holds the same row and not the held part;
 *  - (SHADOW) with the land switch off nothing is posted, on the withheld path and when no certificate
 *    could be made; with it on, the rows reach the PR on that path too;
 *  - (REPAIR) a proven regression buys a repair: nothing is posted, and the repair child's brief, read
 *    from the outcome as the record loads it, holds the unseen part and its probe, not the held part;
 *  - (FAILED POST) a comment that cannot be posted is tried once more, and the review ends as before;
 *  - (ONCE) a comment that already holds the parts of this head is not posted again; another head's
 *    is no reason to skip, and a read of the comments that fails does not stop the post;
 *  - (RECORD) the rows ride the review's outcome, and the state loader accepts it;
 *  - (FOLD) two breaks of one part are one part, unseen when either is; a part held by every break is a
 *    count; not judged and refused breaks are counts with no words; a criterion with no part judged is
 *    counted; refused rows past the record's cap are counted too; no unseen part, no text at all.
 */
import { PARTS_LEAD, partsComment, postParts } from "../src/lean-direct-parts-comment.ts";
import { type PartRow, partsField } from "../src/lean-direct-parts-record.ts";
import type { PartPlant } from "../src/lean-direct-parts.ts";
import { directRepairPrompt, directRepairVisit } from "../src/lean-direct-repair.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { specFor } from "../src/lean/spec-for.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { gated, issue } from "./lib/lean-direct-certificate-run-rig.ts";
import { A_FINDING, GUARD_CHECK, G_FINDING } from "./lib/lean-direct-proof-fix-fixture.ts";
import { REGRESSION_CHECK, direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

const AC1 = "Each name's addresses are kept in the resolver's order";
const AC2 = "An empty answer from the resolver is reported as no address, not as an error";
const criteria = [
  { id: "AC1", text: AC1, verify: "test" as const },
  { id: "AC2", text: AC2, verify: "test" as const },
];
const BODY = issue(criteria);
const WITH_MANUAL = issue([...criteria, { id: "AC3", text: "The docs say so", verify: "manual" }]);

const LIB = [
  "pub fn resolve(v: &mut Vec<u32>) -> Result<Vec<u32>, String> {",
  "    if v.is_empty() { return Ok(vec![]); }",
  "    v.sort();",
  "    Ok(v.clone())",
  "}",
  "",
].join("\n");
const probe = (word: string) =>
  `#[cfg(test)]\nmod probe_${word} {\n    #[test]\n    fn t() { assert!(super::resolve(&mut vec![]).is_ok()); }\n}\n`;
const plant = (criterion: string, old: string, broken: string, word: string) =>
  JSON.stringify({
    criterion,
    file: "src/lib.rs",
    old,
    new: broken,
    probe_file: "src/lib.rs",
    probe: `plants/${word}.rs`,
  });
const FILES = {
  "plants/order.json": plant("AC1", "v.sort();", "v.reverse();", "order"),
  "plants/order.rs": probe("order"),
  "plants/empty.json": plant("AC2", "return Ok(vec![]);", 'return Err("none".into());', "empty"),
  "plants/empty.rs": probe("empty"),
};
const HELD_PART = "a list not already in the resolver's order";
const UNSEEN_PART = "an empty answer";
const PLANTS = [
  `PLANT: AC1 | ${HELD_PART} | plants/order.json`,
  `- PLANT: AC2 | ${UNSEEN_PART} | plants/empty.json`,
];
const ROW = `- AC2, "${AC2}": the part "an empty answer" has no test in tehas-adapter-api.`;

/** The judge: the order part is held by a test of the package, the empty answer by none. */
const judgeParts = async (plants: readonly PartPlant[], _at?: unknown): Promise<PartRow[]> =>
  plants.map((p) =>
    p.row.criterion === "AC1"
      ? {
          ...p.row,
          class: "held",
          why: "held by resolve::tests::keeps_order",
          package: "tehas-adapter-api",
        }
      : { ...p.row, class: "unseen", why: "no test went red", package: "tehas-adapter-api" },
  );

interface Ask {
  body?: string;
  findings?: string[];
  checks?: object;
  failPost?: true;
  /** The forge refuses a comment that holds the parts. */
  refuseParts?: true;
  /** The land switch is left unset. */
  shadow?: true;
  /** No certificate can be made: the direct step's gate record cannot be read once the review is done. */
  noCertificate?: true;
}

async function review(o: Ask) {
  const listed: string[] = [];
  const posted: string[] = [];
  let tries = 0;
  let steps: unknown[] = [];
  let judged = false;
  const r = await direct(
    reviewer(
      { ...FILES, ...(o.checks ?? {}) },
      [...(o.findings ?? []), ...PLANTS, "REVIEW: DONE"].join("\n"),
    ),
    {
      fetchIssueBody: async () => o.body ?? BODY,
      loadConfig: async () => ({ ...defaultConfig(), autoMerge: true }),
      readyPr: async (_root: string, _pr: number, note: string) => {
        listed.push(note);
        return undefined;
      },
      commentPr: async (_root: string, _pr: number, body: string) => {
        tries++;
        if (o.failPost) throw new Error("the forge said no");
        if (o.refuseParts && body.includes(PARTS_LEAD)) throw new Error("public text refused");
        posted.push(body);
      },
      readComments: async () => [...posted],
      judgeParts: async (plants, at) => {
        judged = true;
        return judgeParts(plants, at);
      },
    },
    (root) => {
      put(root, "src/lib.rs", LIB);
      git(root, "add", "-A");
      git(root, "commit", "-q", "-m", "feat: a resolver");
      git(root, "push", "-q", "origin", "main");
    },
    (ctx) => {
      gated()(ctx);
      const published = ctx.steps.findLast((s) => s.state === "publish")?.outcome;
      if (published !== undefined) published.prUrl = "https://github.com/o/r/pull/42";
      steps = ctx.steps;
      const delivered = ctx.steps.findLast((s) => s.state === "direct")?.outcome;
      if (o.noCertificate && delivered !== undefined) {
        // Read once after the judge ran, it throws: the certificate cannot be made.
        const record = delivered.directVerify;
        let thrown = false;
        Object.defineProperty(delivered, "directVerify", {
          configurable: true,
          enumerable: true,
          get() {
            if (!judged || thrown) return record;
            thrown = true;
            throw new Error("the gate record cannot be read");
          },
        });
      }
    },
    o.shadow ? {} : { PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" },
  );
  return { r, listed, posted, tries, steps };
}

// (READY)
{
  const { r, listed, posted } = await review({});
  const text = posted[0] ?? "";
  assert(
    posted.length === 1 && text.split("\n").includes(ROW),
    `(READY) a comment of its own holds the exact row of the unseen part (${JSON.stringify(posted)}; ${r.outcome?.reason ?? r.threw?.message})`,
  );
  assert(
    !text.includes(HELD_PART) && !text.includes("keeps_order"),
    "(READY) the held part and its test are not named",
  );
  assert(
    text.includes("Also checked: 1 part has a test that fails when the part is broken;"),
    `(READY) the held part is a count (${text})`,
  );
  assert(
    listed.length === 1 && !(listed[0] ?? "").includes(PARTS_LEAD),
    `(READY) the PR is marked ready, and its findings comment holds no part (${JSON.stringify(listed)})`,
  );
  // (RECORD)
  const rows = r.outcome?.directParts ?? [];
  assert(
    rows.map((p) => `${p.criterion}:${p.class}`).join() === "AC1:held,AC2:unseen" &&
      outcomeProblem({ ...r.outcome }, "review") === undefined,
    `(RECORD) the rows ride the review's outcome (${JSON.stringify(rows)})`,
  );
}

// (REFUSED PARTS)
{
  const { r, listed, posted, tries } = await review({
    findings: [G_FINDING],
    checks: { "proof-checks/g.sh": GUARD_CHECK },
    refuseParts: true,
  });
  assert(
    listed.length === 1 &&
      (listed[0] ?? "").includes("a is 2") &&
      !(listed[0] ?? "").includes(PARTS_LEAD) &&
      posted.length === 0,
    `(REFUSED PARTS) the findings comment is posted though the parts are refused (${JSON.stringify(listed)})`,
  );
  assert(
    r.threw === undefined && r.outcome?.kind === "done" && tries === 2,
    `(REFUSED PARTS) the refusal is tried once more and changes nothing (${tries}; ${r.threw?.message})`,
  );
}

// (WITHHELD)
{
  const { r, listed, posted } = await review({ body: WITH_MANUAL });
  const cause = r.outcome?.directCertificate?.causes.join() ?? "";
  assert(
    cause.includes("manual-criterion") && listed.length === 0,
    `(WITHHELD) the certificate is withheld and the PR is not marked ready (${cause})`,
  );
  assert(
    posted.length === 1 &&
      (posted[0] ?? "").split("\n").includes(ROW) &&
      !(posted[0] ?? "").includes(HELD_PART),
    `(WITHHELD) a comment of its own holds the same row, and not the held part (${JSON.stringify(posted)})`,
  );
}

// (SHADOW)
{
  const off = await review({ body: WITH_MANUAL, shadow: true });
  assert(
    off.r.outcome?.kind === "done" && off.posted.length === 0 && off.listed.length === 0,
    `(SHADOW) the land switch off posts nothing on the withheld path (${JSON.stringify(off.posted)})`,
  );
  const lost = await review({ noCertificate: true, shadow: true });
  assert(
    lost.r.outcome?.directCertificate === undefined && lost.posted.length === 0,
    `(SHADOW) the land switch off posts nothing when no certificate is made (${JSON.stringify(lost.posted)}; ${lost.r.threw?.message})`,
  );
  const on = await review({ noCertificate: true });
  assert(
    on.r.outcome?.directCertificate === undefined &&
      on.posted.length === 1 &&
      (on.posted[0] ?? "").split("\n").includes(ROW),
    `(SHADOW) with the switch on, the rows reach the PR when no certificate is made (${JSON.stringify(on.posted)}; ${on.r.threw?.message})`,
  );
}

// (REPAIR)
{
  const { r, listed, posted, steps } = await review({
    findings: [A_FINDING],
    checks: { "proof-checks/a.sh": REGRESSION_CHECK },
  });
  assert(
    r.outcome?.proofBlocking?.length === 1 && listed.length === 0 && posted.length === 0,
    `(REPAIR) a bought repair posts nothing (${listed.length} ready, ${posted.length} posted; ${r.outcome?.reason})`,
  );
  const log = [
    ...(steps as never[]),
    {
      key: "7:review:0",
      state: "review",
      startedAt: 3,
      outcome: buildOutcome({ ...r.outcome }, "review"),
    },
  ] as never[];
  const visit = directRepairVisit(log, "7:direct:1");
  const read = specFor(BODY, { baseSha: "", branch: "" } as never);
  const brief =
    visit === undefined || !read.ok
      ? ""
      : directRepairPrompt({
          issue: 7,
          worktree: "/wt",
          head: visit.head,
          spec: read.spec,
          rows: visit.rows,
          ...(visit.parts === undefined ? {} : { parts: visit.parts }),
        });
  assert(
    brief.includes("## Parts of the issue that no test checks") &&
      brief.includes(UNSEEN_PART) &&
      brief.includes("mod probe_empty") &&
      !brief.includes(HELD_PART),
    `(REPAIR) the repair child's brief holds the unseen part and its probe (${brief.slice(-900)})`,
  );
}

// (FAILED POST)
{
  const { r, tries } = await review({ body: WITH_MANUAL, failPost: true });
  assert(
    r.threw === undefined && r.outcome?.kind === "done" && tries === 2,
    `(FAILED POST) a failed post is tried once more and changes nothing (${tries}; ${r.threw?.message})`,
  );
}

// (ONCE)
{
  const HEAD = "c".repeat(40);
  const ctx = { repoRoot: "/r", steps: [] as never[] };
  const pr = [{ key: "7:publish:0", state: "publish", outcome: { prUrl: "https://x/o/r/pull/9" } }];
  ctx.steps = pr as never[];
  const body = partsComment([
    { criterion: "AC2", text: AC2, part: UNSEEN_PART, class: "unseen", why: "" },
  ]);
  const posts = async (comments: () => Promise<string[]>): Promise<string[]> => {
    const out: string[] = [];
    await postParts(
      ctx,
      { commentPr: async (_r, _n, b) => void out.push(b), readComments: comments } as never,
      body,
      HEAD,
    );
    return out;
  };
  const process_ = process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND;
  process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = "1";
  const first = await posts(async () => []);
  const again = await posts(async () => ["an unrelated comment", ...first]);
  const other = await posts(async () => [(first[0] ?? "").replace(HEAD, "d".repeat(40))]);
  const unread = await posts(async () => {
    throw new Error("the forge did not answer");
  });
  if (process_ === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_LEAN_DIRECT_LAND");
  else process.env.PI_ENSEMBLE_LEAN_DIRECT_LAND = process_;
  assert(
    first.length === 1 && again.length === 0 && other.length === 1 && unread.length === 1,
    `(ONCE) this head's parts are posted once; another head's and an unread list do not stop a post (${[first, again, other, unread].map((x) => x.length).join()})`,
  );
}

// (FOLD)
{
  const row = (part: string, c: PartRow["class"], criterion = "AC1"): PartRow => ({
    criterion,
    text: criterion === "AC1" ? AC1 : AC2,
    part,
    class: c,
    why: "",
    package: "tehas-core",
  });
  const rows = [
    row("the order", "held"),
    row("The order", "unseen"),
    row("a tie", "held"),
    row("a secret part", "not-judged", "AC2"),
    row("another", "refused", "AC2"),
  ];
  const text = partsComment(rows, ["AC1", "AC2", "AC3"]);
  assert(
    text.split("\n").filter((l) => l.startsWith("- ")).length === 1 &&
      text.includes('the part "The order" has no test in tehas-core.') &&
      text.endsWith(
        "Also checked: 1 part has a test that fails when the part is broken; 1 planted break could not be judged; 1 was refused; 2 criteria had no part judged.",
      ) &&
      !text.includes("a secret part") &&
      !text.includes("a tie"),
    `(FOLD) one row per part, the rest as counts (${text})`,
  );
  assert(
    partsComment([row("the order", "held")]) === "" &&
      partsComment([{ ...row("x", "unseen"), skipped: 2 }]).includes(
        "; 2 of its tests skipped themselves on this host.",
      ),
    "(FOLD) no unseen part posts nothing; skipped tests are said",
  );
  // Fourteen refused lines and one unseen break: the cap keeps the unseen row, and counts every refusal.
  const field = partsField([
    ...Array.from({ length: 14 }, () => row("x", "refused")),
    row("the tie", "unseen"),
  ]);
  const capped = partsComment(field.directParts, [], field.directPartsRefused);
  assert(
    capped.includes('the part "the tie" has no test in tehas-core.') &&
      capped.includes("; 14 were refused."),
    `(FOLD) past the cap the unseen part is named and every refusal counted (${capped})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-part-rows-comment");
