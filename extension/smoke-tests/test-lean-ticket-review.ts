import { adversarialFindingRows } from "../src/adversarial-verdict.ts";
import { gatherCertificate } from "../src/lean-direct-certificate-read.ts";
import {
  TICKET_REVIEW_LEFT_MAX,
  TICKET_REVIEW_ROW_MAX,
  ticketReviewProblem,
} from "../src/lean-direct-fields.ts";
import { directReviewCause } from "../src/lean-direct-review-switch.ts";
import type { DirectVerify } from "../src/lean-direct-verify.ts";
import { WITHHELD } from "../src/lean-public-words.ts";
import {
  reviewDelivered,
  reviewDirect,
  ticketReviewDisclosure,
  ticketReviewForPublish,
} from "../src/lean-ticket-review.ts";
import type { TicketReviewRequest } from "../src/lean-ticket-review.ts";
import { adversarialFindings } from "../src/lean-ticket-reviewers.ts";
import type { BuildExec } from "../src/lean/build-types.ts";
import { reasonFor } from "../src/lean/engine-facts.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import type { ReviewDeps } from "../src/lean/review-args.ts";
import type { PiSpec } from "../src/lean/spec.ts";
import { buildOutcome, outcomeProblem } from "../src/lean/state-outcome.ts";
import type { Step } from "../src/lean/state.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);
const NEXT = "c".repeat(40);
const verify: DirectVerify = { verdict: "green", verifiedHead: HEAD, reason: "ok" };
const spec = { criteria: [] } as PiSpec;
const finding = "HIGH src/a.ts:1 broken behaviour";

function options(
  review: (request: TicketReviewRequest) => Promise<{
    complete: boolean;
    findings?: string[];
    why?: string;
  }>,
  fix: (prompt: string) => Promise<{ head: string; verify: DirectVerify }> = async () => ({
    head: NEXT,
    verify,
  }),
  room: () => number = () => 100_000,
) {
  return {
    issue: 7,
    base: BASE,
    head: HEAD,
    branch: "lean/issue-7",
    issueBody: "Implement the ticket",
    criteria: "- AC1 test",
    review,
    diff: async () => "diff --git a/src/a.ts b/src/a.ts",
    fix,
    room,
  };
}

// The adversarial report is split into findings, not one opaque blob.
{
  const rows = adversarialFindingRows(
    'CRITICAL ISSUES:\n1. First: broken - src/a.ts:2\n   Quote: "x"\n2. Second: broken - src/b.ts:3\n   Quote: "y"\nISSUES:\n1. Nonblocking\nVERDICT: CRITICAL_ISSUES_FOUND',
  );
  assert(
    rows.length === 2 && rows[0]?.includes("src/a.ts:2") && rows[1]?.includes("src/b.ts:3"),
    "(findings) adversarial critical rows stay separate",
  );
}

// The verdict word does not hide a critical row, and an empty list is no finding.
{
  const reply = (row: string): string => `CRITICAL ISSUES:\n1. ${row}\nVERDICT: ISSUES_FOUND`;
  assert(
    adversarialFindings(reply("Broken - src/a.ts:2"), false).length === 1,
    "(verdict) a critical row under ISSUES_FOUND counts",
  );
  assert(adversarialFindings(reply("None"), false).length === 0, "(verdict) None is no finding");
  assert(adversarialFindings(reply("None"), true).length === 1, "(verdict) a rejection stays one");
}

// Each disclosure row is judged separately before the PR body is assembled.
{
  const seen: string[] = [];
  const record = await ticketReviewForPublish(
    {
      rounds: 1,
      complete: true,
      left: ["private row", "public row"],
      why: "private why",
    },
    async (text) => {
      seen.push(text);
      return text.startsWith("private") ? undefined : { text, rewritten: false };
    },
  );
  assert(
    seen.join("|") === "private row|public row|private why" &&
      record.left[0] === WITHHELD &&
      record.left[1] === "public row" &&
      record.why === WITHHELD,
    "(publish disclosure) each row is checked once and only refused rows become WITHHELD",
  );
  const disclosed = ticketReviewDisclosure(record);
  assert(
    disclosed.includes("public row") && disclosed.includes(WITHHELD) && !disclosed.includes("private"),
    "(publish disclosure) passing rows remain and no refused row or rule is quoted",
  );
}

// A clean first round buys no fixer and records one complete round.
{
  let fixes = 0;
  const requests: TicketReviewRequest[] = [];
  const result = await reviewDelivered(
    options(
      async (request) => {
        requests.push(request);
        return { complete: true, findings: [] };
      },
      async () => {
        fixes++;
        return { head: NEXT, verify };
      },
    ),
  );
  assert(
    fixes === 0 &&
      requests.length === 1 &&
      result.record.rounds === 1 &&
      result.record.complete &&
      result.record.left.length === 0,
    "(clean) one clean round, no fix child",
  );
  assert(
    requests[0]?.context.includes("The change may add and edit tests") &&
      requests.every((r) => r.context.includes("The issue can be older than the base")) &&
      requests[0]?.context.includes("every requirement"),
    "(clean) the route and requirement instructions reach the reviewer",
  );
}

// A blocker buys one fixer, folds and re-gates, then reviews the new head over the whole change.
{
  const requests: TicketReviewRequest[] = [];
  let fixes = 0;
  let gates = 0;
  let folds = 0;
  const controller = new AbortController();
  const exec: BuildExec = async () => ({ stdout: "diff" });
  const result = await reviewDirect({
    issue: 7,
    base: BASE,
    head: HEAD,
    verify,
    branch: "lean/issue-7",
    spec,
    review: async (request) => {
      requests.push(request);
      return request.round === 1
        ? { complete: true, findings: [finding] }
        : { complete: true, findings: [] };
    },
    signal: controller.signal,
    room: () => 100_000,
    exec,
    wt: "/tmp/worktree",
    child: async () => {
      fixes++;
      return true;
    },
    foldAt: async () => {
      folds++;
      return { report: { files: ["src/a.ts"] } };
    },
    readHead: async () => NEXT,
    askGate: async () => {
      gates++;
      return { ...verify, verifiedHead: NEXT };
    },
  });
  assert(
    fixes === 1 && folds === 1 && gates === 1 && result.head === NEXT,
    "(fix) one fix, one fold and one new gate",
  );
  assert(
    requests.length === 2 &&
      requests[1]?.head === NEXT &&
      requests[1]?.context.includes(finding) &&
      requests[1]?.context.includes("correction included") &&
      requests.every((request) => request.signal === controller.signal),
    "(fix) round two sees the new head, findings and the run's kill signal",
  );
  assert(
    result.record.rounds === 2 && result.record.complete && result.record.left.length === 0,
    "(fix) the corrected round is complete",
  );
}

// Findings stay whole for the fixer and round two, but the record stays bounded.
{
  const longFinding = `HIGH src/a.ts:1 ${"x".repeat(1500)}`;
  const requests: TicketReviewRequest[] = [];
  let fixPrompt = "";
  const result = await reviewDelivered(
    options(
      async (request) => {
        requests.push(request);
        return { complete: true, findings: [longFinding] };
      },
      async (prompt) => {
        fixPrompt = prompt;
        return { head: NEXT, verify };
      },
    ),
  );
  assert(
    fixPrompt.includes(longFinding) && requests[1]?.context.includes(longFinding),
    "(bounds) the whole finding reaches the fix prompt and round two",
  );
  assert(
    result.record.left.length === 1 &&
      result.record.left[0]?.length === TICKET_REVIEW_ROW_MAX &&
      ticketReviewProblem(result.record) === undefined,
    "(bounds) only the persisted finding is clipped",
  );
}

// The record's limits count what the cut counts, and a secret is taken out before the cut.
{
  const token = `ghp_${"a1B2".repeat(9)}`;
  const emoji = `HIGH src/a.ts:1 ${"😀".repeat(200)}`;
  const cut = `${"x".repeat(TICKET_REVIEW_ROW_MAX - 12)} ${token}`;
  const result = await reviewDelivered(
    options(async () => ({ complete: true, findings: [emoji, cut], why: cut })),
  );
  assert(ticketReviewProblem(result.record) === undefined, "(units) 200 emoji still load");
  assert(
    result.record.left[0] === emoji && !JSON.stringify(result.record).includes("ghp_"),
    "(secret) no part of a token cut at the limit stays in the record",
  );
}

// A diff nobody could read buys no fixer.
{
  let fixes = 0;
  const o = options(
    async () => ({ complete: true, findings: [finding] }),
    async () => {
      fixes++;
      return { head: NEXT, verify };
    },
  );
  const result = await reviewDelivered({ ...o, diff: () => Promise.reject(new Error("no diff")) });
  assert(
    fixes === 0 && result.record.left[0] === finding && result.record.why?.includes("no diff"),
    "(diff) an unreadable diff keeps the finding and says why",
  );
}

// Both consumers get every finding; the capped record names how many it does not list.
{
  const many = Array.from({ length: 25 }, (_, i) => `finding-${String(i)}`);
  const requests: TicketReviewRequest[] = [];
  let fixPrompt = "";
  const result = await reviewDelivered(
    options(
      async (request) => {
        requests.push(request);
        return { complete: true, findings: many };
      },
      async (prompt) => {
        fixPrompt = prompt;
        return { head: NEXT, verify };
      },
    ),
  );
  assert(
    !fixPrompt.includes("not listed") &&
      many.every((f) => fixPrompt.includes(f) && requests[1]?.context.includes(f) === true),
    "(overflow) the fixer and round two get every finding",
  );
  assert(
    result.record.left.length === TICKET_REVIEW_LEFT_MAX &&
      result.record.left.at(-1)?.includes("6 findings not listed") &&
      ticketReviewProblem(result.record) === undefined,
    "(overflow) the record keeps 20 entries and names the six omissions",
  );
}

// An open finding survives round two; there is no second fixer.
{
  let fixes = 0;
  const result = await reviewDelivered(
    options(
      async (request) => ({
        complete: true,
        findings: request.round === 1 ? [finding] : ["CRITICAL src/b.ts:2 still open"],
      }),
      async () => {
        fixes++;
        return { head: NEXT, verify };
      },
    ),
  );
  assert(
    fixes === 1 &&
      result.record.rounds === 2 &&
      result.record.left.includes("CRITICAL src/b.ts:2 still open"),
    "(open) the last findings remain and no second fix is bought",
  );
  assert(
    ticketReviewDisclosure(result.record).includes("still open"),
    "(open) the hand-back disclosure names the finding",
  );
}

// A fix with no commit leaves the first findings in place.
{
  const result = await reviewDelivered(
    options(
      async () => ({ complete: true, findings: [finding] }),
      async () => ({ head: HEAD, verify }),
    ),
  );
  assert(
    result.record.rounds === 1 &&
      result.record.left.includes(finding) &&
      result.record.why?.includes("no new commit"),
    "(no commit) the original findings stay",
  );
}

// No deadline room and an unreadable reviewer both withhold without inventing a fix.
{
  let fixes = 0;
  const noRoom = await reviewDelivered(
    options(
      async () => ({ complete: true, findings: [finding] }),
      async () => {
        fixes++;
        return { head: NEXT, verify };
      },
      () => 0,
    ),
  );
  assert(
    fixes === 0 && noRoom.record.why?.includes("no time left"),
    "(deadline) the first review still runs but no fix is bought",
  );
  const unreadable = await reviewDelivered(
    options(async () => ({ complete: false, why: "no readable verdict" })),
  );
  assert(
    !unreadable.record.complete && unreadable.record.why?.includes("no readable verdict"),
    "(incomplete) an unreadable reviewer is not a pass",
  );
  const unreadableSecond = await reviewDelivered(
    options(async (request) =>
      request.round === 1
        ? { complete: true, findings: [finding] }
        : { complete: false, why: "no readable verdict on the second attempt" },
    ),
  );
  assert(
    !unreadableSecond.record.complete && unreadableSecond.record.left.includes(finding),
    "(incomplete) an unreadable second round retains the first findings",
  );
}

// The record is rebuilt on load and malformed records are refused/dropped.
{
  const record = { rounds: 2 as const, complete: false, left: [finding], why: "still open" };
  const raw = { kind: "delivered", directHead: HEAD, ticketReview: record };
  const loaded = buildOutcome(JSON.parse(JSON.stringify(raw)), "direct");
  assert(
    outcomeProblem(raw, "direct") === undefined &&
      JSON.stringify(loaded.ticketReview) === JSON.stringify(record),
    "(record) a valid record survives save and load",
  );
  assert(
    outcomeProblem({ ...raw, ticketReview: { rounds: 3 } }, "direct") !== undefined &&
      buildOutcome({ ...raw, ticketReview: { rounds: 3 } }, "direct").ticketReview === undefined,
    "(record) a malformed record is refused and dropped",
  );
}

function certificateCtx(
  ticketReview?: { rounds: 1 | 2; complete: boolean; left: string[]; why?: string },
  adopted = false,
): HandlerCtx {
  const direct = adopted
    ? {
        key: "1:ready:1",
        state: "ready",
        startedAt: 0,
        outcome: { kind: "adopted", adoptedHead: HEAD },
      }
    : {
        key: "1:direct:1",
        state: "direct",
        startedAt: 0,
        outcome: {
          kind: "delivered",
          directHead: HEAD,
          directVerify: { verdict: "green", verifiedHead: HEAD, reason: "ok" },
          ...(ticketReview === undefined ? {} : { ticketReview }),
        },
      };
  return {
    repoRoot: "/repo",
    issue: 7,
    run: { branch: "lean/issue-7", baseSha: BASE, counters: { buildAttempts: 1 } },
    steps: [direct],
    stepKey: direct.key,
    now: () => 0,
  } as HandlerCtx;
}

const certificateDeps = {
  exec: async (_cmd: string, opts?: { argv?: string[] }) => ({
    stdout: opts?.argv?.includes("rev-parse") ? HEAD : "",
  }),
} as ReviewDeps;

// Certificate facts consume the record, including the production missing-record arm.
{
  // What the ticket review left is listed in the PR and raises no cause: the same head, with and without it.
  const open = await gatherCertificate(
    certificateCtx({ rounds: 2, complete: true, left: [finding] }),
    certificateDeps,
    { head: HEAD, complete: true },
  );
  const clean = await gatherCertificate(
    certificateCtx({ rounds: 2, complete: true, left: [] }),
    certificateDeps,
    { head: HEAD, complete: true },
  );
  assert(
    JSON.stringify(open.causes) === JSON.stringify(clean.causes),
    `(certificate) ticket leftovers raise no cause (${open.causes.join()} vs ${clean.causes.join()})`,
  );
  const incomplete = await gatherCertificate(
    certificateCtx({ rounds: 1, complete: false, left: [] }),
    certificateDeps,
    { head: HEAD, complete: true },
  );
  assert(
    JSON.stringify(incomplete.causes) === JSON.stringify(clean.causes),
    "(certificate) an unfinished ticket review raises no cause",
  );
  const missing = await gatherCertificate(certificateCtx(), certificateDeps, {
    head: HEAD,
    complete: true,
  });
  assert(
    missing.causes.includes("review-incomplete"),
    "(certificate) a delivered production run without a record withholds",
  );
  const adopted = await gatherCertificate(certificateCtx(undefined, true), certificateDeps, {
    head: HEAD,
    complete: true,
  });
  assert(
    !adopted.causes.includes("review-incomplete"),
    "(certificate) an adopted run keeps its old rule",
  );
}

// The hand-back reads the structured record, not model prose.
await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" }, async () => {
  const steps = [
    certificateCtx({ rounds: 2, complete: true, left: [finding] }).steps[0],
    {
      key: "1:review:1",
      state: "review",
      startedAt: 0,
      outcome: { kind: "done", directCertificate: { causes: ["finding-remaining"] } },
    },
  ] as Step[];
  const cause = directReviewCause(steps);
  assert(
    cause?.includes("finding-remaining") && cause.includes(`ticket review left: `),
    "(hand-back) a withheld head names its cause and the ticket review's leftovers",
  );
  const reason = reasonFor(
    "handed-back",
    { kind: "done", reason: "handback comment posted" },
    steps,
  );
  assert(reason.includes(finding), "(hand-back) the result reason names the ticket leftover");
});

if (failures() > 0) process.exit(1);
console.log("✓ test-lean-ticket-review");
