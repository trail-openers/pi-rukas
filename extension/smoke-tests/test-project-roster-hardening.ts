#!/usr/bin/env bun
/**
 * #2438 — the project-test roster reads what the runner reported, not what it reported first.
 *
 * Three readings the roster must get right: a retried or flaky `<testcase>` is a failure whichever
 * attempt the report lists first, and a skipped-only one ran nowhere; a base whose dependency listing
 * git refused is not a base with nothing to deliver; and a report is never read from outside its own tree.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProjectRosterRecord } from "../src/lean/state-outcome-maps.ts";
import { undeliveredDeps } from "../src/lean/verify-roster-base.ts";
import {
  parseJUnitCases,
  rosterStartProblem,
  runProjectSuite,
} from "../src/lean/verify-roster-command.ts";
import type { VerifyExec } from "../src/lean/verify-types.ts";

const SELF = "test-project-roster-hardening.ts";
let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${SELF}: ${msg}`);
    exit = 1;
  }
}

const suite = (cases: string) => `<testsuite>\n${cases}\n</testsuite>\n`;
const CASES: [string, string, { passed: string[]; failed: string[] }][] = [
  [
    "a failed attempt listed after a passing one",
    '<testcase classname="t" name="a"/><testcase classname="t" name="a"><failure/></testcase>',
    { passed: [], failed: ["t::a"] },
  ],
  [
    "a rerunFailure-only case",
    '<testcase classname="t" name="a"><rerunFailure message="x">trace</rerunFailure></testcase>',
    { passed: [], failed: ["t::a"] },
  ],
  [
    "a flakyFailure and a rerunError",
    '<testcase name="a"><flakyFailure/></testcase><testcase name="b"><rerunError/></testcase>',
    { passed: [], failed: ["a", "b"] },
  ],
  [
    "a failure nested in a rerunFailure",
    '<testcase name="a"><rerunFailure><failure/></rerunFailure></testcase>',
    { passed: [], failed: ["a"] },
  ],
  [
    "an unrecognised marker",
    '<testcase name="a"><brokenish/></testcase>',
    { passed: [], failed: ["a"] },
  ],
  [
    "a skipped-only case beside a pass",
    '<testcase name="s"><skipped/></testcase><testcase name="s"><skipped/></testcase><testcase name="p"/>',
    { passed: ["p"], failed: [] },
  ],
  [
    "a skipped attempt beside a failed one",
    '<testcase name="a"><skipped/></testcase><testcase name="a"><error/></testcase>',
    { passed: [], failed: ["a"] },
  ],
  [
    "captured output that prints markup",
    '<testcase name="a"><system-out>&lt;ok&gt; <![CDATA[<failure>]]></system-out><properties><property name="k" value="v"/></properties></testcase>',
    { passed: ["a"], failed: [] },
  ],
  [
    "captured CDATA output that closes a tag before more markup",
    '<testcase name="a"><system-out><![CDATA[<br/><div>ok</div></system-out><x>]]></system-out></testcase>',
    { passed: ["a"], failed: [] },
  ],
];
for (const [what, xml, want] of CASES) {
  const { skipped, ...got } = parseJUnitCases(suite(xml));
  if (what.startsWith("a skipped-only"))
    assert(skipped?.join() === "s", `(parse) and names the skipped case (${String(skipped)})`);
  assert(
    JSON.stringify(got) === JSON.stringify(want),
    `(parse) ${what} reads as ${JSON.stringify(want)} (got ${JSON.stringify(got)})`,
  );
}

{
  // The dependency listing: a rejection is unknown, an exit-0 empty listing is genuinely none.
  const sha = "a".repeat(40);
  const rejects = (() => Promise.reject(new Error("bad object"))) as unknown as VerifyExec;
  const empty = (() => Promise.resolve({ stdout: "", stderr: "" })) as unknown as VerifyExec;
  const tree = mkdtempSync(path.join(tmpdir(), "roster-deps-"));
  assert(
    (await undeliveredDeps(rejects, tree, sha, tree)) === undefined,
    "(deps) a listing git refused is not read as nothing undelivered",
  );
  const none = await undeliveredDeps(empty, tree, sha, tree);
  assert(none?.length === 0, "(deps) an empty listing still delivers nothing to miss");
  rmSync(tree, { recursive: true, force: true });
}

{
  // The report path: a configured --junitxml outside the tree is refused at run start, and a read
  // outside the tree it is asked from finds nothing even when the bytes are there.
  for (const roster of [
    "pytest --junitxml=/tmp/r.xml {dir}",
    "pytest --junitxml {dir}/../r.xml {dir}",
  ])
    assert(
      rosterStartProblem({ roster }) !== undefined,
      `(report) ${roster} is refused at run start`,
    );
  assert(
    rosterStartProblem({ roster: "pytest --junitxml={report} {dir}" }) === undefined,
    "(report) a template naming {report} still starts",
  );
  const root = mkdtempSync(path.join(tmpdir(), "roster-contain-"));
  const tree = path.join(root, "tree");
  mkdirSync(tree);
  const outside = path.join(root, "head.xml");
  writeFileSync(outside, suite('<testcase name="p"/>'));
  const ok = (() => Promise.resolve({ stdout: "", stderr: "" })) as unknown as VerifyExec;
  for (const report of [outside, "../head.xml"]) {
    const r = await runProjectSuite(ok, {
      cwd: tree,
      bin: "x",
      args: [],
      report,
      timeoutMs: 1000,
      reportCwd: tree,
    });
    assert(
      r.ran === false,
      `(report) ${report} outside the tree is not read (${JSON.stringify(r).slice(0, 120)})`,
    );
  }
  rmSync(root, { recursive: true, force: true });
}

if (exit !== 0) process.exit(exit);
