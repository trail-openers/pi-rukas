import { gatherCertificate } from "../src/lean-direct-certificate-read.ts";
/**
 * smoke-tests/test-lean-direct-certificate-run — the shadow certificate on a real review step (#2676).
 *
 * A real repo and a real proof review, only the children stubbed:
 *  - (R) what the step met is what the record says: a clean head is certified; findings left, unfixed,
 *    disputed, unproven and refused are counted; a head a fix round moved carries the gate read at the
 *    new head and differing shas; an incomplete review, a moved ref and the switched-off route each say so;
 *  - (M) a moved head with no reading of its own has no gate, whatever the direct record says;
 *  - (T) each gate file in the range withholds, and an unreadable range withholds;
 *  - (N) a review that throws, and an ordinary run, carry no certificate;
 *  - (I) the invariant: the whole run, with the certificate and with the step as it was before it, ends in
 *    the same state for the same reason, with the same steps, children, handback and git calls but for the
 *    two local reads, on a clean head, a disclosed one, a fixed one and an incomplete one.
 */
import { certify } from "../src/lean-direct-certificate.ts";
import type { DirectCertificate } from "../src/lean-direct-certificate.ts";
import { directProofReview } from "../src/lean-direct-proof-review.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { runLean } from "../src/lean/engine.ts";
import { handbackOutcome } from "../src/lean/handback.ts";
import { reviewOutcome } from "../src/lean/review.ts";
import { type Criterion, renderPiSpec } from "../src/lean/spec.ts";
import { put } from "./lib/lean-build-fixture.ts";
import {
  ADD,
  A_FINDING,
  B_FINDING,
  GUARD_CHECK,
  G_FINDING,
  ON,
  children,
} from "./lib/lean-direct-proof-fix-fixture.ts";
import {
  REGRESSION_CHECK,
  SUBTRACT_CHECK,
  direct,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { BRANCH, cleanupRoots, ctxFor, depsWith, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
type Ctx = Parameters<NonNullable<Parameters<typeof direct>[4]>>[0];
type Step = NonNullable<Parameters<typeof direct>[6]>;
type Over = NonNullable<Parameters<typeof direct>[2]>;
type Fixer = (wt: string) => string;

const DONE = "REVIEW: DONE";
const A = { "proof-checks/a.sh": REGRESSION_CHECK };
const B = { "proof-checks/b.sh": SUBTRACT_CHECK };
const G = { "proof-checks/g.sh": GUARD_CHECK };
const issue = (criteria: Criterion[]): string =>
  `Make add() add its two numbers.\n\nThe value of a must stay 1 for every caller.\n\n${renderPiSpec({ problem: "add() adds", criteria, size: "S" })}\n`;
const TEST_ONLY = issue([{ id: "AC1", text: "adds", verify: "test" }]);
const fixAdd: Fixer = (wt) => {
  put(wt, "feature.ts", ADD);
  return "fixed";
};

/** The direct step's record as the gate would have written it for the head `direct()` delivered. */
const gated =
  (over: object = {}) =>
  (ctx: Ctx): void => {
    const oc = ctx.steps.find((s) => s.state === "direct")?.outcome;
    if (oc?.directHead === undefined) throw new Error("no direct head");
    oc.directVerify = {
      verdict: "green",
      verifiedHead: oc.directHead,
      reason: "green",
      roster: { total: 3, failed: 0, baseVersionRed: 0, editedFiles: [] },
      ...over,
    };
  };

interface Case {
  checks?: Record<string, string>;
  findings?: string;
  fixers?: Fixer[];
  witnesses?: Fixer[];
  over?: Over;
  onCtx?: (ctx: Ctx) => void;
  body?: string;
  env?: string;
  fix?: boolean;
  reply?: object;
  step?: Step;
}
const run = (c: Case = {}) =>
  direct(
    children(
      reviewer(c.checks ?? {}, [c.findings, DONE].filter(Boolean).join("\n"), c.reply),
      c.fixers ?? [],
      [],
      c.witnesses,
    ),
    c.env,
    {
      fetchIssueBody: async () => c.body ?? TEST_ONLY,
      loadConfig: async () => ({ ...defaultConfig(), autoMerge: true }),
      ...c.over,
    },
    () => {},
    c.onCtx ?? gated(),
    c.fix === false ? { PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0" } : ON,
    c.step,
  );
const certOf = (r: Awaited<ReturnType<typeof run>>): DirectCertificate | undefined =>
  r.outcome?.directCertificate;
/** One row: the causes, and whatever else the case pins. */
async function row(
  tag: string,
  c: Case,
  causes: string,
  also: (d: DirectCertificate, r: Awaited<ReturnType<typeof run>>) => boolean = () => true,
) {
  const r = await run(c);
  const d = certOf(r);
  assert(
    d !== undefined && d.causes.join() === causes && also(d, r),
    `(${tag}) causes ${causes || "none"} (${JSON.stringify(d) ?? "no certificate"}; ${r.outcome?.reason ?? r.threw?.message})`,
  );
}

await row("R1 clean", {}, "", (d, r) => {
  const { pr, ...six } = d.shas;
  return (
    d.certified.unprovenWithholds &&
    d.head === r.head &&
    pr === null &&
    Object.values(six).every((s) => s === r.head) &&
    d.review.witnesses === null &&
    d.criteria?.test === 1
  );
});
await row(
  "R2 fix loop off",
  { checks: A, findings: A_FINDING, fix: false },
  "finding-remaining",
  (d) => d.review.blocking === 1,
);
await row(
  "R3 unproven HIGH alone",
  { checks: G, findings: G_FINDING.replace("LOW", "HIGH") },
  "unproven-high-critical",
  (d) => d.withheldOnlyByUnproven && d.certified.unprovenDisclosed && d.review.unproven === 1,
);
await row("R3 unproven LOW", { checks: G, findings: G_FINDING }, "");
await row(
  "R4 a refused check",
  { findings: "FINDING: LOW | a.ts | sh a.ts | tracked" },
  "",
  (d) => d.review.refused === 1 && d.review.unproven === 0,
);
await row(
  "R5 no witness",
  { checks: B, findings: B_FINDING, witnesses: [] },
  "finding-unfixed,finding-remaining",
  (d) => d.review.witnesses === 0,
);
await row(
  "R6 disputed",
  {
    checks: B,
    findings: B_FINDING,
    fixers: [() => "DISPUTE: proof-checks/b.sh | Make add() add its two numbers."],
  },
  "finding-disputed",
  (d) => d.review.disputed === 1 && d.review.witnesses === 1,
);
await row(
  "R7 a fix round moved the head",
  { checks: B, findings: B_FINDING, fixers: [fixAdd] },
  "shas-differ",
  (d, r) =>
    d.head !== r.head &&
    d.head === git(r.repoRoot, "rev-parse", `origin/${BRANCH}`) &&
    d.shas.gate === d.head &&
    d.shas.origin === d.head &&
    d.shas.worktree === d.head &&
    d.shas.direct === r.head &&
    d.gate.from === "fix-loop" &&
    d.gate.head === d.head &&
    d.gate.legSeconds?.roster !== undefined &&
    d.gate.verdict === "green" &&
    d.gate.roster?.total === 1 &&
    d.shasEqual === false,
);
await row(
  "R7b the direct record read another head than the direct head",
  { onCtx: gated({ verifiedHead: "b".repeat(40) }) },
  "gate-not-at-head,shas-differ",
);
await row(
  "R8 the reviewer failed",
  { reply: { ok: false, exitCode: 1 } },
  "review-incomplete",
  (_d, r) => r.outcome?.kind === "error",
);
await row(
  "R9 a ref moved under the reviewer",
  {
    over: {
      dispatch: async (spec) => {
        git(String(spec.cwd).replace(/\/\.worktrees\/.*/, ""), "tag", "moved");
        return reviewer({}, DONE)(spec);
      },
    },
  },
  "review-incomplete,ref-moved",
);
await row("R10 a gate with no roster", { onCtx: gated({ roster: undefined }) }, "roster-missing");
await row(
  "R10 a cut gate",
  { onCtx: gated({ verdict: "unknown", wallCut: true }) },
  "gate-unknown,gate-cut",
);
await row(
  "R11 manual and unrun criteria",
  {
    body: issue([
      { id: "AC1", text: "t", verify: "manual" },
      { id: "AC2", text: "t", verify: "command", command: "tests/x.sh" },
      { id: "AC3", text: "t", verify: "command", command: "tests/y.sh" },
      { id: "AC4", text: "t", verify: "command", command: "tests/z.sh" },
    ]),
    onCtx: gated({ commandCriteria: { AC2: "passed" }, commandNotRunnable: { AC3: "absent" } }),
  },
  "manual-criterion,command-criterion-not-passed",
  (d) =>
    JSON.stringify(d.criteria) ===
    '{"commands":{"AC2":"passed","AC3":"not-run","AC4":"unrecorded"},"manual":1,"test":0}',
);
await row(
  "R12 autoMerge off and no spec",
  { body: "no spec", over: { loadConfig: async () => defaultConfig() } },
  "criteria-unread,auto-merge-off",
);
{
  const r = await run({ env: "0" });
  const d = certOf(r);
  assert(
    r.outcome?.kind === "done" &&
      d?.causes.includes("review-switched-off") === true &&
      !d.certified.unprovenDisclosed,
    `(R13) the route without the proof review says so (${JSON.stringify(d)}; ${r.threw?.message})`,
  );
}

// (M) a moved head is never vouched for by the direct record, also when the loop left no reading.
{
  const r = await run();
  const facts = { head: r.head, complete: true as const, judged: [] };
  const head = "c".repeat(40);
  const loop = { head, remaining: 0, unfixed: 0, disputed: 0, witnesses: 1, origin: head };
  const steps = [
    {
      key: "7:direct:0",
      state: "direct" as const,
      startedAt: 1,
      outcome: {
        kind: "delivered",
        directHead: r.head,
        directVerify: { verdict: "green" as const, verifiedHead: r.head, reason: "green" },
      },
    },
  ];
  const d = await gatherCertificate(
    { ...ctxFor(r.repoRoot, r.baseSha, BRANCH), steps },
    depsWith({}),
    { ...facts, fix: loop },
    false,
  );
  assert(
    d.gate.verdict === "absent" && d.gate.head === null && d.causes.includes("gate-absent"),
    `(M) the direct green at the old head is not the moved head's (${JSON.stringify(d.gate)})`,
  );
}

// (T) the gate files, committed on the direct head before the review.
const onHead =
  (file: string) =>
  (ctx: Ctx): void => {
    const wt = `${ctx.repoRoot}/.worktrees/lean-7`;
    put(wt, file, "x\n");
    git(wt, "add", "-f", file);
    git(wt, "commit", "-qm", "feat: touch");
    git(wt, "push", "-q", "origin", `refs/heads/${BRANCH}`);
    const head = git(wt, "rev-parse", "HEAD");
    for (const s of ctx.steps) {
      if (s.state === "direct" && s.outcome) s.outcome.directHead = head;
      if (s.state === "publish" && s.outcome) s.outcome.publishedHead = head;
    }
    gated()(ctx);
  };
for (const file of [
  ".pi/work.json",
  ".github/workflows/ci.yml",
  "CODEOWNERS",
  "docs/CODEOWNERS",
  "agents.json",
  ".gitmodules",
  "AGENTS.md",
  "pkg/CLAUDE.md",
])
  await row(
    `T ${file}`,
    { onCtx: onHead(file) },
    "touches-gate-file",
    (d) => d.gateFiles?.join() === file,
  );
await row("T an ordinary file", { onCtx: onHead("src/agents.ts") }, "");

{
  // The certificate's own read of the range fails.
  const r = await run({
    step: async (ctx, deps) => {
      const exec: typeof deps.exec = async (cmd, o) => {
        if (o?.argv?.includes("--no-renames")) throw new Error("git died");
        return deps.exec(cmd, o);
      };
      return { outcome: await reviewOutcome(ctx, { ...deps, exec }) };
    },
  });
  const d = certOf(r);
  assert(
    r.outcome?.kind === "done" && d?.causes.join() === "touched-files-unread",
    `(T) an unreadable range withholds and fails nothing (${JSON.stringify(d?.causes)})`,
  );
}

// (N) no certificate.
{
  const threw = await run({
    over: {
      dispatch: async () => {
        throw new Error("no child");
      },
    },
  });
  assert(
    threw.threw !== undefined && threw.outcome === undefined,
    `(N) a throw is still a throw (${threw.outcome?.kind})`,
  );
  const ordinary = await run({
    onCtx: (ctx) => {
      const head = ctx.steps.find((s) => s.state === "direct")?.outcome?.directHead;
      ctx.steps.push({
        key: "7:verify:0",
        state: "verify",
        startedAt: 1,
        outcome: { kind: "green", ...(head === undefined ? {} : { verifiedHead: head }) },
      });
    },
  });
  assert(
    ordinary.outcome?.kind === "done" && !("directCertificate" in ordinary.outcome),
    `(N) an ordinary run carries none (${ordinary.threw?.message})`,
  );
}

// (I) with the certificate and without it.
async function whole(c: Case, shadow: boolean) {
  let seen: unknown;
  let hold: DirectCertificate | undefined;
  const calls: string[] = [];
  const r = await run({
    ...c,
    step: async (ctx, deps) => {
      const spied = {
        ...deps,
        exec: ((cmd, o) => {
          calls.push(`${cmd} ${(o?.argv ?? []).join(" ")} @${String(o?.cwd)}`);
          return deps.exec(cmd, o);
        }) as typeof deps.exec,
      };
      const of = (state: string) => async () => {
        const o = ctx.steps.find((s) => s.state === state)?.outcome;
        if (o === undefined) throw new Error(`no ${state} step`);
        return o;
      };
      let body = "";
      const end = await runLean({
        repoRoot: ctx.repoRoot,
        issue: ctx.issue,
        seed: { version: "test", baseSha: ctx.run.baseSha, branch: BRANCH, directFirst: true },
        now: () => 1,
        handlers: {
          ready: async () => ({ kind: "ok" }),
          direct: of("direct"),
          publish: of("publish"),
          review: async (h) => {
            if (shadow) return reviewOutcome(h, spied);
            const before = await directProofReview(h, spied);
            if (before === undefined) throw new Error("not the proof review's run");
            return before;
          },
          handback: (h) =>
            handbackOutcome(h, async (_r, _i, b) => {
              body = b;
            }),
        },
      });
      const steps = end.run.steps.map((s) => {
        const { directCertificate, ...outcome } = s.outcome ?? { kind: "none" };
        hold ??= directCertificate;
        return { ...s, outcome };
      });
      seen = { code: end.code, state: end.state, run: { ...end.run, steps }, body };
      return {};
    },
  });
  // Two runs are two repos: their shas, temp paths and timings are the only things that may differ.
  const names = new Map<string, string>();
  const same = (text: string): string =>
    text
      .replaceAll(r.repoRoot, "<repo>")
      .replace(/\b[0-9a-f]{40}\b/g, (s) => {
        const short = s.slice(0, 12);
        if (!names.has(short)) names.set(short, `<sha${String(names.size)}>`);
        return names.get(short) ?? s;
      })
      .replace(/\b[0-9a-f]{12}\b/g, (s) => names.get(s) ?? s);
  return {
    hold,
    seen: same(JSON.stringify(seen, null, 1)),
    children: r.children,
    calls: calls.map(same),
    moved: !r.sameHead,
  };
}
for (const [tag, c, moved] of [
  ["clean", {}, false],
  ["disclosed", { checks: G, findings: G_FINDING.replace("LOW", "HIGH") }, false],
  ["fixed", { checks: B, findings: B_FINDING, fixers: [fixAdd] }, true],
  ["incomplete", { reply: { ok: false, exitCode: 1 } }, false],
] as [string, Case, boolean][]) {
  const [on, off] = [await whole(c, true), await whole(c, false)];
  const lines = off.seen.split("\n");
  const at = on.seen.split("\n").findIndex((l, i) => l !== lines[i]);
  assert(on.hold !== undefined && off.hold === undefined, `(I ${tag}) one run has the record`);
  assert(
    on.seen === off.seen,
    `(I ${tag}) the run, its steps and its handback are the same (${on.seen.split("\n")[at]} | ${lines[at]})`,
  );
  assert(on.children === off.children && on.moved === moved && off.moved === moved, `(I ${tag})`);
  const extra = on.calls.length - off.calls.length;
  const tail = on.calls.slice(off.calls.length).join("\n");
  assert(
    extra === 2 && /rev-parse HEAD @.*\n.*diff --name-only/.test(tail),
    `(I ${tag}) two local reads are the only new calls (${String(extra)}: ${tail})`,
  );
  assert(
    on.calls.slice(0, off.calls.length).join("\n") === off.calls.join("\n"),
    `(I ${tag}) every other call is the same, in order`,
  );
  assert(
    JSON.stringify(on.hold) === JSON.stringify(on.hold && certify(factsOnly(on.hold))),
    `(I ${tag}) the record is the rule over its own facts`,
  );
}

function factsOnly(d: DirectCertificate) {
  const { schema, certified, withheldOnlyByUnproven, causes, shasEqual, seal, ...facts } = d;
  return facts;
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-certificate-run");
