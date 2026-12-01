/**
 * smoke-tests/test-lean-direct-proof-review-reask — #2757: an unreadable proof-review reply is asked
 * ONCE more, on the reviewer's own session, for the finding lines and the done line alone.
 *
 *  - a reply whose findings sit under a heading the strict grammar refuses ends with the findings
 *    read from the re-ask, `reask=true` on the reason, the re-ask billed as its own proof-reviewer
 *    row, and the re-ask asked in the scratch tree with the reviewer's checks still in it;
 *  - an unreadable re-ask, a failed re-ask and a missing session stay `review incomplete`, naming
 *    both reasons;
 *  - a readable first reply never re-asks.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import type { DeveloperContinuationFn } from "../src/developer-session-continuation.ts";
import {
  type ProofRow,
  REGRESSION_CHECK,
  direct,
  invariants as holds,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const invariants = (tag: string, r: ProofRow) => holds(assert, tag, r);

const CHECK = "proof-checks/add.sh";
const FINDING = `FINDING: HIGH | ${CHECK} | sh ${CHECK} | a is no longer 1`;
/** The c55 conan reply's shape: a heading the parser reads as a malformed finding line. */
const HEADED = `I wrote one check.\n\nFindings (all red at base too - gaps in the fix, not proven regressions; base has no validation at all):\n${FINDING}\nREVIEW: DONE`;
const SESSION = "/sessions/proof-reviewer.jsonl";
const USAGE = {
  input: 11,
  output: 7,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0.01,
  turns: 1,
};

type Ask = Parameters<DeveloperContinuationFn>[0] & { checkPresent: boolean };

/** A re-ask seam that records what it was handed and answers `answer`. */
function seam(answer: Awaited<ReturnType<DeveloperContinuationFn>>) {
  const asks: Ask[] = [];
  const fn: DeveloperContinuationFn = async (args) => {
    asks.push({ ...args, checkPresent: existsSync(path.join(args.cwd, CHECK)) });
    return answer;
  };
  return { asks, fn };
}

const withSession = { transcriptPath: SESSION };

// (R1) a headed reply + a readable re-ask → done, findings read via the re-ask.
{
  const s = seam({ ok: true, text: `${FINDING}\nREVIEW: DONE`, usage: USAGE, ms: 9 });
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, HEADED, withSession), undefined, {
    continueSession: s.fn,
  });
  invariants("R1 re-asked", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "done",
    `(R1) the re-asked review is done (${r.outcome?.kind}: ${reason} ${r.threw?.message ?? ""})`,
  );
  assert(
    /findings=1 proven=1 provenRegression=1/.test(reason) && /reask=true/.test(reason),
    `(R1) the findings came from the re-ask and the reason says so (${reason})`,
  );
  assert(s.asks.length === 1, `(R1) exactly one re-ask (got ${s.asks.length})`);
  const ask = s.asks[0];
  assert(
    ask !== undefined &&
      ask.transcriptPath === SESSION &&
      ask.role === "developer" &&
      /\.worktrees\/lean-7-proof-/.test(ask.cwd) &&
      ask.prompt.includes("REVIEW: DONE") &&
      ask.prompt.includes("FINDING:") &&
      ask.boundMs > 0 &&
      Number.isFinite(ask.boundMs),
    "(R1) the re-ask resumes the reviewer's own session in the scratch tree, bounded",
  );
  assert(ask?.checkPresent === true, "(R1) the scratch tree still holds the reviewer's check");
  const rows = r.outcome?.dispatches ?? [];
  assert(
    rows.length === 2 &&
      rows.every((d) => d.role === "proof-reviewer") &&
      rows[1]?.usage.input === 11 &&
      rows[1]?.usage.output === 7,
    `(R1) the re-ask is billed as its own proof-reviewer row (${JSON.stringify(rows)})`,
  );
}

// (R2) the re-ask is unreadable too → incomplete, naming both reasons, both billed.
{
  const s = seam({
    ok: true,
    text: "Findings:\n- HIGH: a is 2\nREVIEW: DONE",
    usage: USAGE,
    ms: 9,
  });
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, HEADED, withSession), undefined, {
    continueSession: s.fn,
  });
  invariants("R2 unreadable re-ask", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "error" &&
      /review incomplete: the reviewer's reply was unreadable: an unreadable finding line: Findings \(all red/.test(
        reason,
      ) &&
      /re-ask/.test(reason) &&
      /an unreadable finding line: Findings:/.test(reason) &&
      !/reask=true/.test(reason),
    `(R2) an unreadable re-ask stays incomplete, naming both reasons (${reason})`,
  );
  assert(s.asks.length === 1, "(R2) one try only");
  assert((r.outcome?.dispatches ?? []).length === 2, "(R2) the re-ask that ran is billed");
}

// (R3) the re-ask child fails → incomplete, naming both reasons.
{
  const s = seam({ ok: false, reason: "spawn-failed" });
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, HEADED, withSession), undefined, {
    continueSession: s.fn,
  });
  invariants("R3 failed re-ask", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "error" &&
      /the reviewer's reply was unreadable/.test(reason) &&
      /re-ask.*spawn-failed/.test(reason),
    `(R3) a failed re-ask stays incomplete, naming both reasons (${reason})`,
  );
}

// (R4) no session to resume → incomplete, naming both reasons; nothing is asked.
{
  const s = seam({ ok: true, text: `${FINDING}\nREVIEW: DONE` });
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, HEADED), undefined, {
    continueSession: s.fn,
  });
  invariants("R4 no session", r);
  const reason = r.outcome?.reason ?? "";
  assert(
    r.outcome?.kind === "error" &&
      /the reviewer's reply was unreadable/.test(reason) &&
      /re-ask.*session/.test(reason),
    `(R4) a missing session stays incomplete, naming both reasons (${reason})`,
  );
  assert(s.asks.length === 0, "(R4) nothing is asked without a session");
}

// (R5) a readable first reply never re-asks.
{
  const s = seam({ ok: true, text: "REVIEW: DONE" });
  const r = await direct(
    reviewer({ [CHECK]: REGRESSION_CHECK }, `${FINDING}\nREVIEW: DONE`, withSession),
    undefined,
    { continueSession: s.fn },
  );
  invariants("R5 readable", r);
  assert(
    r.outcome?.kind === "done" && !/reask=true/.test(r.outcome?.reason ?? ""),
    `(R5) a readable reply is done without a re-ask (${r.outcome?.reason})`,
  );
  assert(s.asks.length === 0, "(R5) no re-ask on a readable reply");
  assert((r.outcome?.dispatches ?? []).length === 1, "(R5) one cost row");
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-reask");
