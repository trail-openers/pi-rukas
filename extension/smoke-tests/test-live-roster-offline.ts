#!/usr/bin/env bun
/**
 * The live shape test's roster lists, gated offline (#2822).
 *
 * `test-pi-shape-live.ts` asserts that its `EXPECTED_ROSTER` (parent-session
 * tools it requires PRESENT in the live child) plus `COMPANION_TOOLS`
 * (child-companion names exempted from that scan) equal the tool names the
 * extension registers. That is the only place the lists are checked, and the
 * `-live.ts` suffix keeps verify-loop and CI from ever running it — so when
 * `start_lean_driver` was registered (extension/src/lean-tool.ts) with no
 * list entry, the canary went red on a test CI does not run and stayed that
 * way. The lists now live in `lib/live-roster-lists.ts`, imported by both
 * files, and this gate is what makes the staleness visible pre-push.
 *
 * **Names only, never the live toolset.** The live child's roster is
 * role-filtered (setActiveTools strips codemode for the project-manager
 * role), and Pi registers its own builtins while MCP tools arrive as
 * `mcp__server__tool`. So this compares the two lists against extension
 * registrations and nothing else: it claims no prediction of what the child
 * will offer, and a Pi bump that renames a builtin is the pin doctrine's
 * problem, not this gate's.
 *
 * **The gate itself is guarded against vacuity** (AGENTS.md §6: a new gate
 * is observed failing on a deliberate mutant, in the change that ships it).
 * The mutations are applied to SCANNED TEXT through an injected reader, so
 * nothing under extension/src is ever written, and `extension/src` stays
 * byte-identical — `test-smoke-tests-never-move-tracked-src.ts` is the
 * neighbour that polices that. Spawns nothing: no child, no token.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { COMPANION_TOOLS, EXPECTED_ROSTER } from "./lib/live-roster-lists.ts";
import {
  MIN_LISTED_NAMES,
  MIN_REGISTRATIONS,
  registeredToolNamesOfText,
  rosterDiff,
  scannedRegistrations,
} from "./lib/live-roster-offline.ts";
import { registeredToolNames } from "./tool-name-roster.ts";

const EXT_DIR = path.resolve(import.meta.dirname, "..");
const SRC_DIR = path.join(EXT_DIR, "src");

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// ---------------------------------------------------------------------------
// 1. The two reads are non-vacuous. A scan whose regex path broke finds
//    nothing, and an empty set compared against an empty list set would be
//    the greenest possible lie.
// ---------------------------------------------------------------------------
const registered = scannedRegistrations(SRC_DIR);
assert(
  registered.size >= MIN_REGISTRATIONS,
  `src scan found ${registered.size} registrations (lower bound ${MIN_REGISTRATIONS}) — a broken scan finds 0`,
);

const listed = new Set<string>([...EXPECTED_ROSTER, ...COMPANION_TOOLS]);
assert(
  listed.size >= MIN_LISTED_NAMES,
  `the live lists parsed to ${listed.size} names (lower bound ${MIN_LISTED_NAMES}) — an unreadable list file is not an empty one`,
);
assert(
  EXPECTED_ROSTER.length >= 15 && COMPANION_TOOLS.size >= 6,
  `both lists are populated on their own (${EXPECTED_ROSTER.length} expected, ${COMPANION_TOOLS.size} companion) — not one list carrying the other`,
);
assert(
  [...EXPECTED_ROSTER].every((n) => !COMPANION_TOOLS.has(n)),
  "the two lists are disjoint — a companion in EXPECTED_ROSTER would be asserted present in the live child and fail",
);

// ---------------------------------------------------------------------------
// 2. The gate agrees with the roster scanner the other offline gates use.
//    If the recursive per-file scan and `registeredToolNames` disagree on
//    the real tree, this gate is judging a different repo than its
//    neighbours — so the disagreement is red here, not silent.
// ---------------------------------------------------------------------------
{
  const canonical = registeredToolNames(SRC_DIR);
  const missingFromScan = [...canonical].filter((n) => !registered.has(n)).sort();
  const extraInScan = [...registered].filter((n) => !canonical.has(n)).sort();
  assert(
    missingFromScan.length === 0 && extraInScan.length === 0,
    `the recursive scan matches registeredToolNames on the real tree (only-in-roster: [${missingFromScan}], only-in-scan: [${extraInScan}])`,
  );
  // The constant-name form is the reason the two agree at all: this name is
  // registered as `name: FORGE_READ_TOOL` and resolves nowhere but a const.
  assert(registered.has("forge_read"), "the constant registration form resolves (forge_read)");
}

// ---------------------------------------------------------------------------
// 3. THE GATE: set equality, both directions, with the sets printed so a
//    reader tells a stale list from a renamed registration without running
//    the live test.
// ---------------------------------------------------------------------------
{
  const { missingFromList, missingFromSource } = rosterDiff(listed, registered);
  assert(
    missingFromList.length === 0 && missingFromSource.length === 0,
    `the live lists equal the extension's registrations (missing from list: [${missingFromList}], missing from source: [${missingFromSource}])`,
  );
}

// ---------------------------------------------------------------------------
// 4. Rendered registration text is not a registration. The frozen-route
//    golden harness carried `pi.registerTool({` and `name: "report_blocked",`
//    as strings for a byte comparison, in a file that registered no tool;
//    counting it would demand a roster entry no child can offer. Proven on
//    the shape of that text, and on a file that mixes real and rendered.
// ---------------------------------------------------------------------------
const NL = String.fromCharCode(10);
const QUOTE = String.fromCharCode(39);
const renderedText = [
  "export function blockedToolRegistration(enabled: boolean): string {",
  `  return [${QUOTE}pi.registerTool({${QUOTE},`,
  `    ${QUOTE}    name: "report_blocked",${QUOTE},`,
  `    ${QUOTE}    label: "Report Unsatisfiable Frozen Tests",${QUOTE},`,
  "  ].join(String.fromCharCode(10));",
  "}",
].join(NL);
assert(
  registeredToolNamesOfText(renderedText).size === 0,
  "rendered registration text contributes no tool name (the golden-comparison trap)",
);
assert(
  registeredToolNamesOfText(renderedText).has("report_blocked") === false,
  "...and specifically does not invent report_blocked",
);
{
  const mixed = `${renderedText}${NL}export default function (pi) {${NL}  pi.registerTool({${NL}    name: "real_tool",${NL}  });${NL}}`;
  const names = [...registeredToolNamesOfText(mixed)].sort();
  assert(
    names.length === 1 && names[0] === "real_tool",
    `a file mixing rendered text with one real call yields only the real name (got [${names}])`,
  );
}

// ---------------------------------------------------------------------------
// 5. The gate CAN fail — table-driven, on injected text, so no file under
//    extension/src is touched. Each row is a drift the live lists could
//    fall into; every row must produce a red verdict, or the gate in block 3
//    is decoration.
// ---------------------------------------------------------------------------
type Mutation = {
  readonly name: string;
  /** Drift the mutation applies, to either side of the comparison. */
  readonly mutate: (input: { listed: Set<string>; registered: Set<string> }) => void;
};

const MUTATIONS: readonly Mutation[] = [
  {
    // The exact #2822 defect: a tool registered, no list entry.
    name: "a registration added without the lists changing",
    mutate: ({ registered }) => {
      registered.add("start_late_driver");
    },
  },
  {
    // A rename: the old name lingers in the lists, the new one is unknown.
    name: "a registration renamed without the lists changing",
    mutate: ({ listed, registered }) => {
      listed.delete("question");
      registered.delete("question");
      registered.add("ask_user");
    },
  },
  {
    // The other direction: a registration deleted, list still names it.
    name: "a registration removed from the source only",
    mutate: ({ registered }) => {
      registered.delete("dispatch_peek");
    },
  },
  {
    // The lists can rot the same way: drop a real name and the union is stale.
    name: "a name removed from the lists only",
    mutate: ({ listed }) => {
      listed.delete("start_lean_driver");
    },
  },
  {
    // The scan-side vacuity the lower bound exists to catch.
    name: "a scan that finds nothing (broken regex path)",
    mutate: ({ registered }) => {
      registered.clear();
    },
  },
];

for (const mutation of MUTATIONS) {
  const listedCopy = new Set(listed);
  const registeredCopy = new Set(registered);
  mutation.mutate({ listed: listedCopy, registered: registeredCopy });
  const { missingFromList, missingFromSource } = rosterDiff(listedCopy, registeredCopy);
  const vacuous = registeredCopy.size < MIN_REGISTRATIONS || listedCopy.size < MIN_LISTED_NAMES;
  const red = missingFromList.length > 0 || missingFromSource.length > 0 || vacuous;
  assert(
    red,
    `canary: the gate reddens when ${mutation.name} (missing from list: [${missingFromList}], missing from source: [${missingFromSource}], vacuous: ${vacuous})`,
  );
}

// The baseline the rows were measured against: the shipped lists against the
// real scan are clean, so each red row above is the mutation and not a tree
// that was already broken.
{
  const clean = rosterDiff(listed, registered);
  assert(
    clean.missingFromList.length === 0 && clean.missingFromSource.length === 0,
    "canary control: the unmutated comparison is clean, so each red row above is the mutation",
  );
}

// ---------------------------------------------------------------------------
// 6. This file is an offline test: it must carry no spawn seam, or the
//    verify-loop / CI `-live.ts` exclusion would drop it silently — the hole
//    test-live-suffix-convention.ts exists to close.
// ---------------------------------------------------------------------------
{
  const self = readFileSync(
    path.join(import.meta.dirname, "test-live-roster-offline.ts"),
    "utf8",
  );
  // Built from char codes so this assertion's own source does not contain the
  // markers it forbids — the same reason live-suffix detection looks for a
  // call, not a word. A literal here would make the file look live to every
  // consumer of the convention, including the one below.
  const OP = String.fromCharCode(40);
  const markers = [
    `spawn${OP}`,
    `spawnSync${OP}`,
    `execSync${OP}`,
    `spawnSpecialist${OP}`,
  ];
  const found = markers.filter((m) => self.includes(m));
  assert(
    found.length === 0,
    `this test spawns nothing (found: [${found}]) so the -live.ts exclusion cannot drop it`,
  );
  assert(
    !self.includes("-live.ts" + String.fromCharCode(59)),
    "this test's own name does not carry the live suffix",
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);
