/**
 * smoke-tests/test-lean-direct-proof-record-arms — #2758's records on the arms that do not end
 * `done`, and the verdict words a counter must not conflate.
 *
 *  - (E1) a step stopped at entry returns the parent's incomplete reason byte for byte, writes no
 *    record and throws nothing;
 *  - (T1) a throw after the findings are stated (the scratch tree cannot be reset) still writes them;
 *  - (S1) a clock stop mid-checks is incomplete, names the file, and records `stopped` and
 *    `not-reached` apart;
 *  - (R1) a failed re-ask records the first reply's grammar-valid findings as `not-checked`, with
 *    the check text the reviewer wrote; (R2) a tracked path's text is never read;
 *  - (V1) a check red at the head whose base run is unreadable is `proven-base-unrunnable`;
 *  - (F1) two findings on one check with different commands are each run and keep their own readings;
 *  - (L1) a round whose scratch tree cannot be laid is recorded `lay-failed`.
 */
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { put } from "./lib/lean-build-fixture.ts";
import {
  ADD,
  B_FINDING,
  GUARD_CHECK,
  ISSUE,
  ON,
  children,
} from "./lib/lean-direct-proof-fix-fixture.ts";
import {
  REGRESSION_CHECK,
  SUBTRACT_CHECK,
  direct,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { CHECK, FINDING, USAGE, seam, withSession } from "./lib/lean-direct-proof-reask-fixture.ts";
import { REL, byCheck, records } from "./lib/lean-direct-proof-record-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { type ReviewDeps, cleanupRoots, stepGitEnv } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const tmp = mkdtempSync(path.join(tmpdir(), "lean-proof-record-"));
const deps = { fetchIssueBody: async () => ISSUE };
const B = { "proof-checks/b.sh": SUBTRACT_CHECK };

/** A clock that is live once `marker` exists: the cycle deadline is then inside the reserve. */
function clockAt(marker: string) {
  const deadline = 10 * 3_600_000;
  return (ctx: Parameters<NonNullable<Parameters<typeof direct>[4]>>[0]) => {
    ctx.run.deadlineMs = deadline;
    ctx.now = () => (existsSync(marker) ? deadline - 1 : 1);
  };
}

/** An exec that refuses the `n`th (1-based) `reset --hard` in the review's own scratch tree. */
function refuseReset(n: number): ReviewDeps["exec"] {
  let seen = 0;
  return (cmd, o) => {
    if ((o?.argv ?? []).includes("--hard") && /-proof-1$/.test(String(o?.cwd ?? ""))) {
      seen++;
      if (seen === n) return Promise.reject(new Error("reset refused by the row"));
    }
    return execp(cmd, { ...(o ?? {}), env: { ...stepGitEnv(), ...(o?.env ?? {}) } });
  };
}

// (E1) a stop at entry: the parent's reason, byte for byte, and no record.
{
  const marker = path.join(tmp, "e1");
  writeFileSync(marker, "");
  const r = await direct(reviewer({}, "REVIEW: DONE"), undefined, {}, () => {}, clockAt(marker));
  const o = r.outcome;
  assert(
    r.threw === undefined &&
      o?.kind === "error" &&
      r.briefs.length === 0 &&
      o.reason ===
        `${o.message}; findings=0 proven=0 provenRegression=0 redAtBase=0 provenCritical=0 selfReview=true` &&
      !existsSync(path.join(r.repoRoot, REL)),
    `(E1) an entry stop is the parent's incomplete record (${o?.reason ?? r.threw?.message})`,
  );
}

// (T1) the scratch tree cannot be reset after the findings are stated: the step throws, and the
// records are written before the tree is removed.
{
  const r = await direct(
    reviewer(
      { "proof-checks/a.sh": REGRESSION_CHECK },
      "FINDING: CRITICAL | proof-checks/a.sh | sh proof-checks/a.sh | a changed\nREVIEW: DONE",
    ),
    undefined,
    { exec: refuseReset(1) },
  );
  const a = byCheck(records(r.repoRoot), "proof-checks/a.sh");
  assert(
    /could not reset the scratch tree/.test(r.threw?.message ?? "") &&
      r.leftovers.length === 0 &&
      a?.verdict === "not-reached" &&
      a.headRuns.length === 0 &&
      a.checkText === REGRESSION_CHECK,
    `(T1) a throw still writes the stated findings (${r.threw?.message}; ${JSON.stringify(a)})`,
  );
}

// (S1) a stop mid-checks: the proven finding, the stopped one and the unreached one, apart.
{
  const marker = path.join(tmp, "s1");
  const regress = REGRESSION_CHECK.replace(
    'grep -q "a = 1" a.ts ||',
    `grep -q "a = 1" a.ts && { touch ${marker}; exit 0; };`,
  );
  const red = 'echo "AssertionError: l"; exit 1\n';
  const r = await direct(
    reviewer(
      { "proof-checks/a.sh": regress, "proof-checks/l.sh": red, "proof-checks/m.sh": red },
      [
        "FINDING: CRITICAL | proof-checks/a.sh | sh proof-checks/a.sh | a changed",
        "FINDING: LOW | proof-checks/l.sh | sh proof-checks/l.sh | low",
        "FINDING: LOW | proof-checks/m.sh | sh proof-checks/m.sh | lower",
        "REVIEW: DONE",
      ].join("\n"),
    ),
    undefined,
    {},
    () => {},
    clockAt(marker),
  );
  const recs = records(r.repoRoot);
  const words = recs.map((x) => `${x.check.slice(13)}:${x.verdict}`).join(",");
  assert(
    r.outcome?.kind === "error" &&
      (r.outcome.reason ?? "").includes(`selfReview=true checks=${REL}; DISCLOSED:`) &&
      words === "a.sh:regression,l.sh:stopped,m.sh:not-reached",
    `(S1) an incomplete review records stopped and not-reached apart (${words}; ${r.outcome?.reason})`,
  );
}

// (R1) the re-ask fails: the first reply's grammar-valid finding is recorded, never checked, with
// the check file the reviewer wrote.
{
  const s = seam({ ok: true, text: "Findings:\n- HIGH: x\nREVIEW: DONE", usage: USAGE, ms: 9 });
  const first = `Findings: a heading the grammar refuses:\n${FINDING}\nREVIEW: DONE`;
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, first, withSession), undefined, {
    continueSession: s.fn,
  });
  const recs = records(r.repoRoot);
  const f = recs[0];
  assert(
    r.outcome?.kind === "error" &&
      (r.outcome.reason ?? "").includes(`checks=${REL}`) &&
      recs.length === 1 &&
      f?.check === CHECK &&
      f.verdict === "not-checked" &&
      f.checkText === REGRESSION_CHECK &&
      f.checkTextTruncated === false &&
      f.why === "review incomplete before checks ran" &&
      f.reviewReasked === true &&
      f.reask === false &&
      f.headRuns.length === 0,
    `(R1) a failed re-ask records the first reply's findings (${r.outcome?.reason}; ${JSON.stringify(f)})`,
  );
}

// (R2) the same arm over a path git tracks (a source file): no text is read from it.
{
  const s = seam({ ok: true, text: "Findings:\n- HIGH: x\nREVIEW: DONE", usage: USAGE, ms: 9 });
  const tracked = "FINDING: HIGH | a.ts | sh a.ts | a is a source";
  const r = await direct(
    reviewer({}, `Findings: a heading:\n${tracked}\nREVIEW: DONE`, withSession),
    undefined,
    { continueSession: s.fn },
  );
  const f = records(r.repoRoot)[0];
  assert(
    f?.check === "a.ts" && f.verdict === "not-checked" && f.checkText === null,
    `(R2) a tracked path's text is not recorded (${JSON.stringify(f)})`,
  );
}

// (N1) an unreadable reply whose check file the reviewer left unreadable (mode 000): the early read
// is best-effort, so the step still returns its incomplete reason instead of throwing.
{
  const s = seam({ ok: true, text: "Findings:\n- HIGH: x\nREVIEW: DONE", usage: USAGE, ms: 9 });
  const first = `Findings: a heading the grammar refuses:\n${FINDING}\nREVIEW: DONE`;
  const writes = reviewer({ [CHECK]: REGRESSION_CHECK }, first, withSession);
  const locked: ReviewDeps["dispatch"] = async (spec) => {
    const out = await writes(spec);
    chmodSync(path.join(spec.cwd as string, CHECK), 0o000);
    return out;
  };
  const r = await direct(locked, undefined, { continueSession: s.fn });
  const f = records(r.repoRoot)[0];
  assert(
    r.outcome?.kind === "error" &&
      /the re-ask did not help/.test(r.outcome.reason ?? "") &&
      f?.verdict === "not-checked" &&
      f.checkText === null,
    `(N1) an unreadable check file never turns the re-ask path into a throw (${r.outcome?.reason}; ${JSON.stringify(f)})`,
  );
}

// (V1) red on an assertion at the head, unreadable at the base: proven-base-unrunnable, not proven.
{
  const check =
    'if grep -q "a = 1" a.ts; then echo boom; exit 3; fi\necho "AssertionError: x"; exit 1\n';
  const r = await direct(
    reviewer(
      { "proof-checks/u.sh": check },
      "FINDING: HIGH | proof-checks/u.sh | sh proof-checks/u.sh | base unreadable\nREVIEW: DONE",
    ),
    undefined,
  );
  const u = byCheck(records(r.repoRoot), "proof-checks/u.sh");
  assert(
    u?.verdict === "proven-base-unrunnable" &&
      u.baseRun?.exit === 3 &&
      u.headRuns.length === 3 &&
      /HIGH unproven \(red at head;/.test(r.outcome?.reason ?? ""),
    `(V1) the base-unrunnable verdict matches the disclosure (${JSON.stringify(u)})`,
  );
}

// (F1) two findings on one guard check: each command is run, and each reading is its finding's.
{
  const g1 = "FINDING: LOW | proof-checks/g.sh | sh proof-checks/g.sh | a is 2";
  const g2 = "FINDING: LOW | proof-checks/g.sh | sh proof-checks/g.sh && true | a is still 2";
  const r = await direct(
    children(
      reviewer(
        { ...B, "proof-checks/g.sh": GUARD_CHECK },
        `${B_FINDING}\n${g1}\n${g2}\nREVIEW: DONE`,
      ),
      [
        (wt) => {
          put(wt, "feature.ts", ADD);
          return "fixed add";
        },
      ],
    ),
    undefined,
    deps,
    () => {},
    () => {},
    ON,
  );
  const recs = records(r.repoRoot);
  const first = recs.find((x) => x.claim === "a is 2");
  const second = recs.find((x) => x.claim === "a is still 2");
  assert(
    /accepted=1/.test(r.outcome?.reason ?? "") &&
      first?.fixRounds.map((x) => x.round).join(",") === "0,1" &&
      second?.command === "sh proof-checks/g.sh && true" &&
      second.fixRounds.map((x) => x.round).join(",") === "0,1",
    `(F1) fix rounds are kept per finding (${JSON.stringify(recs.map((x) => [x.claim, x.fixRounds.length]))})`,
  );
}

// (L1) the guard reading cannot lay the scratch tree: that round is recorded `lay-failed`.
{
  const r = await direct(
    children(
      reviewer(
        { ...B, "proof-checks/g.sh": GUARD_CHECK },
        `${B_FINDING}\nFINDING: LOW | proof-checks/g.sh | sh proof-checks/g.sh | a is 2\nREVIEW: DONE`,
      ),
      [],
    ),
    undefined,
    { ...deps, exec: refuseReset(2) },
    () => {},
    () => {},
    ON,
  );
  const g = byCheck(records(r.repoRoot), "proof-checks/g.sh");
  const round = g?.fixRounds[0];
  assert(
    /the guards could not be read: the scratch tree could not be put at/.test(
      r.outcome?.reason ?? "",
    ) &&
      g?.fixRounds.length === 1 &&
      round?.round === 0 &&
      round.state === "lay-failed" &&
      round.runs.length === 0,
    `(L1) a round that could not be laid is recorded (${r.outcome?.reason ?? r.threw?.message}; ${JSON.stringify(g?.fixRounds)})`,
  );
}

rmSync(tmp, { recursive: true, force: true });
cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-record-arms");
