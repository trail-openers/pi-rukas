#!/usr/bin/env bun
/**
 * The ready verdict (`lean-ready-verdict.ts`): `yes` only when every fact is there, positive and about the
 * one head.
 *  - (T) from a full set of positive facts, each fact removed, worsened or moved to another head: never yes;
 *  - (G) a test that vanished or is now skipped, over real commits and a stand-in pytest;
 *  - (E) the whole run through the real verb, engine and handlers: the verdict in the result and the comment;
 *  - (O) a saved state without the new fields loads, and could not be verified.
 */
import { readFileSync } from "node:fs";
import {
  type ReadyFacts,
  type ReadyVerdict,
  gateReadyField,
  readyFields,
  readyOf,
  readyVerdict,
} from "../src/lean-ready-verdict.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { type LeanRun, assertRunFile, leanStateFile } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupPytest, gate } from "./lib/lean-pytest-gate.ts";
import { LAND, files } from "./lib/lean-ready-pr-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();
const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);
const said = (v: ReadyVerdict): string => JSON.stringify(v);
const part = (v: ReadyVerdict, name: string) => v.reasons.find((r) => r.part === name);

// ── (T) ────────────────────────────────────────────────────────────────────────────────────────────
const full = (): Required<Omit<ReadyFacts, "callerBase">> => ({
  head: HEAD,
  finisher: { head: HEAD, end: "ended" },
  gate: {
    verdict: "green",
    verifiedHead: HEAD,
    reason: "green",
    commandCriteria: { AC1: "passed" },
    roster: { total: 3, failed: 0, passed: 3, baseVersionRed: 0, editedFiles: [] },
    ready: { gone: [], uncompared: [], failedCommands: [] },
  },
  review: {
    head: HEAD,
    complete: true,
    regressions: 0,
    unproven: 0,
    unrun: 0,
    criteria: [{ id: "AC1", verify: "command" }],
    heldPaths: [],
  },
  ci: { head: HEAD, green: true, excused: false },
});
{
  const v = readyVerdict(full());
  assert(v.verdict === "yes" && v.head === HEAD && v.reasons.length === 6, `(T) every fact positive: yes (${said(v)})`);
}
// Every leaf of the facts, removed. The ones that only add a warning are absent on a good record.
const HARMLESS = ["gate.reason", "gate.roster.failed", "gate.roster.editedFiles", "gate.roster.passed"];
let removed = 0;
const removeEach = (node: Record<string, unknown>, at: string[]): void => {
  for (const key of Object.keys(node)) {
    const path = [...at, key];
    const name = path.join(".");
    if (!HARMLESS.includes(name)) {
      const facts = full() as unknown as Record<string, unknown>;
      let holder = facts;
      for (const k of at) holder = holder[k] as Record<string, unknown>;
      delete holder[key];
      // What a file holds is rebuilt on load, so a broken record is judged as the loader leaves it.
      const g = facts.gate as { ready?: unknown } | undefined;
      if (g !== undefined) {
        const { ready, ...rest } = g;
        facts.gate = { ...rest, ...gateReadyField(ready) };
      }
      const r = readyFields({ readyFacts: facts.review }).readyFacts;
      const { review, ...others } = facts;
      const v = readyVerdict({ ...others, ...(r === undefined ? {} : { review: r }) } as ReadyFacts);
      removed++;
      assert(v.verdict === "could-not-verify", `(T) without ${name}: could not verify (${said(v)})`);
    }
    const next = node[key];
    if (typeof next === "object" && next !== null && !Array.isArray(next))
      removeEach(next as Record<string, unknown>, path);
  }
};
removeEach(full() as unknown as Record<string, unknown>, []);
assert(removed >= 25, `(T) the walk removed every fact (${String(removed)})`);

type Full = ReturnType<typeof full>;
const ready = (f: Full) => f.gate.ready as NonNullable<Full["gate"]["ready"]>;
const roster = (f: Full) => f.gate.roster as NonNullable<Full["gate"]["roster"]>;
for (const [label, worsen, want, where] of [
  ["a cut child", (f) => void (f.finisher.end = "cut"), "could-not-verify", "finisher"],
  ["lost work", (f) => void (f.finisher.end = "lost-work"), "could-not-verify", "finisher"],
  ["no finisher", (f) => void (f.finisher.end = "no-finisher"), "could-not-verify", "finisher"],
  ["a broken test", (f) => void (f.gate.newlyFailing = ["t::x"]), "no", "tests"],
  ["a broken tier", (f) => void (f.gate.tierRed = { name: "fast", reason: "x" }), "no", "tests"],
  ["a red gate that names nothing", (f) => void (f.gate.verdict = "red"), "could-not-verify", "tests"],
  ["an unknown gate", (f) => void (f.gate.verdict = "unknown"), "could-not-verify", "tests"],
  ["a cut gate", (f) => void (f.gate.wallCut = true), "could-not-verify", "tests"],
  ["no test ran", (f) => void (roster(f).total = 0), "could-not-verify", "tests"],
  ["no test passed", (f) => void (roster(f).passed = 0), "could-not-verify", "tests"],
  ["an edited test whose old version fails", (f) => void (roster(f).baseVersionRed = 1), "could-not-verify", "tests"],
  ["a vanished test", (f) => void (ready(f).gone = ["t::gone"]), "could-not-verify", "tests"],
  ["a tier red on both sides", (f) => void (ready(f).uncompared = ["full"]), "could-not-verify", "tests"],
  ["a failed command", (f) => void (ready(f).failedCommands = ["AC1"]), "no", "requirements"],
  ["a command that did not run", (f) => void (f.gate.commandCriteria = {}), "could-not-verify", "requirements"],
  ["a test criterion", (f) => void f.review.criteria?.push({ id: "AC2", verify: "test" }), "could-not-verify", "requirements"],
  ["a manual criterion", (f) => void f.review.criteria?.push({ id: "AC2", verify: "manual" }), "could-not-verify", "requirements"],
  ["no criterion", (f) => void (f.review.criteria = []), "could-not-verify", "requirements"],
  ["a review that did not finish", (f) => void (f.review.complete = false), "could-not-verify", "review"],
  ["a proven finding", (f) => void (f.review.regressions = 1), "no", "review"],
  ["an unproven HIGH", (f) => void (f.review.unproven = 1), "could-not-verify", "review"],
  ["a refused check", (f) => void (f.review.unrun = 1), "could-not-verify", "review"],
  ["CI not green", (f) => void (f.ci.green = false), "could-not-verify", "ci"],
  ["an excused CI tier", (f) => void (f.ci.excused = true), "could-not-verify", "ci"],
  ["a path a person merges", (f) => void f.review.heldPaths?.push("AGENTS.md"), "could-not-verify", "paths"],
  ["a stacked run", (f) => void Object.assign(f, { callerBase: "feat/x" }), "could-not-verify", "paths"],
  ["another published head", (f) => void (f.head = OTHER), "could-not-verify", "tests"],
  ["another finisher head", (f) => void (f.finisher.head = OTHER), "could-not-verify", "finisher"],
  ["another gate head", (f) => void (f.gate.verifiedHead = OTHER), "could-not-verify", "requirements"],
  ["another reviewed head", (f) => void (f.review.head = OTHER), "could-not-verify", "review"],
  ["another CI head", (f) => void (f.ci.head = OTHER), "could-not-verify", "ci"],
] as [string, (f: Full) => void, string, string][]) {
  const facts = full();
  worsen(facts);
  const v = readyVerdict(facts);
  assert(v.verdict === want && part(v, where)?.state === want, `(T) ${label}: ${want} from ${where} (${said(v)})`);
}
{
  const facts = full();
  facts.review.regressions = 1;
  facts.ci.green = false;
  assert(readyVerdict(facts).verdict === "no", "(T) a no wins over could not verify");
  const criteria = full();
  criteria.review.criteria?.push({ id: "AC9", verify: "manual" });
  criteria.review.heldPaths?.push("pkg/CLAUDE.md");
  const v = readyVerdict(criteria);
  assert(
    /AC9/.test(part(v, "requirements")?.why ?? "") && /pkg\/CLAUDE\.md/.test(part(v, "paths")?.why ?? ""),
    `(T) the criterion and the path are named (${said(v)})`,
  );
}

// ── (G) ────────────────────────────────────────────────────────────────────────────────────────────
{
  const T = "tests/test_a.py";
  const two = "def test_x():\n    assert True\ndef test_y():\n    assert True\n";
  const PY = { "pytest.ini": "[pytest]\n", "a.py": "SKIP = False\n", [T]: two };
  const skips = "import unittest\nfrom a import SKIP\ndef test_x():\n    assert True\ndef test_y():\n    if SKIP: raise unittest.SkipTest()\n";
  for (const [label, base, head, gone, runs] of [
    ["nothing touched", PY, { "a.py": "SKIP = 1\n" }, [], 1],
    ["a test deleted from its file", PY, { [T]: "def test_x():\n    assert True\n" }, ["tests.test_a::test_y"], 2],
    ["the source makes a test skip", { ...PY, [T]: skips }, { "a.py": "SKIP = True\n" }, ["tests.test_a::test_y"], 2],
    ["a test skipped on both sides", { ...PY, "a.py": "SKIP = True\n", [T]: skips }, { note: "2\n" }, [], 2],
    ["the runner's config changes", PY, { "pytest.ini": "[pytest]\naddopts = -q\n" }, undefined, 1],
  ] as [string, Record<string, string>, Record<string, string>, string[] | undefined, number][]) {
    const r = await gate(base, head);
    assert(
      r.v.verdict === "green" && JSON.stringify(r.v.ready?.gone) === JSON.stringify(gone) && r.dirt === "",
      `(G) ${label}: ${JSON.stringify(gone) ?? "not known"} (${JSON.stringify(r.v.ready)} ${r.said})`,
    );
    // The edited file's base version is one run more: the gate's own check of an edited test.
    const suites = r.ran.filter((l) => l.includes("--junitxml")).length;
    assert(suites === runs, `(G) ${label}: ${String(runs)} suite run(s) (${r.ran.join(" | ")})`);
  }
}

// ── (E) ────────────────────────────────────────────────────────────────────────────────────────────
const issueWith = (verify: "command" | "test"): string =>
  renderPiSpec({
    problem: "the work",
    size: "S",
    criteria: [{ id: "AC1", text: "it works", verify, ...(verify === "command" ? { command: "tests/base.test.sh" } : {}) }],
  } as Parameters<typeof renderPiSpec>[0]);
const REGRESSION = {
  check: "check_new.sh",
  text: 'grep -q "a = 1" a.ts || { echo "AssertionError: a changed"; exit 1; }\n',
  command: "sh check_new.sh",
};
/** What a feature that was never written looks like: it proves no regression, and it is not ready. */
const MISSING = { ...REGRESSION, text: 'grep -q "b = 3" a.ts || { echo "AssertionError: no b"; exit 1; }\n' };
const SKIPPING = files(false)["roster.sh"]?.replace("</testsuite>", '<testcase classname="t" name="s"><skipped/></testcase></testsuite>') ?? "";
let saved: Record<string, unknown> | undefined;
for (const [label, opts, env, want, where] of [
  ["every part positive", { body: issueWith("command") }, LAND, "yes", ""],
  ["CI off", { body: issueWith("command") }, {}, "could-not-verify", "ci"],
  ["a test criterion", { body: issueWith("test") }, LAND, "could-not-verify", "requirements"],
  ["a proven finding", { body: issueWith("command"), finding: REGRESSION }, LAND, "no", "review"],
  ["a HIGH finding red on both sides", { body: issueWith("command"), finding: MISSING }, LAND, "could-not-verify", "review"],
  ["a failed command", { body: issueWith("command"), files: { "tests/base.test.sh": "grep -q 'a = 1' a.ts\n" } }, LAND, "no", "requirements"],
  ["a skip the base was not asked about", { body: issueWith("command"), files: { "roster.sh": SKIPPING } }, LAND, "could-not-verify", "tests"],
] as [string, Partial<Parameters<typeof unpreparedRig>[0]>, Record<string, string>, string, string][]) {
  const rig = await unpreparedRig({ ...opts, files: { ...files(false), ...opts.files } });
  const r = await rig.verb(["7", "--json"], env);
  const v = r.issue.ready as ReadyVerdict;
  const direct = r.run.steps.find((s) => s.state === "direct")?.outcome;
  assert(
    v?.verdict === want && v.head === direct?.directHead && (where === "" || part(v, where)?.state === want),
    `(E) ${label}: ${want} in the result (${r.walk} ${said(v)})`,
  );
  // A withheld certificate keeps the run from `ci`, and a failed command makes the whole gate red.
  const open = v.reasons.filter((x) => x.state !== "yes" && x.part !== where).map((x) => x.part);
  const red = direct?.directVerify?.verdict === "red" ? ["tests"] : [];
  assert(open.join() === [...red, ...(r.walk.includes(" ci:") || where === "ci" ? [] : ["ci"])].join(), `(E) ${label}: no other part is open (${said(v)})`);
  const words = want.replaceAll("-", " ");
  assert(
    rig.forge.read().comments.some((c) => c.includes(`Ready to merge: ${words} (`)),
    `(E) ${label}: the comment says ${words} (${rig.forge.read().comments.join("\n---\n")})`,
  );
  assert(r.code === 10 && !rig.forge.read().merged, `(E) ${label}: the run ends as it did (${String(r.code)})`);
  const file = leanStateFile(rig.repoRoot, 7);
  const onDisk = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  assert(said(readyOf(assertRunFile(onDisk, file))) === said(readyOf(r.run)), `(E) ${label}: the saved file gives the same verdict`);
  if (want === "yes") saved = onDisk;
}

// ── (O) ────────────────────────────────────────────────────────────────────────────────────────────
{
  const old = structuredClone(saved) as unknown as LeanRun;
  for (const { outcome } of old.steps) {
    if (outcome === undefined) continue;
    delete outcome.lastChild;
    delete outcome.readyFacts;
    delete outcome.ciHead;
    delete outcome.directVerify?.ready;
  }
  const v = readyOf(assertRunFile(old, "old.json"));
  assert(
    v.verdict === "could-not-verify" && v.reasons.every((r) => r.state === "could-not-verify"),
    `(O) an older state loads and could not be verified (${said(v)})`,
  );
}

cleanupUnprepared();
cleanupPytest();
cleanupRoots();
process.exit(failures());
