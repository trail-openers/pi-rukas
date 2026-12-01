/**
 * smoke-tests/test-lean-direct-proof-review-repath — #2761: a proof reviewer's HIGH finding is not
 * lost to the check-path rules.
 *
 *  - (P1) an absolute check path inside the scratch tree is read as its tree-relative path and proven;
 *    the brief says to write each check as a NEW file named relative to the tree root, with an example;
 *  - (P2) an absolute path outside the tree is still refused;
 *  - (P3) a HIGH finding on a tracked path is re-asked once, on the reviewer's own session, into a new
 *    untracked file and proven; the first reply's other finding stays verbatim; the record names the
 *    rule and that the re-ask re-pathed it;
 *  - (P4) a re-ask that fails leaves the finding unproven and records why;
 *  - (P5) the one re-ask per review is shared with #2757's unreadable-reply trigger;
 *  - (P6) a MEDIUM-only refused finding does not trigger a re-ask.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { put } from "./lib/lean-build-fixture.ts";
import {
  NEW_BEHAVIOUR_CHECK,
  REGRESSION_CHECK,
  direct,
  invariants as holds,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { CHECK, SESSION, USAGE, seam, withSession } from "./lib/lean-direct-proof-reask-fixture.ts";
import { byCheck, records } from "./lib/lean-direct-proof-record-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { type DispatchSpec, cleanupRoots, result } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const tmp = mkdtempSync(path.join(tmpdir(), "lean-proof-repath-"));

const TRACKED = 'FINDING: HIGH | a.ts | grep -q "a = 1" a.ts | a is no longer 1';
const B_LINE = "FINDING: MEDIUM | proof-checks/b.sh | sh proof-checks/b.sh | add() subtracts";
const REPATHED = `FINDING: HIGH | ${CHECK} | sh ${CHECK} | a is no longer 1`;
/** A re-ask that writes the check as a new file and restates the line. */
const repathSeam = (text = `${REPATHED}\nREVIEW: DONE`) =>
  seam({ ok: true, text, usage: USAGE, ms: 9 }, (ask) => put(ask.cwd, CHECK, REGRESSION_CHECK));

// (P1) an absolute in-tree check path is proven as its tree-relative path.
{
  const abs = async (spec: DispatchSpec) => {
    const cwd = spec.cwd as string;
    put(cwd, CHECK, REGRESSION_CHECK);
    const p = path.join(cwd, CHECK);
    return result({
      role: "developer",
      text: `FINDING: HIGH | ${p} | sh ${p} | a is no longer 1\nREVIEW: DONE`,
      ...withSession,
    });
  };
  const s = repathSeam();
  const r = await direct(abs, undefined, { continueSession: s.fn });
  holds(assert, "P1 absolute in-tree", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" && /findings=1 proven=1 provenRegression=1/.test(reason),
    `(P1) an absolute in-tree check path is proven (${reason})`,
  );
  assert(s.asks.length === 0, "(P1) an in-tree absolute path needs no re-ask");
  const rec = records(r.repoRoot)[0];
  assert(
    rec?.check === CHECK && rec.command === `sh ${CHECK}` && rec.pathRule === null,
    `(P1) the record holds the tree-relative path (${JSON.stringify(rec)})`,
  );
  const brief = r.briefs[0]?.prompt ?? "";
  assert(
    /NEW file/.test(brief) &&
      /never edit an existing file/i.test(brief) &&
      /relative to the tree root/.test(brief) &&
      /Example: FINDING: HIGH \| [^|]+ \| [^|]+ \| .+/.test(brief),
    "(P1) the brief says: a NEW file, never an existing one, relative to the root, with an example",
  );
}

// (P2) an absolute path outside the tree is refused.
{
  const outside = path.join(tmp, "out.sh");
  writeFileSync(outside, 'echo "AssertionError: outside"; exit 1\n');
  const r = await direct(
    reviewer({}, `FINDING: LOW | ${outside} | sh ${outside} | outside\nREVIEW: DONE`),
    undefined,
  );
  holds(assert, "P2 absolute outside", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      /proven=0/.test(reason) &&
      /LOW unproven \(the check path is absolute and outside the scratch tree/.test(reason),
    `(P2) an absolute out-of-tree check path is refused (${reason})`,
  );
  assert(
    records(r.repoRoot)[0]?.pathRule === "absolute",
    `(P2) the record names the rule (${JSON.stringify(records(r.repoRoot)[0])})`,
  );
}

// (P3) a tracked HIGH is re-asked into a new untracked file and proven; the other stays verbatim.
{
  const s = repathSeam();
  const r = await direct(
    reviewer(
      { "a.ts": "export const a = 1; // edited\n", "proof-checks/b.sh": NEW_BEHAVIOUR_CHECK },
      `${TRACKED}\n${B_LINE}\nREVIEW: DONE`,
      withSession,
    ),
    undefined,
    { continueSession: s.fn },
  );
  holds(assert, "P3 tracked re-pathed", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      /findings=2 proven=2 provenRegression=1 redAtBase=1/.test(reason) &&
      /reaskPaths=1 repathed=1/.test(reason),
    `(P3) the re-pathed HIGH is proven a regression (${reason})`,
  );
  const ask = s.asks[0];
  assert(
    s.asks.length === 1 &&
      ask?.transcriptPath === SESSION &&
      /a\.ts/.test(ask.prompt) &&
      /tracked/.test(ask.prompt) &&
      /new/i.test(ask.prompt) &&
      !/proof-checks\/b\.sh/.test(ask.prompt),
    `(P3) one re-ask names the refused finding and the rule only (${ask?.prompt})`,
  );
  assert(
    (r.outcome?.dispatches ?? []).length === 2 &&
      (r.outcome?.dispatches ?? []).every((d) => d.role === "proof-reviewer"),
    "(P3) the re-ask is billed as its own proof-reviewer row",
  );
  const recs = records(r.repoRoot);
  const high = byCheck(recs, CHECK);
  const b = byCheck(recs, "proof-checks/b.sh");
  assert(
    high?.pathRule === "tracked" &&
      high.repathed === true &&
      high.verdict === "regression" &&
      high.claim === "a is no longer 1" &&
      high.reviewReasked === true,
    `(P3) the record names the rule and the re-path (${JSON.stringify(high)})`,
  );
  assert(
    b?.pathRule === null && b.repathed === false && b.reask === false && b.verdict === "red-at-base",
    `(P3) the other finding is the first reply's, verbatim (${JSON.stringify(b)})`,
  );
}

// (P4) a re-ask that fails (a downgrade, an unreadable answer) leaves it unproven, with why.
for (const [tag, text, why] of [
  ["P4a downgrade", `${REPATHED.replace("HIGH", "LOW")}\nREVIEW: DONE`, /downgraded/],
  ["P4b unreadable", "Findings:\n- HIGH: x\nREVIEW: DONE", /unreadable/],
  ["P4c same path", `${TRACKED}\nREVIEW: DONE`, /kept the refused path/],
] as const) {
  const s = repathSeam(text);
  const r = await direct(reviewer({}, `${TRACKED}\nREVIEW: DONE`, withSession), undefined, {
    continueSession: s.fn,
  });
  holds(assert, tag, r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      /proven=0/.test(reason) &&
      /reaskPaths=1 repathed=0/.test(reason) &&
      /HIGH unproven \(the check path is tracked.*not re-pathed/.test(reason),
    `(${tag}) a failed re-ask leaves the finding unproven (${reason})`,
  );
  const rec = records(r.repoRoot)[0];
  assert(
    rec?.check === "a.ts" &&
      rec.pathRule === "tracked" &&
      rec.repathed === false &&
      rec.verdict === "unproven" &&
      why.test(rec.why),
    `(${tag}) the record says why (${JSON.stringify(rec)})`,
  );
}

// (P5) one re-ask per review: an unreadable first reply spends it, so a refused HIGH is not re-asked.
{
  const s = seam({ ok: true, text: `${TRACKED}\nREVIEW: DONE`, usage: USAGE, ms: 9 });
  const r = await direct(
    reviewer({}, `Findings (a heading):\n${TRACKED}\nREVIEW: DONE`, withSession),
    undefined,
    { continueSession: s.fn },
  );
  holds(assert, "P5 shared cap", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    s.asks.length === 1 && r.outcome?.kind === "done" && /reask=true/.test(reason),
    `(P5) exactly one re-ask across both triggers (${s.asks.length}: ${reason})`,
  );
  const rec = records(r.repoRoot)[0];
  assert(
    rec?.pathRule === "tracked" && rec.repathed === false && /one re-ask was spent/.test(rec.why),
    `(P5) the refused HIGH records the spent re-ask (${JSON.stringify(rec)})`,
  );
}

// (P6) a MEDIUM-only refused finding does not trigger a re-ask.
{
  const s = repathSeam();
  const r = await direct(
    reviewer({}, `${TRACKED.replace("HIGH", "MEDIUM")}\nREVIEW: DONE`, withSession),
    undefined,
    { continueSession: s.fn },
  );
  holds(assert, "P6 medium only", r);
  const rec = records(r.repoRoot)[0];
  assert(
    s.asks.length === 0 && !/reaskPaths/.test(r.outcome?.reason ?? ""),
    `(P6) no re-ask for a MEDIUM refusal (${r.outcome?.reason})`,
  );
  assert(
    rec?.pathRule === "tracked" && rec.repathed === false,
    `(P6) the record names the rule (${JSON.stringify(rec)})`,
  );
}

rmSync(tmp, { recursive: true, force: true });
cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-repath");
