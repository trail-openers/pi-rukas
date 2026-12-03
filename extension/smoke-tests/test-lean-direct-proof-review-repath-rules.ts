/**
 * smoke-tests/test-lean-direct-proof-review-repath-rules — #2761's fix round: the rules around the
 * path re-ask.
 *
 *  - (Q1/Q2) a command that names the scratch tree's absolute path (`cd <root> &&`) is unproven,
 *    for an absolute and a relative check path alike, and with the fix loop on no fixer runs;
 *  - (Q3) a ref that moves during the path re-ask is incomplete and still records the findings;
 *  - (Q4) with the fix loop on, a re-pathed HIGH regression reaches the fixer as blocking;
 *  - (Q5-Q7) a CRITICAL, a `missing` and an `outside` refusal are each re-asked and proven;
 *  - (Q8) a re-path onto another finding's path (`./` spelling, or another refused original) and
 *    (Q9) a changed claim are not re-pathed;
 *  - (Q10) no session to resume: no ask is counted on the reason, and the record says why;
 *  - (Q11) a check FILE that names the scratch root is unproven and fixes nothing; (Q12) a sibling
 *    path that only starts with the root is not the root.
 */
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { commandNamesRoot } from "../src/lean-direct-proof-review-checks.ts";
import { put } from "./lib/lean-build-fixture.ts";
import { ADD, ISSUE, ON, children } from "./lib/lean-direct-proof-fix-fixture.ts";
import {
  NEW_BEHAVIOUR_CHECK,
  REGRESSION_CHECK,
  SUBTRACT_CHECK,
  direct,
  invariants as holds,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { CHECK, USAGE, seam, withSession } from "./lib/lean-direct-proof-reask-fixture.ts";
import { byCheck, records } from "./lib/lean-direct-proof-record-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { type DispatchSpec, cleanupRoots, git, result } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const tmp = mkdtempSync(path.join(tmpdir(), "lean-proof-repath-rules-"));
const deps = { fetchIssueBody: async () => ISSUE };
const CLAIM = "a is no longer 1";
const TRACKED = `FINDING: HIGH | a.ts | grep -q "a = 1" a.ts | ${CLAIM}`;
const REPATHED = `FINDING: HIGH | ${CHECK} | sh ${CHECK} | ${CLAIM}`;
/** A re-ask that writes `body` at `check` and answers `text`. */
const repath = (
  text: string,
  check = CHECK,
  body = REGRESSION_CHECK,
  effect = (_c: string) => {},
) =>
  seam({ ok: true, text, usage: USAGE, ms: 9 }, (ask) => {
    put(ask.cwd, check, body);
    effect(ask.cwd);
  });
/** A reviewer whose reply is built from the scratch tree's path. */
const rooted = (line: (cwd: string) => string) => async (spec: DispatchSpec) => {
  const cwd = spec.cwd as string;
  put(cwd, CHECK, REGRESSION_CHECK);
  return result({ role: "developer", text: `${line(cwd)}\nREVIEW: DONE`, ...withSession });
};

// (Q1) an absolute check with `cd <scratch> &&`, fix loop ON: unproven, and no fixer runs.
{
  const r = await direct(
    rooted((c) => `FINDING: HIGH | ${c}/${CHECK} | cd ${c} && sh ${c}/${CHECK} | ${CLAIM}`),
    undefined,
    deps,
    () => {},
    () => {},
    ON,
  );
  holds(assert, "Q1 rooted absolute", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      /proven=0/.test(reason) &&
      /HIGH unproven \(the command names the scratch tree's absolute path/.test(reason) &&
      !/proof fix:/.test(reason),
    `(Q1) a command naming the scratch root is unproven and fixes nothing (${reason})`,
  );
}

// (Q2) the same shape on a relative check path.
{
  const r = await direct(
    rooted((c) => `FINDING: HIGH | ${CHECK} | cd ${c} && sh ${CHECK} | ${CLAIM}`),
    undefined,
  );
  holds(assert, "Q2 rooted relative", r);
  assert(
    /HIGH unproven \(the command names the scratch tree's absolute path/.test(
      r.outcome?.reason ?? "",
    ),
    `(Q2) a relative check run through the scratch root is unproven (${r.outcome?.reason})`,
  );
}

// (Q3) a ref moved during the path re-ask: incomplete, and the findings are still recorded.
{
  const s = repath(`${REPATHED}\nREVIEW: DONE`, CHECK, REGRESSION_CHECK, (cwd) =>
    git(path.resolve(cwd, "..", ".."), "tag", "moved-by-reask"),
  );
  const r = await direct(reviewer({}, `${TRACKED}\nREVIEW: DONE`, withSession), undefined, {
    continueSession: s.fn,
  });
  holds(assert, "Q3 moved", r, { moved: true });
  const reason = r.outcome?.reason ?? "";
  const rec = records(r.repoRoot)[0];
  assert(
    r.outcome?.kind === "error" &&
      /after the proof reviewer's path re-ask ran/.test(reason) &&
      /findings=1/.test(reason) &&
      /checks=\.pi\/lean-state/.test(reason),
    `(Q3) a ref moved by the path re-ask is incomplete and names the record (${reason})`,
  );
  assert(
    rec?.check === CHECK &&
      rec.verdict === "not-checked" &&
      rec.pathRule === "tracked" &&
      rec.repathed === true,
    `(Q3) the re-pathed finding is recorded (${JSON.stringify(rec)})`,
  );
}

// (Q4) fix loop ON: a re-pathed HIGH regression reaches the fixer as blocking.
{
  const claim = "add subtracts";
  const s = repath(
    `FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | ${claim}\nREVIEW: DONE`,
    "proof-checks/b.sh",
    SUBTRACT_CHECK,
  );
  const r = await direct(
    children(reviewer({}, `FINDING: HIGH | a.ts | sh a.ts | ${claim}\nREVIEW: DONE`, withSession), [
      (wt) => {
        put(wt, "feature.ts", ADD);
        return "fixed add";
      },
    ]),
    undefined,
    { ...deps, continueSession: s.fn },
    () => {},
    () => {},
    ON,
  );
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      /reaskPaths=1 repathed=1/.test(reason) &&
      /proof fix: rounds=1 accepted=1 fixed=1/.test(reason) &&
      r.children === 3,
    `(Q4) the re-pathed blocking finding is fixed (${r.children}: ${reason || r.threw?.message})`,
  );
}

// (Q5) a CRITICAL on a tracked path is re-asked and proven.
{
  const s = repath(`${REPATHED.replace("HIGH", "CRITICAL")}\nREVIEW: DONE`);
  const r = await direct(
    reviewer({}, `${TRACKED.replace("HIGH", "CRITICAL")}\nREVIEW: DONE`, withSession),
    undefined,
    { continueSession: s.fn },
  );
  holds(assert, "Q5 critical", r);
  assert(
    /provenRegression=1 redAtBase=0 provenCritical=1/.test(r.outcome?.reason ?? "") &&
      byCheck(records(r.repoRoot), CHECK)?.repathed === true,
    `(Q5) a re-pathed CRITICAL is proven (${r.outcome?.reason})`,
  );
}

// (Q6) a `missing` check (never written) and (Q7) an `outside` one (a link out of the tree).
{
  const outside = path.join(tmp, "out.sh");
  writeFileSync(outside, REGRESSION_CHECK);
  const link = (spec: DispatchSpec) => {
    put(spec.cwd as string, "proof-checks/keep", "");
    symlinkSync(outside, path.join(spec.cwd as string, "proof-checks/l.sh"));
  };
  for (const [tag, check, rule, arrange] of [
    ["Q6 missing", "proof-checks/gone.sh", "missing", (_s: DispatchSpec) => {}],
    ["Q7 outside", "proof-checks/l.sh", "outside", link],
  ] as const) {
    const s = repath(`${REPATHED}\nREVIEW: DONE`);
    const first = reviewer({}, `FINDING: HIGH | ${check} | sh ${check} | ${CLAIM}\nREVIEW: DONE`, {
      ...withSession,
    });
    const r = await direct(
      async (spec, o) => {
        arrange(spec);
        return first(spec, o);
      },
      undefined,
      { continueSession: s.fn },
    );
    holds(assert, tag, r);
    const rec = records(r.repoRoot)[0];
    assert(
      s.asks.length === 1 &&
        /provenRegression=1/.test(r.outcome?.reason ?? "") &&
        rec?.pathRule === rule &&
        rec.repathed === true,
      `(${tag}) the ${rule} check is re-asked and proven (${r.outcome?.reason}; ${JSON.stringify(rec)})`,
    );
  }
}

// (Q8) a re-path onto a path another finding names is refused: `./` of a kept finding, or another
// refused finding's original path.
{
  const b = "FINDING: MEDIUM | proof-checks/b.sh | sh proof-checks/b.sh | add() subtracts";
  const dot = repath(
    `FINDING: HIGH | ./proof-checks/b.sh | sh ./proof-checks/b.sh | ${CLAIM}\nREVIEW: DONE`,
  );
  const r1 = await direct(
    reviewer(
      { "proof-checks/b.sh": NEW_BEHAVIOUR_CHECK },
      `${TRACKED}\n${b}\nREVIEW: DONE`,
      withSession,
    ),
    undefined,
    { continueSession: dot.fn },
  );
  const a = byCheck(records(r1.repoRoot), "a.ts");
  assert(
    a?.repathed === false && /another finding's check proof-checks\/b\.sh/.test(a.why),
    `(Q8) a ./ alias of a kept finding's check is not a re-path (${JSON.stringify(a)})`,
  );
  const two = `${TRACKED}\nFINDING: HIGH | feature.ts | sh feature.ts | two`;
  const swap = repath(
    `FINDING: HIGH | feature.ts | sh feature.ts | ${CLAIM}\nFINDING: HIGH | proof-checks/n.sh | sh proof-checks/n.sh | two\nREVIEW: DONE`,
  );
  const r2 = await direct(reviewer({}, `${two}\nREVIEW: DONE`, withSession), undefined, {
    continueSession: swap.fn,
  });
  const first = byCheck(records(r2.repoRoot), "a.ts");
  assert(
    first?.repathed === false && /another finding's check feature\.ts/.test(first.why),
    `(Q8) another refused finding's original path is not a re-path (${JSON.stringify(first)})`,
  );
}

// (Q9) a re-ask that changes the claim does not re-path it.
{
  const s = repath(`${REPATHED.replace(CLAIM, "something else")}\nREVIEW: DONE`);
  const r = await direct(reviewer({}, `${TRACKED}\nREVIEW: DONE`, withSession), undefined, {
    continueSession: s.fn,
  });
  const rec = records(r.repoRoot)[0];
  assert(
    rec?.repathed === false && /changed the claim/.test(rec.why) && rec.verdict === "unproven",
    `(Q9) a changed claim is not re-pathed (${JSON.stringify(rec)})`,
  );
}

// (Q10) no session seam: nothing is asked, so no ask is counted; the record says why.
{
  const r = await direct(reviewer({}, `${TRACKED}\nREVIEW: DONE`), undefined);
  holds(assert, "Q10 no seam", r);
  const rec = records(r.repoRoot)[0];
  assert(
    !/reaskPaths/.test(r.outcome?.reason ?? "") &&
      rec?.repathed === false &&
      /not re-pathed: no re-ask: the step has no session seam/.test(rec.why),
    `(Q10) an ask never made is not counted, and the record says why (${r.outcome?.reason}; ${JSON.stringify(rec)})`,
  );
}

// (Q11) a check FILE that names the scratch root (`cd <scratch>`), fix loop ON: unproven, no fixer.
{
  const r = await direct(
    async (spec: DispatchSpec) => {
      const cwd = spec.cwd as string;
      put(cwd, CHECK, `cd ${cwd} && ${REGRESSION_CHECK}`);
      return result({ role: "developer", text: `${REPATHED}\nREVIEW: DONE`, ...withSession });
    },
    undefined,
    deps,
    () => {},
    () => {},
    ON,
  );
  holds(assert, "Q11 rooted check file", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done" &&
      /proven=0/.test(reason) &&
      /HIGH unproven \(the check file names the scratch tree's absolute path/.test(reason) &&
      !/proof fix:/.test(reason),
    `(Q11) a check file naming the scratch root is unproven and fixes nothing (${reason})`,
  );
}

// (Q12) a sibling path that only starts with the root (`<scratch>-notes.txt`) is not the root.
{
  const r = await direct(
    rooted((c) => `FINDING: HIGH | ${CHECK} | sh ${CHECK} ${c}-notes.txt | ${CLAIM}`),
    undefined,
  );
  holds(assert, "Q12 sibling path", r);
  assert(
    /findings=1 proven=1 provenRegression=1/.test(r.outcome?.reason ?? ""),
    `(Q12) a sibling of the scratch root is not refused (${r.outcome?.reason})`,
  );
}

// (Q13) the root as a whole path, whatever follows it: `:` (a PYTHONPATH entry), `|`, `>`, `,`,
// braces and brackets all name the root; a sibling that only extends its last component does not.
{
  const root = mkdtempSync(path.join(tmpdir(), "lean-root-"));
  for (const text of [
    `PYTHONPATH=${root}:$PYTHONPATH pytest t.py`,
    `cd ${root}|| exit 1`,
    `cd ${root}>/dev/null`,
    `ROOT=${root}, x`,
    `{${root}}`,
    `[${root}]`,
    `cd ${root}`,
    `pytest --rootdir=${root} t.py`,
  ])
    assert(commandNamesRoot(root, text), `(Q13) names the root: ${text.replace(root, "<root>")}`);
  for (const text of [`ls ${root}-notes`, `ls ${root}.bak`, `ls ${root}_x`, `ls ${root}2`])
    assert(!commandNamesRoot(root, text), `(Q13) a sibling: ${text.replace(root, "<root>")}`);
  rmSync(root, { recursive: true, force: true });
}

rmSync(tmp, { recursive: true, force: true });
cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-repath-rules");
