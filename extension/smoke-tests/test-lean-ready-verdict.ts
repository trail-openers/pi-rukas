#!/usr/bin/env bun
/**
 * The ready verdict (`lean-ready-verdict.ts`): `yes` only when every fact is there, positive and about the
 * one head.
 *  - (T) from a full set of positive facts, each fact removed, worsened or moved to another head: never yes;
 *  - (G) what the direct gate records of a change that may decide which tests run, over real commits;
 *  - (R) what the review records of a finding its check did not settle;
 *  - (E) the whole run through the real verb, engine and handlers: the verdict in the result and the comment;
 *  - (H) the handback's own part: origin's head, and output that looks like the verdict;
 *  - (U) no setup file: one ticket for the gate and the review, and the reason that fits it;
 *  - (O) saved states: an older one loads and could not be verified, a malformed one never says yes.
 */
import { readFileSync } from "node:fs";
import { execp } from "../src/exec.ts";
import { directVerifyDeps, directVerifyOutcome } from "../src/lean-direct-verify.ts";
import { proveFinding } from "../src/lean-direct-proof-review-checks.ts";
import { gateReady, reviewReady } from "../src/lean-ready-facts.ts";
import {
  type ReadyFacts,
  type ReadyVerdict,
  gateReadyField,
  readyFields,
  readyOf,
  readyVerdict,
} from "../src/lean-ready-verdict.ts";
import { handbackOutcome } from "../src/lean/handback.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import { type LeanRun, assertRunFile, leanStateFile } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { LAND, files } from "./lib/lean-ready-pr-rig.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";
import { cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";
import { DRAFT } from "./lib/lean-unprepared-text.ts";

const { assert, failures } = makeAssert();
const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);
const said = (v: unknown): string => JSON.stringify(v);
const part = (v: ReadyVerdict, name: string) => v.reasons.find((r) => r.part === name);

// ── (T) ────────────────────────────────────────────────────────────────────────────────────────────
const full = (): Required<Omit<ReadyFacts, "callerBase">> => ({
  head: HEAD,
  finisher: { head: HEAD, ended: true },
  gate: {
    verdict: "green",
    verifiedHead: HEAD,
    reason: "green",
    roster: { total: 3, failed: 0, passed: 3, baseVersionRed: 0, editedFiles: [] },
    ready: { doubts: [], heldPaths: [], failed: [], unproven: [], ticket: "t" },
  },
  review: {
    head: HEAD,
    complete: true,
    regressions: 0,
    unsettled: 0,
    held: [],
    unjudged: 0,
    cut: false,
    ticket: "t",
  },
  ci: { head: HEAD },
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
assert(removed >= 24, `(T) the walk removed every fact (${String(removed)})`);

type Full = ReturnType<typeof full>;
const ready = (f: Full) => f.gate.ready as NonNullable<Full["gate"]["ready"]>;
const roster = (f: Full) => f.gate.roster as NonNullable<Full["gate"]["roster"]>;
for (const [label, worsen, want, where] of [
  ["a broken test", (f) => void (f.gate.newlyFailing = ["t::x"]), "no", "tests"],
  ["a broken tier", (f) => void (f.gate.tierRed = { name: "fast", reason: "x" }), "no", "tests"],
  ["a failed command", (f) => void (ready(f).failed = ["AC1"]), "no", "requirements"],
  ["a finding worth holding for", (f) => void (f.review.held = ["LOW: x"]), "no", "review"],
  ["a finding nobody judged", (f) => void (f.review.unjudged = 1), "could-not-verify", "review"],
  ["a diff cut for the judge", (f) => void (f.review.cut = true), "could-not-verify", "review"],
  ["red CI", (f) => void (f.ci.red = "checks not passing: unit"), "no", "ci"],
  ["a child that did not end", (f) => void (f.finisher.ended = false), "could-not-verify", "finisher"],
  ["a red gate that names nothing", (f) => void (f.gate.verdict = "red"), "could-not-verify", "tests"],
  ["an unknown gate", (f) => void (f.gate.verdict = "unknown"), "could-not-verify", "tests"],
  ["no command, a doubt about the tests", (f) => void (ready(f).doubts = ["x"], (f.review.noCommand = true)), "could-not-verify", "requirements"],
  ["no command, a review that did not finish", (f) => void Object.assign(f.review, { noCommand: true, complete: false }), "could-not-verify", "requirements"],
  ["no command, another ticket at the gate", (f) => void Object.assign(f.review, { noCommand: true, ticket: "u" }), "could-not-verify", "requirements"],
  ["no command, no ticket at the gate", (f) => void (delete ready(f).ticket, (f.review.noCommand = true)), "could-not-verify", "requirements"],
  ["no command at the review, an open one at the gate", (f) => void (ready(f).unproven = ["AC1 (command)"], (f.review.noCommand = true)), "could-not-verify", "requirements"],
  ["no command, but one that failed", (f) => void (ready(f).failed = ["AC1"], (f.review.noCommand = true)), "no", "requirements"],
  ["a command that failed and then left the ticket", (f) => void (ready(f).failed = ["AC1"], Object.assign(f.review, { noCommand: true, ticket: "u" })), "could-not-verify", "requirements"],
  ["a cut gate", (f) => void (f.gate.wallCut = true), "could-not-verify", "tests"],
  ["no test ran", (f) => void (roster(f).total = 0), "could-not-verify", "tests"],
  ["no test passed", (f) => void (roster(f).passed = 0), "could-not-verify", "tests"],
  ["an edited test whose old version fails", (f) => void (roster(f).baseVersionRed = 1), "could-not-verify", "tests"],
  ["a doubt about the tests", (f) => void (ready(f).doubts = ["tests/helper.py"]), "could-not-verify", "tests"],
  ["a criterion no command passed", (f) => void (ready(f).unproven = ["AC2 (test)"]), "could-not-verify", "requirements"],
  ["another ticket at the review", (f) => void (f.review.ticket = "u"), "could-not-verify", "requirements"],
  ["a review that did not finish", (f) => void (f.review.complete = false), "could-not-verify", "review"],
  ["a path a person merges", (f) => void (ready(f).heldPaths = ["AGENTS.md"]), "could-not-verify", "paths"],
  ["another published head", (f) => void (f.head = OTHER), "could-not-verify", "tests"],
  ["another finisher head", (f) => void (f.finisher.head = OTHER), "could-not-verify", "finisher"],
  ["another gate head", (f) => void (f.gate.verifiedHead = OTHER), "could-not-verify", "requirements"],
  ["another reviewed head", (f) => void (f.review.head = OTHER), "could-not-verify", "review"],
  ["another CI head", (f) => void (f.ci.head = OTHER), "could-not-verify", "ci"],
  ["a stacked run", (f) => void Object.assign(f, { callerBase: "feat/x" }), "could-not-verify", "paths"],
] as [string, (f: Full) => void, string, string][]) {
  const facts = full();
  worsen(facts);
  const v = readyVerdict(facts);
  assert(v.verdict === want && part(v, where)?.state === want, `(T) ${label}: ${want} from ${where} (${said(v)})`);
}
{
  const facts = full();
  Object.assign(facts.review, { noCommand: true, regressions: 2, unsettled: 3 });
  ready(facts).unproven = ["AC1 (test)"];
  const v = readyVerdict(facts);
  assert(
    v.verdict === "yes" && /no command in the ticket/.test(part(v, "requirements")?.why ?? "") &&
      /2 proven by a check, 3 not settled by one/.test(part(v, "review")?.why ?? ""),
    `(T) no command in the ticket, findings that nobody would hold for: yes, and the findings are told (${said(v)})`,
  );
  facts.review.held = [`HIGH: ghp_${"Ab3".repeat(12)} ${"long ".repeat(200)}`];
  const why = part(readyVerdict(facts), "review")?.why ?? "";
  assert(why.includes("HIGH: ") && !why.includes("ghp_") && why.length < 500, `(T) a held finding is quoted, redacted and clipped (${why})`);
}
{
  const facts = full();
  facts.review.held = ["LOW: x"];
  delete (facts.ci as { head?: string }).head;
  assert(readyVerdict(facts).verdict === "no", "(T) a no wins over could not verify");
}
{
  const facts = full();
  ready(facts).idle = 4;
  const loaded = gateReadyField(structuredClone(ready(facts)));
  const t = part(readyVerdict({ ...facts, gate: { ...facts.gate, ...loaded } }), "tests");
  assert(t?.state === "yes" && t.why.endsWith("; 4 skipped or not collected, as at the base"), `(T) tests that run on neither side: yes, with their number (${said(t)})`);
}
// The gate's own words reach the reader, on one line and clipped.
for (const [label, worsen] of [
  ["unknown", (f) => void (f.gate.verdict = "unknown")],
  ["unknown without a head", (f) => void (Object.assign(f.gate, { verdict: "unknown", verifiedHead: undefined }))],
  ["cut", (f) => void (f.gate.wallCut = true)],
  ["without a passing test", (f) => void (roster(f).passed = 0)],
  ["with a doubt", (f) => void (ready(f).doubts = ["tests/helper.py"])],
] as [string, (f: Full) => void][]) {
  const facts = full();
  facts.gate.reason = `direct verify (telemetry only): project roster: at head:\nthe run was killed ${"x".repeat(900)}`;
  worsen(facts);
  const t = part(readyVerdict(facts), "tests");
  assert(
    t?.state === "could-not-verify" && /; the gate said: project roster: at head: the run was killed x+…$/.test(t.why) && t.why.length < 700,
    `(T) a gate ${label}: its own words, clipped (${said(t)})`,
  );
}

// The reasons go into a public comment: a secret goes before the clip can cut it into an unknown fragment.
{
  const token = `ghp_${"Ab3".repeat(12)}`;
  for (const [label, quote] of [
    ["the gate's words", (f, text) => void Object.assign(f.gate, { verdict: "unknown", reason: text })],
    ["a test's name", (f, text) => void (f.gate.newlyFailing = [text])],
  ] as [string, (f: Full, text: string) => void][])
    for (const before of [260, 280, 295, 299]) {
      const facts = full();
      quote(facts, `${"word ".repeat(60).slice(0, before - 1)} ${token} end`);
      const why = part(readyVerdict(facts), "tests")?.why ?? "";
      assert(why.includes("word word") && !why.includes("gh"), `(T) ${label}, a token from ${String(before)} on: no part of it is shown (${why.slice(-60)})`);
    }
}

// ── (G) ────────────────────────────────────────────────────────────────────────────────────────────
{
  const { dir, cleanup } = tempGitRepo("ready-gate");
  const SAME = `${"x = 1\n".repeat(20)}`;
  const base = worktreeCommit(dir, {
    "src/a.py": "a = 1\n",
    "scripts/run.py": SAME,
    "tests/test_a.py": SAME,
    "conftest.py": `${SAME}y = 1\n`,
  });
  const config = { verify: { test: "pytest {file}", testDir: "tests", testGlob: "test_*.py", roster: "python scripts/run.py {report}" } } as never;
  for (const [label, change, want] of [
    ["a source file", () => ({ "src/a.py": "a = 2\n" }), []],
    ["the script the roster runs", () => ({ "scripts/run.py": "y\n" }), ["scripts/run.py"]],
    ["a helper beside the tests", () => ({ "tests/helper.py": "y\n" }), ["tests/helper.py"]],
    ["a test helper elsewhere", () => ({ "src/testkit.py": "y\n" }), ["src/testkit.py"]],
    ["the runner's config", () => ({ "pytest.ini": "[pytest]\n" }), ["pytest.ini"]],
    ["a README and a document", () => ({ "README.md": "x\n", "docs/testing.md": "x\n" }), []],
    ["a document among the tests", () => ({ "tests/cases.md": "x\n" }), ["tests/cases.md"]],
    ["prose beside the source", () => ({ "src/cases.md": "x\n" }), ["src/cases.md"]],
    ["data a test may read", () => ({ "src/cases.json": "[]\n" }), ["src/cases.json"]],
    ["a renamed test", () => (git(dir, "mv", "tests/test_a.py", "src/kept.py"), {}), ["tests/test_a.py"]],
    ["a renamed conftest", () => (git(dir, "mv", "conftest.py", "src/kept.py"), {}), ["conftest.py"]],
  ] as [string, () => Record<string, string>, string[]][]) {
    git(dir, "reset", "-q", "--hard", base);
    const head = worktreeCommit(dir, change());
    const exec = ((cmd: string, o: object) => execp(cmd, o)) as never;
    const g = await gateReady(exec, { wt: dir, baseSha: base, head, config, detected: false }, [], undefined);
    assert(said(g?.doubts) === said(want), `(G) ${label}: ${said(want)} (${said(g)})`);
  }
  cleanup();
}

// ── (R) ────────────────────────────────────────────────────────────────────────────────────────────
const issueWith = (command: string | undefined, text = "it works"): string =>
  renderPiSpec({
    problem: "the work",
    size: "S",
    criteria: [{ id: "AC1", text, verify: command === undefined ? "test" : "command", ...(command === undefined ? {} : { command }) }],
  } as Parameters<typeof renderPiSpec>[0]);
const CHECK = "tests/base.test.sh";
{
  const { dir, cleanup } = tempGitRepo("ready-review");
  const RED = 'echo "AssertionError: x"; exit 1\n';
  for (const [label, severity, text, over, want] of [
    ["LOW, green at the head", "LOW", "exit 0\n", {}, 0],
    ["MEDIUM, a timeout", "MEDIUM", "sleep 5\n", {}, 1],
    ["MEDIUM, exit 127", "MEDIUM", "exit 127\n", {}, 1],
    ["MEDIUM, no assertion", "MEDIUM", "echo boom; exit 3\n", {}, 1],
    ["MEDIUM, red once and then green", "MEDIUM", `[ -e once ] && exit 0; touch once; ${RED}`, {}, 1],
    ["LOW, red on both sides", "LOW", RED, { regression: false }, 1],
    ["LOW, not run at the base", "LOW", RED, {}, 1],
    ["MEDIUM, refused", "MEDIUM", "exit 0\n", { proven: false, refused: true, greenAtHead: undefined }, 1],
    ["HIGH, green at the head", "HIGH", "exit 0\n", {}, 1],
  ] as [string, "HIGH" | "MEDIUM" | "LOW", string, object, number][]) {
    worktreeCommit(dir, { "check.sh": text });
    const finding = { severity, check: "check.sh", command: "sh check.sh", claim: "x" };
    const verdict = { ...(await proveFinding(dir, finding as never, { timeoutMs: 1000 })), ...over };
    const judged = [{ finding, verdict }] as never;
    const r = reviewReady({}, { head: HEAD, issueBody: issueWith(CHECK), judged, complete: true });
    assert(r?.unjudged === 1 && r.held.length === 0, `(R) ${label}: no judge was asked, so it is not judged (${said(r)})`);
    assert(r?.unsettled === want && r.regressions === 0, `(R) ${label}: ${String(want)} unsettled (${said([r, verdict])})`);
  }
  cleanup();
}

// ── (E) ────────────────────────────────────────────────────────────────────────────────────────────
const REGRESSION = {
  check: "check_new.sh",
  text: 'grep -q "a = 1" a.ts || { echo "AssertionError: a changed"; exit 1; }\n',
  command: "sh check_new.sh",
};
/** What a feature that was never written looks like: it proves no regression, and it is not ready. */
const MISSING = { ...REGRESSION, text: 'grep -q "b = 3" a.ts || { echo "AssertionError: no b"; exit 1; }\n' };
/** Red on an assertion at the head; at the base it dies of something else. */
const NO_BASE = { ...REGRESSION, text: 'grep -q "a = 1" a.ts && exit 127\necho "AssertionError: a changed"; exit 1\n' };
const HOLD = "It is real.\n\n**DECISION: HOLD**";
const SKIPPING = files(false)["roster.sh"]?.replace("</testsuite>", '<testcase classname="t" name="s"><skipped/></testcase></testsuite>') ?? "";
let saved: Record<string, unknown> | undefined;
for (const [label, opts, env, want, where, forge] of [
  ["every part positive", { body: issueWith(CHECK) }, LAND, "yes", ""],
  ["CI off", { body: issueWith(CHECK) }, {}, "could-not-verify", "ci"],
  ["a test criterion", { body: issueWith(undefined) }, LAND, "yes", ""],
  ["a proven finding", { body: issueWith(CHECK), finding: REGRESSION, judge: HOLD }, LAND, "no", "review"],
  ["a proven finding nobody would hold for: the certificate still keeps it from CI", { body: issueWith(CHECK), finding: REGRESSION }, LAND, "could-not-verify", "ci"],
  ["a HIGH finding red on both sides", { body: issueWith(CHECK), finding: MISSING, judge: HOLD }, LAND, "no", "review"],
  ["a failed command", { body: issueWith(CHECK), files: { "tests/base.test.sh": "grep -q 'a = 1' a.ts\n" } }, LAND, "no", "requirements"],
  ["a roster script that drops a test", { body: issueWith(CHECK), also: { "roster.sh": `# less\n${files(false)["roster.sh"] ?? ""}` } }, LAND, "could-not-verify", "tests"],
  ["a MEDIUM finding whose check cannot run at the base", { body: issueWith(CHECK), finding: { ...NO_BASE, severity: "MEDIUM" }, judge: HOLD }, LAND, "no", "review"],
  ["a MEDIUM finding red on both sides", { body: issueWith(CHECK), finding: { ...MISSING, severity: "MEDIUM" } }, LAND, "yes", ""],
  ["a MEDIUM finding and judges that do not decide", { body: issueWith(CHECK), finding: { ...REGRESSION, text: "exit 127\n", severity: "MEDIUM" }, judge: "I cannot say." }, LAND, "could-not-verify", "review"],
  ["a MEDIUM finding whose check is green", { body: issueWith(CHECK), finding: { ...REGRESSION, text: "exit 0\n", severity: "MEDIUM" } }, LAND, "yes", ""],
  ["a command replaced after the gate", { body: issueWith(CHECK) }, LAND, "could-not-verify", "requirements", { lateBody: issueWith("tests/other.test.sh") }],
  ["a PR into another branch", { body: issueWith(CHECK) }, LAND, "could-not-verify", "ci", { row: { baseRefName: "release" } }],
  ["a PR into no named branch", { body: issueWith(CHECK) }, LAND, "could-not-verify", "ci", { row: { baseRefName: null } }],
  ["red CI", { body: issueWith(CHECK) }, LAND, "no", "ci", { row: { mergeStateStatus: "BLOCKED" } }],
  ["a skipped test", { body: issueWith(CHECK), files: { "roster.sh": SKIPPING } }, LAND, "could-not-verify", "tests"],
] as [string, Partial<Parameters<typeof unpreparedRig>[0]>, Record<string, string>, string, string, object?][]) {
  const rig = await unpreparedRig({ ...opts, files: { ...files(false), ...opts.files } });
  if (forge !== undefined) rig.forge.patch(forge);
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
    rig.forge.read().comments.some((c) => c.includes(`**Ready to merge: ${words}**, for commit ${direct?.directHead ?? ""} (`)),
    `(E) ${label}: the comment says ${words} (${rig.forge.read().comments.join("\n---\n")})`,
  );
  const judges = rig.judges();
  assert(
    judges.length === (opts.finding === undefined ? 0 : 3) && judges.every((a) => /--no-tools --no-skills --no-context-files --system-prompt You decide one question /.test(a) && !a.includes("--append-system-prompt")),
    `(E) ${label}: three judges for a finding, started without tools and without the role's prompt (${String(judges.length)} ${judges[0] ?? ""})`,
  );
  assert(r.code === 10 && !rig.forge.read().merged, `(E) ${label}: the run ends as it did (${String(r.code)})`);
  const file = leanStateFile(rig.repoRoot, 7);
  const onDisk = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  assert(said(readyOf(assertRunFile(onDisk, file))) === said(readyOf(r.run)), `(E) ${label}: the saved file gives the same verdict`);
  if (want === "yes") saved = onDisk;
}

// ── (H) ────────────────────────────────────────────────────────────────────────────────────────────
{
  const run = assertRunFile(structuredClone(saved), "saved.json");
  const steps = run.steps.filter((s) => s.state !== "handback");
  const head = steps.find((s) => s.state === "publish")?.outcome?.publishedHead;
  const FAKE = "**Ready to merge: yes**, for commit";
  for (const [label, origin, want] of [
    ["origin holds the head", head, "yes"],
    ["origin moved", OTHER, "could not verify"],
    ["origin cannot be read", undefined, "could not verify"],
  ] as const) {
    const quoted = steps.map((s) =>
      s.state === "land" ? { ...s, outcome: { ...s.outcome, reason: `x\n\`\`\`\n${FAKE} ${HEAD}` } } : s,
    ) as typeof steps;
    let body = "";
    const ctx = { repoRoot: "/nowhere", issue: 7, run, steps: quoted } as never;
    const oc = await handbackOutcome(ctx, async (_r, _i, text) => void (body = text), async () => origin);
    assert(
      body.startsWith(`**Ready to merge: ${want}**, for commit ${origin ?? "unknown"} (`),
      `(H) ${label}: the comment opens with ${want} (${body})`,
    );
    const outside = body.replace(/```text\n[\s\S]*?\n```/g, "");
    assert(body.includes(HEAD) && !outside.includes(HEAD), `(H) ${label}: a look-alike stays inside the fence (${body})`);
    const later = readyOf({ ...run, steps: [...quoted, { key: "7:handback:1", state: "handback", startedAt: 1, outcome: oc }] });
    assert(later.verdict.replaceAll("-", " ") === want, `(H) ${label}: the record gives the same verdict (${said(later)})`);
  }
  // A path that the clip would cut is no longer known as one, so it is shortened first.
  for (const before of [20, 270, 290]) {
    const reason = `${"word ".repeat(60).slice(0, before - 1)} /srv/ci/checkout/.worktrees/lean-7/tests/test_a.py failed`;
    const quoted = steps.map((s) =>
      s.state === "direct" ? { ...s, outcome: { ...s.outcome, directVerify: { ...s.outcome?.directVerify, verdict: "unknown", reason } } } : s,
    ) as typeof steps;
    let body = "";
    const ctx = { repoRoot: "/srv/ci/checkout", issue: 7, run, steps: quoted } as never;
    await handbackOutcome(ctx, async (_r, _i, text) => void (body = text), async () => head);
    assert(body.includes("the gate said: word") && body.includes("<repo>") && !body.includes("/srv"), `(H) a path from ${String(before)} on: shown from the repository (${body})`);
  }
  const later = readyOf({ ...run, steps });
  assert(later.verdict === "could-not-verify", `(H) a run that never read origin again: could not verify (${said(later)})`);
}

// ── (O) ────────────────────────────────────────────────────────────────────────────────────────────
{
  const old = structuredClone(saved) as unknown as LeanRun;
  for (const { outcome } of old.steps) {
    if (outcome === undefined) continue;
    delete outcome.childEnded;
    delete outcome.readyFacts;
    delete outcome.ciHead;
    delete outcome.originHead;
    delete outcome.directVerify?.ready;
  }
  const v = readyOf(assertRunFile(old, "old.json"));
  assert(
    v.verdict === "could-not-verify" && v.reasons.every((r) => r.state === "could-not-verify"),
    `(O) an older state loads and could not be verified (${said(v)})`,
  );
  const counted = structuredClone(saved) as unknown as LeanRun;
  for (const { outcome } of counted.steps) {
    const facts = outcome?.readyFacts as { unsettled?: number; open?: number } | undefined;
    if (facts === undefined) continue;
    delete facts.unsettled;
    facts.open = 0;
  }
  const older = readyOf(assertRunFile(counted, "counted.json"));
  assert(part(older, "review")?.state === "could-not-verify", `(O) a review counted by the older rule: could not verify (${said(older)})`);
  for (const callerBase of [5, "", null, {}]) {
    let got = "refused";
    try {
      got = readyOf(assertRunFile({ ...structuredClone(saved), callerBase }, "bad.json")).verdict;
    } catch {}
    assert(got !== "yes", `(O) a malformed callerBase ${said(callerBase)} never says yes (${got})`);
  }
}

// ── (U) ────────────────────────────────────────────────────────────────────────────────────────────
// No setup file: the gate runs no command of the ticket, and reads the same criteria as the review.
for (const [label, body, why] of [
  ["a test criterion", issueWith(undefined), /^no command in the ticket, and the review and the tests are not both yes$/],
  ["a command criterion", issueWith(CHECK), /^no check ran and passed: AC1 \(command\)$/],
] as [string, string, RegExp][]) {
  for (const signal of [true, false]) {
    if (!signal && body === issueWith(CHECK)) continue;
    const rig = await unpreparedRig({ body, files: signal ? { "pytest.ini": "", "test_a.py": "def test_a():\n    pass\n" } : {} });
    const r = await rig.verb(DRAFT, {});
    const v = r.issue.ready as ReadyVerdict;
    const got = part(v, "requirements");
    assert(got?.state === "could-not-verify" && why.test(got.why), `(U) ${label}, ${signal ? "pytest" : "no runner"}: says why (${r.walk} ${said(v)})`);
  }
}
{
  // A contract the run derived stands on its record, and the issue has no block.
  const { dir, cleanup } = tempGitRepo("ready-derived");
  const spec = { problem: "the work", size: "S", criteria: [{ id: "AC1", text: "it works", verify: "test" }] };
  const run = { derivedSpec: { spec, model: "m", at: 1 } } as never;
  const r = reviewReady(run, { head: HEAD, issueBody: "prose", judged: [], complete: true });
  const base = worktreeCommit(dir, { "pytest.ini": "", "test_a.py": "def test_a():\n    pass\n" });
  const wt = specifyWorktreePath(dir, 7);
  git(dir, "worktree", "add", "-q", "-b", "lean/issue-7", wt, base);
  const g = await directVerifyOutcome(
    { repoRoot: dir, issue: 7, run: { ...(run as object), branch: "lean/issue-7", baseSha: base, deadlineMs: undefined, notConfigured: true }, now: Date.now, reserveMs: 0 } as never,
    { ...directVerifyDeps(), fetchIssueBody: async () => "prose" },
  );
  assert(r?.noCommand === true && g.ready?.ticket === r.ticket, `(U) a derived contract: the gate and the review hold the same ticket (${said([g, r])})`);
  cleanup();
}

// ── (V) ────────────────────────────────────────────────────────────────────────────────────────────
// A contract the run derived itself, from the verb to its end: every step reads it off the record.
{
  const derived = issueWith(undefined);
  const PY = { "pytest.ini": "", "test_a.py": "def test_a():\n    pass\n" };
  const passes = '#!/bin/sh\nfor a in "$@"; do case "$a" in --junitxml=*) printf \'<testsuite><testcase classname="test_a" name="test_a"/></testsuite>\' > "${a#--junitxml=}";; esac; done\n';
  for (const [label, argv, env, project, want, open] of [
    ["a prepared project whose CI is clean", ["7", "--json", "--spec-intake", "derive"], LAND, files(false), "yes", ""],
    // Such a run ends before `ci`, so no part of it reads the checks of its draft.
    ["an unprepared draft", [...DRAFT, "--spec-intake", "derive"], {}, PY, "could-not-verify", "ci"],
  ] as [string, string[], Record<string, string>, Record<string, string>, string, string][]) {
    const rig = await unpreparedRig({ body: "The work, in prose.", derived, files: project, ...(project === PY ? { edits: false, also: { "a.py": "x = 1\n" } } : {}), pytest: passes });
    const r = await rig.verb(argv, env);
    const v = r.issue.ready as ReadyVerdict;
    const parts = v.reasons.filter((x) => x.state !== "yes").map((x) => x.part);
    assert(
      r.run.derivedSpec !== undefined && v.verdict === want && parts.join() === open && part(v, "requirements")?.state === "yes",
      `(V) ${label}, a derived contract: ${want}, open: ${open || "none"} (${r.walk} ${said(v)})`,
    );
  }
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
