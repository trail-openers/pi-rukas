#!/usr/bin/env bun
/**
 * The ready verdict of a direct run (`lean-ready-verdict.ts`): `yes` only when every fact is there, positive
 * and about the one head.
 *  - (T) from a full set of positive facts, each fact removed, worsened or moved to another head: never yes;
 *  - (V) the review part's rule, bucket by bucket, and a MEDIUM or LOW finding read from the review's own
 *    verdicts: proven and red at the base too is disclosed, never judged is `could not verify`;
 *  - (Q) the reasons quote a run's words into a public comment: a secret goes before the clip;
 *  - (L) the step log: a repair visit's new head, and a CI answer older than the newest direct step;
 *  - (S) the result's one shape: a direct run has `head` and `parts` and no `attempts`.
 */
import { leanFields } from "../src/headless/work-lean-fields.ts";
import type { ProofVerdict } from "../src/lean-direct-proof-review-checks.ts";
import type { ReviewReady } from "../src/lean-ready-facts.ts";
import { gateReadyField, readyFields, reviewReady } from "../src/lean-ready-facts.ts";
import {
  type DirectReady,
  type DirectReadyFacts,
  directReady,
  directReadyOf,
} from "../src/lean-ready-verdict.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import type { LeanRun, Step } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const HEAD = "a".repeat(40);
const OTHER = "b".repeat(40);
const said = (v: unknown): string => JSON.stringify(v);
const part = (v: DirectReady, name: string) => v.parts.find((r) => r.part === name);
const NOT = "could not verify";

// ── (T) ────────────────────────────────────────────────────────────────────────────────────────────
const full = (): Required<Omit<DirectReadyFacts, "callerBase">> => ({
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
    ...{ head: HEAD, complete: true, regressions: 0, holding: 0, unjudged: 0, disclosed: 0 },
    ...{ last: false, ticket: "t" },
  },
  ci: { head: HEAD },
});
{
  const v = directReady(full());
  assert(v.verdict === "yes" && v.head === HEAD && v.parts.length === 6, `(T) every fact positive: yes (${said(v)})`);
}
// Every leaf of the facts, removed. The ones that only add a warning are absent on a good record.
const HARMLESS = ["gate.reason", "gate.roster.failed", "gate.roster.editedFiles", "gate.roster.passed"];
let removed = 0;
const removeEach = (node: Record<string, unknown>, at: string[]): void => {
  for (const key of Object.keys(node)) {
    const name = [...at, key].join(".");
    if (!HARMLESS.includes(name)) {
      const facts = full() as unknown as Record<string, unknown>;
      let holder = facts;
      for (const k of at) holder = holder[k] as Record<string, unknown>;
      delete holder[key];
      // What a file holds is rebuilt on load, so a broken record is judged as the loader leaves it.
      const { ready, ...rest } = (facts.gate ?? {}) as { ready?: unknown };
      if (facts.gate !== undefined) facts.gate = { ...rest, ...gateReadyField(ready) };
      const r = readyFields({ readyFacts: facts.review }).readyFacts;
      const { review, ...others } = facts;
      const v = directReady({ ...others, ...(r === undefined ? {} : { review: r }) } as DirectReadyFacts);
      removed++;
      assert(v.verdict === NOT, `(T) without ${name}: could not verify (${said(v)})`);
    }
    const next = node[key];
    if (typeof next === "object" && next !== null && !Array.isArray(next))
      removeEach(next as Record<string, unknown>, [...at, key]);
  }
};
removeEach(full() as unknown as Record<string, unknown>, []);
assert(removed >= 26, `(T) the walk removed every fact (${String(removed)})`);

type Full = ReturnType<typeof full>;
const ready = (f: Full) => f.gate.ready as NonNullable<Full["gate"]["ready"]>;
const roster = (f: Full) => f.gate.roster as NonNullable<Full["gate"]["roster"]>;
for (const [label, worsen, want, where] of [
  ["a broken test", (f) => void (f.gate.newlyFailing = ["t::x"]), "no", "tests"],
  ["a broken tier", (f) => void (f.gate.tierRed = { name: "fast", reason: "x" }), "no", "tests"],
  ["a failed command", (f) => void (ready(f).failed = ["AC1"]), "no", "requirements"],
  ["red CI", (f) => void (f.ci.red = "checks not passing: unit"), "no", "ci"],
  ["a child that did not end", (f) => void (f.finisher.ended = false), NOT, "finisher"],
  ["a red gate that names nothing", (f) => void (f.gate.verdict = "red"), NOT, "tests"],
  ["an unknown gate", (f) => void (f.gate.verdict = "unknown"), NOT, "tests"],
  ["a ticket without a command", (f) => void Object.assign(f.review, { noCommand: true, ticket: "u" }), NOT, "requirements"],
  ["a cut gate", (f) => void (f.gate.wallCut = true), NOT, "tests"],
  ["no test ran", (f) => void (roster(f).total = 0), NOT, "tests"],
  ["no test passed", (f) => void (roster(f).passed = 0), NOT, "tests"],
  ["an edited test whose old version fails", (f) => void (roster(f).baseVersionRed = 1), NOT, "tests"],
  ["a doubt about the tests", (f) => void (ready(f).doubts = ["tests/helper.py"]), NOT, "tests"],
  ["a criterion no command passed", (f) => void (ready(f).unproven = ["AC2 (test)"]), NOT, "requirements"],
  ["another ticket at the review", (f) => void (f.review.ticket = "u"), NOT, "requirements"],
  ["a path a person merges", (f) => void (ready(f).heldPaths = ["AGENTS.md"]), NOT, "paths"],
  ["another published head", (f) => void (f.head = OTHER), NOT, "tests"],
  ["another finisher head", (f) => void (f.finisher.head = OTHER), NOT, "finisher"],
  ["another gate head", (f) => void (f.gate.verifiedHead = OTHER), NOT, "requirements"],
  ["another reviewed head", (f) => void (f.review.head = OTHER), NOT, "review"],
  ["another CI head", (f) => void (f.ci.head = OTHER), NOT, "ci"],
  ["a stacked run", (f) => void Object.assign(f, { callerBase: "feat/x" }), NOT, "paths"],
] as [string, (f: Full) => void, string, string][]) {
  const facts = full();
  worsen(facts);
  const v = directReady(facts);
  assert(v.verdict === want && part(v, where)?.state === want, `(T) ${label}: ${want} from ${where} (${said(v)})`);
}
{
  const facts = full();
  facts.review.regressions = 1;
  delete (facts.ci as { head?: string }).head;
  assert(directReady(facts).verdict === "no", "(T) a no wins over could not verify");
}

// ── (V) ────────────────────────────────────────────────────────────────────────────────────────────
for (const [label, over, want, why] of [
  ["a regression", { regressions: 1 }, "no", /1 finding\(s\) proven: the check passes at the base/],
  ["a regression in a review that did not finish", { regressions: 1, complete: false }, "no", /proven/],
  ["a CRITICAL or HIGH finding that holds", { holding: 1 }, "no", /CRITICAL or HIGH severity proven/],
  ["one that holds on the last review", { holding: 1, last: true }, "no", /where the base fails too/],
  ["one whose check never answered", { unjudged: 2 }, NOT, /^2 finding\(s\) whose check never answered$/],
  ["a review that did not finish", { complete: false }, NOT, /^the review did not finish$/],
  ["MEDIUM or LOW ones, disclosed", { disclosed: 3 }, "yes", /no finding holds; 3 finding\(s\) of MEDIUM or LOW severity disclosed$/],
  ["only refuted ones", {}, "yes", /^the review finished, and no finding holds$/],
] as [string, Partial<ReviewReady>, string, RegExp][]) {
  const facts = full();
  Object.assign(facts.review, over);
  const got = part(directReady(facts), "review");
  assert(got?.state === want && why.test(got.why), `(V) ${label}: ${want} (${said(got)})`);
}
{
  const body = renderPiSpec({
    problem: "the work",
    size: "S",
    criteria: [{ id: "AC1", text: "it works", verify: "command", command: "tests/a.test.sh" }],
  } as Parameters<typeof renderPiSpec>[0]);
  for (const severity of ["MEDIUM", "LOW"]) {
    for (const [label, over, want, why] of [
      ["proven, red at the base too", { proven: true, regression: false }, "yes", /1 finding\(s\) of MEDIUM or LOW severity disclosed$/],
      ["green at the head", { greenAtHead: true }, "yes", /^the review finished, and no finding holds$/],
      ["refused", { refused: true }, NOT, /^1 finding\(s\) whose check never answered$/],
      ["not run", { notRun: true }, NOT, /^1 finding\(s\) whose check never answered$/],
      ["stopped by the clock", { stopped: "the step's stop" }, NOT, /^1 finding\(s\) whose check never answered$/],
      ["red without an assertion", {}, NOT, /^1 finding\(s\) whose check never answered$/],
    ] as [string, Partial<ProofVerdict>, string, RegExp][]) {
      const verdict = { proven: false, why: "x", ...over } as ProofVerdict;
      const judged = [{ finding: { severity, check: "c", command: "sh c", claim: "x" }, verdict }] as never;
      const r = reviewReady({}, { head: HEAD, issueBody: body, judged, complete: true }, false);
      const facts = full();
      if (r !== undefined) facts.review = r;
      const got = part(directReady(facts), "review");
      assert(
        r !== undefined && got?.state === want && why.test(got.why),
        `(V) a ${severity} finding, ${label}: ${want} (${said(got)})`,
      );
    }
  }
}

// ── (Q) ────────────────────────────────────────────────────────────────────────────────────────────
for (const [label, worsen] of [
  ["unknown", (f) => void (f.gate.verdict = "unknown")],
  ["unknown without a head", (f) => void Object.assign(f.gate, { verdict: "unknown", verifiedHead: undefined })],
  ["cut", (f) => void (f.gate.wallCut = true)],
  ["with a doubt", (f) => void (ready(f).doubts = ["tests/helper.py"])],
] as [string, (f: Full) => void][]) {
  const facts = full();
  facts.gate.reason = `direct verify (telemetry only): project roster: at head:\nthe run was killed ${"x".repeat(900)}`;
  worsen(facts);
  const t = part(directReady(facts), "tests");
  const clipped = /; the gate said: project roster: at head: the run was killed x+…$/.test(t?.why ?? "");
  assert(t?.state === NOT && clipped && (t?.why.length ?? 0) < 700, `(Q) a gate ${label}: its own words, clipped (${said(t)})`);
}
{
  const token = `ghp_${"Ab3".repeat(12)}`;
  for (const [label, quote] of [
    ["the gate's words", (f, text) => void Object.assign(f.gate, { verdict: "unknown", reason: text })],
    ["a test's name", (f, text) => void (f.gate.newlyFailing = [text])],
  ] as [string, (f: Full, text: string) => void][])
    for (const before of [260, 280, 295, 299]) {
      const facts = full();
      quote(facts, `${"word ".repeat(60).slice(0, before - 1)} ${token} end`);
      const why = part(directReady(facts), "tests")?.why ?? "";
      assert(why.includes("word word") && !why.includes("gh"), `(Q) ${label}, a token from ${String(before)} on: none of it shows`);
    }
}

// ── (L) ────────────────────────────────────────────────────────────────────────────────────────────
{
  const f = full();
  let n = 0;
  const step = (state: string, outcome: object): Step =>
    ({ key: `7:${state}:${String(++n)}`, state, startedAt: n, outcome: { kind: "done", ...outcome } }) as Step;
  const direct = (head: string) => step("direct", { kind: "delivered", directHead: head, childEnded: true, directVerify: { ...f.gate, verifiedHead: head } });
  const reviewed = (head: string, over: Partial<ReviewReady> = {}) => step("review", { readyFacts: { ...f.review, head, ...over } });
  const publish = (head: string) => step("publish", { publishedHead: head });
  const ci = step("ci", { kind: "green" });
  const good = [direct(HEAD), publish(HEAD), reviewed(HEAD), ci];
  const v = directReadyOf({ steps: good }, HEAD);
  assert(v.verdict === "yes", `(L) a clean run read from its log: yes (${said(v)})`);
  // A review that found a hold sends the run to a repair visit; the new head has no review yet.
  const repaired = [direct(OTHER), publish(OTHER), reviewed(OTHER, { holding: 1 }), direct(HEAD), publish(HEAD)];
  const r = directReadyOf({ steps: repaired }, HEAD);
  assert(part(r, "review")?.why === "read at another head" && r.verdict === NOT, `(L) an old review of an old head: another head (${said(r)})`);
  const stale = directReadyOf({ steps: [direct(OTHER), publish(OTHER), reviewed(OTHER), ci, direct(HEAD), publish(HEAD), reviewed(HEAD)] }, HEAD);
  assert(part(stale, "ci")?.state === NOT && stale.verdict === NOT, `(L) CI from before the newest direct step: not read (${said(stale)})`);
  const notRun = directReadyOf({ steps: [...good.slice(0, 3), step("ci", { kind: "red", ciNotRun: true })] }, HEAD);
  assert(part(notRun, "ci")?.state === NOT, `(L) a CI that did not run: could not verify (${said(part(notRun, "ci"))})`);
  const red = directReadyOf({ steps: [...good.slice(0, 3), step("ci", { kind: "red", reason: "checks failed" })] }, HEAD);
  assert(part(red, "ci")?.state === "no", `(L) red CI: no (${said(part(red, "ci"))})`);
  const handback = step("handback", { originHead: OTHER });
  assert(directReadyOf({ steps: [...good, handback] }).verdict === NOT, "(L) origin moved after the run: another head");
  assert(directReadyOf({ steps: good.filter((s) => s.state !== "publish") }, HEAD).head === null, "(L) nothing published: no head");

  // ── (S) ──────────────────────────────────────────────────────────────────────────────────────────
  const shape = leanFields({ steps: [...good, step("handback", { originHead: HEAD })] } as LeanRun, 300).ready;
  const lines = shape?.reasons.every((r, i) => r.startsWith(`${shape.parts?.[i]?.part}: yes, `));
  assert(shape?.verdict === "yes" && shape.head === HEAD && shape.parts?.length === 6 && lines === true, `(S) a direct run: verdict, head, parts and one reason per part (${said(shape)})`);
  assert(shape !== undefined && !("attempts" in shape) && !("pick" in shape), "(S) a direct run has no attempts and no pick");
  const before = leanFields({ steps: [step("ready", {})] } as LeanRun, 300);
  assert(before.ready === undefined, `(S) a run that never reached direct: no verdict (${said(before)})`);
}

process.exit(failures());
