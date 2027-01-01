#!/usr/bin/env bun
/**
 * test-lean-direct-parts-read — the reviewer's breaks of the issue's parts: read beside the findings,
 * never as findings, and held to the rules before anything runs.
 *
 *  - (LINE) a PLANT line dressed as a bullet, in bold, with a bold keyword or in backticks reads as
 *    the plain one, and none of them reaches the finding grammar: a part that holds "CRITICAL finding"
 *    leaves the reply readable, and the evidence counts only the finding; a line the PLANT grammar does
 *    not read and that does not open with the exact keyword is left to the finding guard;
 *  - (FIRST) after a re-ask of an unreadable first reply, the first reply's PLANT lines are kept;
 *  - (SPAN) a break inside `#[cfg(test)] mod tests { ... }` low in a file is test code; production code
 *    above it after a `#[cfg(test)] pub(crate) mod fixtures;` line is not; `any(feature, test)` is test
 *    code, `not(test)` is its own kind; `#[cfg(test)] #[path = "t.rs"] mod t;` makes `t.rs` test code;
 *    braces in a raw string, a nested comment and a lifetime do not move a span;
 *  - (TOKENS) a break of comments or spacing alone is the same code;
 *  - (PROBE) a probe is one `#[cfg(test)] mod probe_x` with nothing outside it, and reads no source;
 *  - (WORDS) a part named in code words is refused, unless the issue uses those words itself: a call,
 *    a field path, a generic type; "e.g." and "i.e." are words;
 *  - (READ) in a real tree: an accepted break, a tracked plant file, a criterion the spec lacks, a break
 *    in test code, a break outside Rust, a line off the grammar: each ends as its own row, and with no
 *    judge the accepted break is not judged;
 *  - (RECORD) the rows survive the record's loader on a review step that ended done, and nowhere else;
 *    past the cap the judged rows are kept first and the refused rows beyond it are a count;
 *  - (BRIEF) the proof reviewer is never told to test the tests: the plant child is, with the
 *    criteria verbatim, the diff and the PLANT form.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { isPlantLine, plantPlain, plantsOf, readPlantLine } from "../src/lean-direct-parts-line.ts";
import { PLANT_FORM, PLANT_NOTE, plantPrompt } from "../src/lean-direct-parts-plant.ts";
import { type PartRow, directPartsField, partsField } from "../src/lean-direct-parts-record.ts";
import {
  loadsAsTest,
  probeProblem,
  rustTokens,
  spanAt,
  testSpans,
} from "../src/lean-direct-parts-rust.ts";
import { judgeParts, partWordsProblem, readParts } from "../src/lean-direct-parts.ts";
import { parseProofReply, proofReplyEvidence } from "../src/lean-direct-proof-review-checks.ts";
import { proofReviewPrompt } from "../src/lean-direct-proof-review-prompt.ts";
import { criteriaBlock } from "../src/lean/spec-blocks.ts";
import { specFor } from "../src/lean/spec-for.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import { issue } from "./lib/lean-direct-certificate-run-rig.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

// (LINE)
{
  const plain = "PLANT: AC1 | an empty answer | plants/p1.json";
  const dressed = [
    `- ${plain}`,
    `**${plain}**`,
    `1. \`${plain}\``,
    "**PLANT:** AC1 | an empty answer | plants/p1.json",
  ];
  assert(
    dressed.every((l) => isPlantLine(l) && plantPlain(l) === plain),
    "(LINE) a dressed PLANT line reads as the plain one",
  );
  assert(
    readPlantLine(dressed[0] as string)?.part === "an empty answer",
    "(LINE) the part is read",
  );
  const reply = [
    "FINDING: LOW | t/a.sh | sh t/a.sh | a is 2",
    ...dressed,
    "- PLANT: AC2 | the CRITICAL finding path | plants/p2.json",
    "REVIEW: DONE",
  ].join("\n");
  const read = parseProofReply(reply);
  assert(
    read.ok && read.findings.length === 1 && read.plants?.length === 5,
    `(LINE) the reply is readable, one finding, five PLANT lines (${JSON.stringify(read)})`,
  );
  assert(proofReplyEvidence(reply).shaped === 1, "(LINE) the evidence counts only the finding");
  // A line that only looks like a PLANT line is no PLANT line: the finding guard reads it.
  const loose = "- **Plant:** CRITICAL | t/a.sh | sh t/a.sh | a is 2";
  const looseReply = ["FINDING: LOW | t/a.sh | sh t/a.sh | a is 2", loose, "REVIEW: DONE"].join(
    "\n",
  );
  const looseRead = parseProofReply(looseReply);
  assert(
    !isPlantLine(loose) && !(looseRead.ok && looseRead.plants !== undefined),
    `(LINE) a loose Plant line is left to the finding guard (${JSON.stringify(looseRead)})`,
  );
  assert(
    isPlantLine("PLANT: AC1 | off the grammar") && !isPlantLine("Plant: AC1 | a | b.json"),
    "(LINE) the exact keyword off the grammar is a PLANT line to refuse; another case is not",
  );
}

// (FIRST)
{
  const first = "PLANT: AC1 | the order | p1.json\nsome prose, no done line";
  const again =
    "PLANT: AC2 | an empty answer | p2.json\n- PLANT: AC1 | the order | p1.json\nREVIEW: DONE";
  const reply = parseProofReply(again);
  const kept = plantsOf(first, reply.ok ? reply.plants : undefined);
  assert(
    JSON.stringify(kept) ===
      JSON.stringify([
        "PLANT: AC1 | the order | p1.json",
        "PLANT: AC2 | an empty answer | p2.json",
      ]),
    `(FIRST) the first reply's PLANT lines are kept beside the re-ask's, once each (${JSON.stringify(kept)})`,
  );
}

// (SPAN)
const LIB = [
  "#[cfg(test)]",
  "pub(crate) mod fixtures;",
  "",
  "pub fn order(v: &mut Vec<u32>) {",
  '    let _s = r#"{ not a brace"#; /* a /* nested */ comment { */',
  "    fn keep<'a>(x: &'a u32) -> &'a u32 { x }",
  "    v.sort();",
  "}",
  "",
  '#[cfg(any(feature = "x", test))]',
  "fn helper() -> u32 { 1 }",
  "",
  "#[cfg(not(test))]",
  "fn only_live() -> u32 { 2 }",
  "",
  "#[cfg(test)]",
  '#[path = "t.rs"]',
  "mod t;",
  "",
  "#[cfg(test)]",
  "mod tests {",
  "    #[test]",
  "    fn sorts() { let c = '}'; assert_eq!(1, 1); }",
  "}",
  "",
].join("\n");
{
  const at = (needle: string) => spanAt(LIB, LIB.indexOf(needle))?.kind;
  assert(at("assert_eq!") === "test", "(SPAN) a break inside mod tests is test code");
  assert(at("v.sort()") === undefined, "(SPAN) production code after a test mod line is not");
  assert(at("fn helper") === "test", "(SPAN) any(feature, test) is test code");
  assert(at("fn only_live") === "not-test", "(SPAN) not(test) is its own kind");
  assert(loadsAsTest("src/lib.rs", LIB, "src/t.rs"), "(SPAN) a #[path] test module is test code");
  assert(
    loadsAsTest("src/lib.rs", LIB, "src/fixtures.rs") &&
      !loadsAsTest("src/lib.rs", LIB, "src/x.rs"),
    "(SPAN) a mod x; under cfg(test) loads x.rs as test code, and no other file",
  );
  assert(testSpans(LIB).length === 5, `(SPAN) five test spans (${testSpans(LIB).length})`);
}

// (TOKENS)
assert(
  rustTokens("v.sort(); // sorted") === rustTokens("v.sort();   /* x */") &&
    rustTokens("v.sort();") !== rustTokens("v.sort_unstable();") &&
    rustTokens('"a b"') !== rustTokens('"ab"'),
  "(TOKENS) comments and spacing are the same code; strings and calls are not",
);

// (PROBE)
const PROBE = "#[cfg(test)]\nmod probe_order {\n    #[test]\n    fn t() { assert!(true); }\n}\n";
assert(probeProblem(PROBE) === undefined, "(PROBE) one test module is a probe");
assert(
  probeProblem("#[test]\nfn t() {}") !== undefined &&
    probeProblem(`${PROBE}fn more() {}`) !== undefined &&
    probeProblem(PROBE.replace("assert!(true)", 'include_str!("lib.rs")')) !== undefined,
  "(PROBE) a bare test, an item after the module, and a probe that reads source are refused",
);

// (WORDS)
assert(
  partWordsProblem("`ACCEPT_PASSES` order", "Keep the order.") !== undefined &&
    partWordsProblem("an order not already sorted", "Keep the order.") === undefined &&
    partWordsProblem("the retry_limit setting", "Set retry_limit to 3.") === undefined,
  "(WORDS) code words are refused unless the issue uses them",
);
for (const code of [
  "calls resolve() once",
  "keeps self.addrs",
  "a Vec<String> of names",
  "the lib.rs file",
])
  assert(
    partWordsProblem(code, "Keep the order.") !== undefined,
    `(WORDS) "${code}" names code and is refused`,
  );
for (const plain of [
  "an empty answer, e.g. no address",
  "the order, i.e. the resolver's",
  "a wait of 1.5 seconds",
  "the order (as given)",
])
  assert(
    partWordsProblem(plain, "Keep the order.") === undefined,
    `(WORDS) "${plain}" is in words and is not refused (${partWordsProblem(plain, "Keep the order.")})`,
  );
assert(
  partWordsProblem("calls resolve() once", "It calls resolve() once per name.") === undefined,
  "(WORDS) a call the issue names itself is its word",
);

// (READ)
const root = mkdtempSync(path.join(tmpdir(), "parts-read-"));
git(root, "init", "-q", "-b", "main");
writeFileSync(path.join(root, "lib.rs"), LIB);
writeFileSync(path.join(root, "a.ts"), "export const a = 1;\n");
writeFileSync(path.join(root, "tracked.json"), "{}\n");
git(root, "add", "-A");
git(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
const head = git(root, "rev-parse", "HEAD");
const plant = (name: string, over: object) =>
  writeFileSync(
    path.join(root, name),
    JSON.stringify({
      criterion: "AC1",
      file: "lib.rs",
      old: "v.sort();",
      new: "v.reverse();",
      probe_file: "lib.rs",
      probe: "probe.rs",
      ...over,
    }),
  );
writeFileSync(path.join(root, "probe.rs"), PROBE);
plant("ok.json", {});
plant("intest.json", { old: "assert_eq!(1, 1);", new: "assert_eq!(1, 2);" });
plant("ts.json", { criterion: "AC2", file: "a.ts", old: "a = 1", new: "a = 2" });
const body = issue([
  { id: "AC1", text: "Names are kept in order", verify: "test" },
  { id: "AC2", text: "An empty answer is no address", verify: "test" },
]);
const lines = [
  "PLANT: AC1 | a list not already in order | ok.json",
  "PLANT: AC1 | the order | tracked.json",
  "PLANT: AC9 | the order | ok.json",
  "PLANT: AC1 | the order | intest.json",
  "PLANT: AC2 | an empty answer | ts.json",
  "PLANT: AC1 | no file",
];
const read = await readParts(
  { exec: execp } as never,
  { run: { baseSha: head } } as never,
  { head, issueBody: body },
  root,
  lines,
  {},
);
const why = read.rows.map((r) => `${r.class}: ${r.why}`);
assert(
  read.plants.length === 1 &&
    read.plants[0]?.row.part === "a list not already in order" &&
    read.plants[0]?.row.text === "Names are kept in order" &&
    read.plants[0]?.old === "v.sort();",
  `(READ) the one good break is accepted (${JSON.stringify(read.plants.map((p) => p.row))})`,
);
assert(
  why.join("\n") ===
    [
      "refused: the plant file is tracked; it must be a new file",
      "refused: the criterion is not in the spec",
      "refused: the break is inside test code",
      "not-judged: only breaks in Rust are judged",
      "refused: the PLANT line is not in the grammar",
    ].join("\n"),
  `(READ) each other line is its own row (${why.join(" / ")})`,
);
const rows = await judgeParts({} as never, read, {
  issue: 7,
  repoRoot: root,
  scratch: root,
  head,
  stop: () => undefined,
});
assert(
  rows.length === 6 &&
    rows[0]?.class === "not-judged" &&
    rows[0]?.why === "no judge ran the package's tests" &&
    rows[0]?.probe === PROBE,
  `(READ) with no judge, the accepted break is not judged and listed first, its probe kept (${JSON.stringify(rows[0])})`,
);

// (RECORD)
{
  const oc = { kind: "done", directParts: rows };
  const built = buildOutcome(oc, "review");
  assert(
    JSON.stringify(built.directParts) === JSON.stringify(rows),
    "(RECORD) a done review keeps its rows through the loader",
  );
  assert(
    directPartsField({ kind: "error", directParts: rows }, "review").directParts === undefined &&
      outcomeProblem({ kind: "done", directParts: rows }, "ci") !== undefined,
    "(RECORD) an unfinished review keeps none, and another step may not carry them",
  );
  // Fourteen refused lines and two judged breaks: the judged ones are kept, the refused past the cap counted.
  const r = (i: number, c: PartRow["class"]): PartRow => ({
    criterion: "AC1",
    text: "t",
    part: `part ${String(i)}`,
    class: c,
    why: "w",
  });
  const many = [
    ...Array.from({ length: 14 }, (_, i) => r(i, "refused")),
    r(20, "unseen"),
    r(21, "held"),
  ];
  const field = partsField(many);
  const loaded = buildOutcome({ kind: "done", ...field }, "review");
  assert(
    field.directParts?.length === 12 &&
      field.directParts[0]?.class === "unseen" &&
      field.directParts[1]?.class === "held" &&
      field.directPartsRefused === 4 &&
      loaded.directParts?.length === 12 &&
      loaded.directPartsRefused === 4 &&
      outcomeProblem({ kind: "done", ...field }, "review") === undefined,
    `(RECORD) past the cap the judged rows come first and the rest are a count (${JSON.stringify({ n: field.directParts?.length, first: field.directParts?.[0]?.class, more: field.directPartsRefused, loaded: loaded.directPartsRefused })})`,
  );
}

// (BRIEF)
{
  const base = {
    issue: 7,
    run: {} as never,
    base: "a".repeat(40),
    head: "b".repeat(40),
    directVerify: undefined,
    testRunner: undefined,
    range: "a..b",
  };
  const review = proofReviewPrompt({ ...base, issueBody: body });
  assert(
    !review.includes("PLANT") && !review.includes(PLANT_NOTE.split("\n")[0] as string),
    "(BRIEF) the proof reviewer's brief carries no PLANT instructions, with criteria or without",
  );
  const spec = specFor(body, { baseSha: "", branch: "" } as never);
  const criteria = spec.ok ? criteriaBlock(spec.spec) : "";
  const plantBrief = plantPrompt({ issue: 7, criteria, range: "a..b", diff: "+pub fn x() {}\n" });
  assert(
    plantBrief.includes("Names are kept in order") &&
      plantBrief.includes("An empty answer is no address") &&
      plantBrief.includes(PLANT_NOTE.trimEnd()) &&
      plantBrief.includes(PLANT_FORM) &&
      plantBrief.includes("+pub fn x() {}"),
    "(BRIEF) the plant child's brief holds the criteria verbatim, the diff and the PLANT form",
  );
  assert(
    plantBrief.includes("the breaks are REQUIRED, not optional") &&
      plantBrief.includes("name each part in a PART line") &&
      plantBrief.includes("PART: <criterion id> |") &&
      plantBrief.includes("Do not skip a part because you believe the tests already cover it") &&
      !plantBrief.includes("skip a part a test plainly checks"),
    "(BRIEF) the plant child names every part, and must break each, also one it believes tested",
  );
}

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-parts-read");
