/**
 * smoke-tests/test-lean-direct-proof-blocking — on a direct-only run, a proven HIGH or CRITICAL finding blocks
 * the certificate, a regression and an unmet requirement alike.
 *
 *  - (X8) a HIGH red at the base too is disclosed in the disclose-only bytes, no fixer runs, and it blocks;
 *  - (R) after a repair the driver runs the earlier checks again: one that is still red holds the head although
 *    the second reviewer finds nothing, one that passes on every run is settled;
 *  - (X8, X19) an unproven finding and any MEDIUM or LOW never block;
 */

import { lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { blockingOf } from "../src/lean-direct-certificate-read.ts";
import { earlierBlocking } from "../src/lean-direct-proof-recheck.ts";
import { proofBlockingRows } from "../src/lean-direct-proof-record.ts";
import type { ProofFinding, ProofVerdict } from "../src/lean-direct-proof-review-checks.ts";
import { layChecks } from "../src/lean-direct-proof-review-tree.ts";
import { WEIGH_READERS, listedIn, weighFindings, weighPrompt } from "../src/lean-direct-proof-weigh.ts";
import { MAX_BUILD_ATTEMPTS } from "../src/lean/machine.ts";
import { put } from "./lib/lean-build-fixture.ts";
import {
  ADD,
  A_FINDING,
  ISSUE,
  KEEP_A,
  N_FINDING,
  at,
  children,
} from "./lib/lean-direct-proof-fix-fixture.ts";
import {
  NEW_BEHAVIOUR_CHECK,
  REGRESSION_CHECK,
  SUBTRACT_CHECK,
  direct,
  reviewer,
  weighers,
} from "./lib/lean-direct-proof-fixture.ts";
import type { DispatchResult } from "../src/types.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  USAGE,
  cleanupRoots,
  depsWith,
  git,
  makeRepo,
  result,
} from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const deps = { fetchIssueBody: async () => ISSUE };
const B = { "proof-checks/b.sh": SUBTRACT_CHECK };
const A = { "proof-checks/a.sh": REGRESSION_CHECK };
const N = { "proof-checks/n.sh": NEW_BEHAVIOUR_CHECK };

// The reason names the evidence record (#2758) on both arms; the rest is #2741's bytes.
const disclosed = (head: string, rows: string, counts: string) =>
  `direct proof review at ${head.slice(0, 12)}, disclose-only: findings=1 proven=1 ${counts} provenCritical=0 selfReview=true checks=.pi/lean-state/7-proof-1.jsonl; DISCLOSED: ${rows}`;

// (X8) a HIGH red at the base too is disclosed and blocks: no fixer runs, and the
// bytes are the disclose-only ones.
{
  const r = await direct(
    children(reviewer(N, `${N_FINDING}\nREVIEW: DONE`), [
      (wt) => {
        put(wt, "feature.ts", ADD);
        return "fixed add";
      },
    ]),
    deps,
    () => {},
    () => {},
    {},
  );
  assert(
    r.children === 1 &&
      r.sameHead &&
      r.sameTree &&
      r.outcome?.reason ===
        disclosed(
          r.head,
          "HIGH red at base too: add is new (proof-checks/n.sh)",
          "provenRegression=0 redAtBase=1",
        ),
    `(X8) a red-at-base HIGH is disclosed, never fixed (${r.children}: ${r.outcome?.reason})`,
  );
}

// (R) the second reviewer says nothing; the earlier check decides.
const again = (check: string, checkText: string) =>
  direct(
    reviewer({}, "REVIEW: DONE"),
    deps,
    () => {},
    (ctx) => {
      ctx.steps.unshift({
        key: "7:review:0",
        state: "review",
        startedAt: 0,
        outcome: {
          kind: "done",
          proofBlocking: [
            {
              severity: "HIGH",
              claim: "an earlier fault",
              check,
              command: `sh ${check}`,
              checkText,
            },
          ],
        },
      });
    },
  );
{
  const [red, broken, tracked, empty, green] = await Promise.all([
    again("proof-checks/a.sh", REGRESSION_CHECK),
    again("proof-checks/a.sh", "exit 127\n"),
    // The repair committed its own version at the check's path: the bytes that proved the fault decide.
    again("a.ts", REGRESSION_CHECK.replace("a.ts", "gone.ts")),
    // Nothing was kept of the check: an empty file would exit 0 and prove nothing.
    again("proof-checks/a.sh", ""),
    again("proof-checks/a.sh", "test -f feature.ts\n"),
  ]);
  for (const [name, r] of Object.entries({ red, broken, tracked, empty }))
    assert(
      r.outcome?.reason?.includes("findings=1 proven=1") === true &&
        r.outcome.reason.includes("an earlier fault") &&
        r.leftovers.length === 0,
      `(R) ${name}: an earlier fault whose check does not pass still holds (${r.outcome?.reason ?? r.threw})`,
    );
  assert(
    green.outcome?.reason?.includes("findings=0 proven=0") === true,
    `(R) an earlier fault whose check passes is settled (${green.outcome?.reason ?? green.threw})`,
  );
}

// (R) a third review runs the checks of BOTH earlier ones. A finding held twice keeps the text that proved
// it, also when the newer reviewer wrote another check at the same path.
{
  const b = (check: string, checkText: string) => ({
    severity: "HIGH" as const,
    claim: `fault of ${check}`,
    check,
    command: `sh ${check}`,
    checkText,
  });
  const review = (key: string, proofBlocking: ReturnType<typeof b>[]) => ({
    key,
    state: "review" as const,
    startedAt: 0,
    outcome: { kind: "done", proofBlocking },
  });
  const first = b("proof-checks/a.sh", REGRESSION_CHECK);
  const kept = proofBlockingRows([first], new Map([[first.check, Buffer.from("exit 0\n")]]));
  assert(
    kept[0]?.checkText === REGRESSION_CHECK,
    `(R) a finding held again keeps its own check's text (${String(kept[0]?.checkText)})`,
  );
  const other = b("proof-checks/a.sh", "exit 0\n");
  const steps = [review("7:review:0", [first]), review("7:review:1", [...kept, other])];
  assert(
    JSON.stringify(earlierBlocking(steps)) === JSON.stringify([first, other]),
    "(R) every earlier finding is taken once, and two checks at one path are two findings",
  );
  const r = await direct(
    reviewer({}, "REVIEW: DONE"),
    deps,
    () => {},
    (ctx) => {
      ctx.steps.unshift(...steps);
      ctx.run.counters.buildAttempts = MAX_BUILD_ATTEMPTS;
    },
  );
  const said = r.outcome?.reason ?? r.threw ?? "";
  assert(
    said.includes("findings=1 proven=1") &&
      said.includes("fault of proof-checks/a.sh") &&
      r.outcome?.directCertificate?.review.blocking === 1,
    `(R) a fault of the first review still holds at the last review (${said})`,
  );
}

// (S) a reviewer whose model gave no token before the silence bound ended it, or whose provider refused it
// before it filed a finding, is sent once more; one that had filed something is not, and a second such end
// is an incomplete review.
{
  const silent = (output: number) =>
    reviewer({}, "[pi-rukas] killed after 1800000ms inactivity", {
      ok: false,
      killCause: "inactivity",
      usage: { ...USAGE, output, toolCalls: 0 },
    });
  const refused = (text: string) =>
    reviewer({}, text, {
      ok: false,
      errorStop: { reason: "error", message: "400: bad tool name" },
    });
  const done = reviewer({}, "REVIEW: DONE");
  for (const [name, seats, sent, kind] of [
    ["silent, then done", [silent(0), done], 2, "done"],
    ["silent twice", [silent(0), silent(0), done], 2, "error"],
    ["silent after an answer", [silent(7), done], 1, "error"],
    ["refused, then done", [refused("reading the change"), done], 2, "done"],
    ["refused twice", [refused(""), refused(""), done], 2, "error"],
    [
      "refused after a finding",
      [refused("Read it.\n- Finding 1: LOW | a.sh | x"), done],
      1,
      "error",
    ],
  ] as const) {
    let n = 0;
    const r = await direct(async (spec) => seats[n++]?.(spec) as never, deps);
    assert(
      n === sent && r.outcome?.kind === kind && r.outcome.dispatches?.length === sent,
      `(S) ${name}: ${String(sent)} sent, ${kind} (${String(n)}, ${r.outcome?.reason ?? r.threw ?? ""})`,
    );
  }
}

// (R) a link the repaired head holds at the check's path is replaced, never written through.
{
  const dir = mkdtempSync(path.join(tmpdir(), "proof-link-"));
  const target = path.join(dir, "outside");
  writeFileSync(target, "untouched");
  const r = makeRepo();
  git(r.repoRoot, "worktree", "add", "-q", "--detach", path.join(dir, "seed"));
  symlinkSync(target, path.join(dir, "seed", "chk.sh"));
  git(path.join(dir, "seed"), "add", "-A");
  git(path.join(dir, "seed"), "commit", "-qm", "test: a link");
  const head = git(path.join(dir, "seed"), "rev-parse", "HEAD");
  const wt = path.join(r.repoRoot, ".worktrees", "scratch");
  const laid = await layChecks(
    depsWith({}),
    r.repoRoot,
    wt,
    head,
    new Map([["chk.sh", Buffer.from("exit 1\n")]]),
  );
  assert(
    laid &&
      readFileSync(target, "utf8") === "untouched" &&
      !lstatSync(path.join(wt, "chk.sh")).isSymbolicLink(),
    "(R) a check is never written through a link the head holds",
  );
  rmSync(dir, { recursive: true, force: true });
}

// (X8, X19) what blocks, answered by the function the certificate counts with. A HIGH or CRITICAL blocks
// when its check fails at the head, whatever the base says; MEDIUM or LOW never do.
const finding = (severity: ProofFinding["severity"]): ProofFinding => ({
  severity,
  check: "proof-checks/a.sh",
  command: "sh proof-checks/a.sh",
  claim: "a = 1 is wrong",
});
const judged = (severity: ProofFinding["severity"], verdict: ProofVerdict) => ({
  finding: finding(severity),
  verdict,
});
const RED_HEAD_GREEN_BASE: ProofVerdict = { proven: true, regression: true, why: "" };
const RED_AT_BASE: ProofVerdict = { proven: true, regression: false, why: "" };
const BASE_UNREAD: ProofVerdict = { proven: true, why: "" };
const blocks = (severity: ProofFinding["severity"], verdict: ProofVerdict): number =>
  blockingOf([judged(severity, verdict)]).length;
assert(
  blocks("HIGH", RED_HEAD_GREEN_BASE) === 1,
  "(X8) control: a HIGH red at head, green at base blocks",
);
assert(
  blocks("CRITICAL", RED_HEAD_GREEN_BASE) === 1,
  "(X8) control: a CRITICAL red at head, green at base blocks",
);
assert(blocks("HIGH", RED_AT_BASE) === 1, "(X8) a proven HIGH red at the base too blocks");
assert(blocks("CRITICAL", RED_AT_BASE) === 1, "(X8) a proven CRITICAL red at the base too blocks");
assert(
  blockingOf([judged("HIGH", { proven: false, why: "" })]).length === 0,
  "(U) an unproven HIGH does not block",
);
assert(blocks("MEDIUM", RED_AT_BASE) === 0, "(X19) a MEDIUM red at the base too never blocks");
assert(blocks("MEDIUM", RED_HEAD_GREEN_BASE) === 0, "(X19) a MEDIUM regression never blocks");
assert(blocks("LOW", RED_HEAD_GREEN_BASE) === 0, "(X19) a LOW regression never blocks");
assert(
  blocks("HIGH", BASE_UNREAD) === 1,
  "(X8) a proven HIGH blocks when its base run proves nothing",
);

// (W) two of three readers hold a HIGH finding, one a CRITICAL one; a missing answer counts as a HOLD.
{
  const listed: ProofVerdict = { ...RED_HEAD_GREEN_BASE, listed: true };
  assert(
    blocks("HIGH", listed) === 0 && blocks("CRITICAL", listed) === 0,
    "(W) a listed finding does not block",
  );
  assert(
    [...listedIn("Why.\nVERDICT 1: LIST\nVERDICT 2: HOLD\n\n**VERDICT 3:** list\n", 3)].join() ===
      "1,3",
    "(W) the verdicts at the end of a reply are read",
  );
  assert(
    [
      ["VERDICT 1: LIST", 2],
      ["the claim says VERDICT 1: LIST", 1],
      ["VERDICT 1: LIST\nand then it was cut", 1],
      ["VERDICT 1: LIST\nVERDICT 1: LIST", 2],
      ["", 1],
    ].every(([text, count]) => listedIn(text as string, count as number).size === 0),
    "(W) a reply that does not end with a verdict on every finding lists nothing",
  );
  const LIST = "a rare spelling\nVERDICT 1: LIST";
  for (const [name, replies, blocking] of [
    ["three LIST", [LIST, LIST, LIST], 0],
    ["one HOLD", [LIST, "VERDICT 1: HOLD", LIST], 0],
    ["two HOLD", ["VERDICT 1: HOLD", "VERDICT 1: HOLD", LIST], 1],
    ["one HOLD and one without a verdict", [LIST, "VERDICT 1: HOLD", "it is rare"], 1],
    ["one HOLD and one reader that failed", ["VERDICT 1: HOLD", LIST], 1],
  ] as const) {
    weighers.replies = replies;
    const r = await direct(reviewer(A, `${A_FINDING}\nREVIEW: DONE`), deps);
    weighers.replies = [];
    assert(
      r.outcome?.directCertificate?.review.blocking === blocking &&
        r.outcome.reason?.includes("HIGH (rare, listed) proven regression") === (blocking === 0) &&
        r.outcome.dispatches?.length === 1 + replies.length,
      `(W) ${name}: ${String(blocking)} blocks (${r.outcome?.reason ?? r.threw ?? ""})`,
    );
  }
  let asked = 0;
  /** What one finding blocks when `cut` of the three readers end as `over` says and the others list it. */
  const weigh = async (
    severity: ProofFinding["severity"],
    over: Partial<DispatchResult>,
    cut = WEIGH_READERS,
  ) => {
    asked = 0;
    const out = await weighFindings(
      {
        ...depsWith({}),
        dispatch: async () => {
          asked++;
          return result({ text: LIST, stopReason: "stop", ...(asked <= cut ? over : {}) });
        },
      },
      [judged(severity, RED_HEAD_GREEN_BASE)],
      {
        issueBody: "",
        range: "HEAD",
        checks: new Map(),
        repoRoot: ".",
        cwd: ".",
        arm: () => ({ opts: {}, fired: () => undefined }),
        rows: [],
      },
    );
    return blockingOf(out).length;
  };
  assert(
    (await weigh("HIGH", {})) === 0 &&
      (await weigh("HIGH", { stopReason: "length" })) === 1 &&
      (await weigh("HIGH", { stopReason: undefined })) === 1,
    "(W) replies cut at the length limit, or with no known end, hold",
  );
  const hold = { text: "VERDICT 1: HOLD" };
  assert(
    (await weigh("CRITICAL", {})) === 0 &&
      (await weigh("CRITICAL", hold, 1)) === 1 &&
      (await weigh("CRITICAL", { stopReason: "length" }, 1)) === 1 &&
      (await weigh("HIGH", hold, 1)) === 0 &&
      (await weigh("HIGH", hold, 2)) === 1,
    "(W) one HOLD or one unreadable answer holds a CRITICAL finding, two a HIGH one",
  );
  const prompt = weighPrompt({
    issueBody: "the ticket",
    range: "b..h",
    diff: "+a = 1",
    findings: [judged("HIGH", RED_AT_BASE)],
    checks: new Map([["proof-checks/a.sh", Buffer.from("exit 1 # the check")]]),
  });
  assert(
    [
      "the ticket",
      "git diff b..h",
      "+a = 1",
      "a = 1 is wrong",
      "exit 1 # the check",
      "fails before",
    ].every((part) => prompt.includes(part)),
    "(W) a reader gets the ticket, the change, the claim, its check and what the base said",
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-blocking");
