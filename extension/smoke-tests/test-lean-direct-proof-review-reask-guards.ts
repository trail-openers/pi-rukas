/**
 * smoke-tests/test-lean-direct-proof-review-reask-guards — #2757: the re-ask's bound, billing and
 * guards, each pinned so deleting it fails a row.
 *
 *  - the bound is the reviewer's own, clamped by the re-armed review budget (a constant fails it);
 *  - a re-ask child that ran is billed exactly once (timeout and no-answer too), one that never
 *    spawned is not; a timeout under an armed budget reads as the budget's minutes breach;
 *  - the step's clock is read before the re-ask, and the refs after it, naming that a re-ask ran;
 *  - the seam is handed the scratch tree's fix fence and the run's permission stamp.
 */
import path from "node:path";
import { leanChildOpts } from "../src/lean/child-opts.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { fixWriteFence } from "../src/lean/review-deps.ts";
import {
  type ProofRow,
  REGRESSION_CHECK,
  direct,
  invariants as holds,
  reviewer,
} from "./lib/lean-direct-proof-fixture.ts";
import {
  CHECK,
  FINDING,
  HEADED,
  USAGE,
  seam,
  withSession,
} from "./lib/lean-direct-proof-reask-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
const invariants = (tag: string, r: ProofRow, o?: { moved?: boolean }) => holds(assert, tag, r, o);
const READABLE = `${FINDING}\nREVIEW: DONE`;
const budgeted = () => {
  const cfg = defaultConfig();
  cfg.budgets.review = { turns: 0, tokens: 0, minutes: 1 };
  return cfg;
};

// (G1) an armed one-minute review budget clamps the re-ask's bound below the reviewer's constant.
{
  const s = seam({ ok: true, text: READABLE, usage: USAGE, ms: 9 });
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, HEADED, withSession), {
    continueSession: s.fn,
    loadConfig: async () => budgeted(),
  });
  invariants("G1 bound", r);
  const bound = s.asks[0]?.boundMs ?? 0;
  assert(
    bound > 0 && bound <= 60_000,
    `(G1) the re-ask's bound is the armed budget's, not a constant (${bound})`,
  );
  assert(r.outcome?.kind === "done", `(G1) the budgeted re-ask completes (${r.outcome?.reason})`);
}

// (G2) billing: a child that ran is one row whatever it answered; one that never spawned is none.
for (const [tag, answer, rows, why] of [
  ["G2a timeout", { ok: false, reason: "timeout" }, 2, /the child failed \(timeout\)/],
  ["G2b no-answer", { ok: false, reason: "no-answer" }, 2, /the child failed \(no-answer\)/],
  [
    "G2c spawn-failed",
    { ok: false, reason: "spawn-failed" },
    1,
    /the child failed \(spawn-failed\)/,
  ],
] as const) {
  const s = seam(answer);
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, HEADED, withSession), {
    continueSession: s.fn,
  });
  invariants(tag, r);
  const d = r.outcome?.dispatches ?? [];
  assert(
    r.outcome?.kind === "error" && why.test(r.outcome?.reason ?? ""),
    `(${tag}) incomplete, naming the re-ask's failure (${r.outcome?.reason})`,
  );
  assert(
    d.length === rows && d.every((x) => x.role === "proof-reviewer"),
    `(${tag}) ${String(rows)} cost row(s) (${JSON.stringify(d)})`,
  );
  if (rows === 2) assert(d[1]?.ok === false, `(${tag}) the re-ask's row is billed as not ok`);
}

// (G2d) a timeout under an armed budget is the budget's minutes breach, as the reviewer's kill is.
{
  const s = seam({ ok: false, reason: "timeout" });
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, HEADED, withSession), {
    continueSession: s.fn,
    loadConfig: async () => budgeted(),
  });
  assert(
    /the re-ask did not help: the child failed \(review stopped: minutes budget 1 exceeded/.test(
      r.outcome?.reason ?? "",
    ) && (r.outcome?.dispatches ?? []).length === 2,
    `(G2d) a budgeted timeout reads as the budget breach (${r.outcome?.reason})`,
  );
}

// (G3) the clock stopped while the reviewer ran: no re-ask, and the stop is named.
{
  const deadline = 10 * 3_600_000;
  let late = false;
  const s = seam({ ok: true, text: READABLE, usage: USAGE, ms: 9 });
  const first = reviewer({ [CHECK]: REGRESSION_CHECK }, HEADED, withSession);
  const r = await direct(
    async (spec, o) => {
      const out = await first(spec, o);
      late = true;
      return out;
    },
    { continueSession: s.fn },
    () => {},
    (ctx) => {
      ctx.run.deadlineMs = deadline;
      ctx.now = () => (late ? deadline - 1 : 1);
    },
  );
  invariants("G3 stopped", r);
  assert(s.asks.length === 0, "(G3) no re-ask once the step's clock stopped");
  assert(
    r.outcome?.kind === "error" &&
      /the reviewer's reply was unreadable: .*; no re-ask: review STEP stopped/.test(
        r.outcome?.reason ?? "",
      ),
    `(G3) the stop is named beside the unreadable reply (${r.outcome?.reason})`,
  );
}

// (G4) a DEPENDENT ref moved by the re-ask child is named, with the fact that a re-ask ran — on the
// readable arm and on the failed one alike. The base ref stands for the watched set: a ref the run
// does not depend on would not end the review at all (the guards suite's U rows hold that half).
const pwn = (a: { cwd: string }) =>
  git(path.join(a.cwd, "..", ".."), "update-ref", "refs/heads/main", "HEAD~1");
for (const [tag, answer, failed] of [
  ["G4a moved after a readable re-ask", READABLE, false],
  ["G4b moved after an unreadable re-ask", "Findings:\n- HIGH: a\nREVIEW: DONE", true],
] as const) {
  const s = seam({ ok: true, text: answer, usage: USAGE, ms: 9 }, pwn);
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, HEADED, withSession), {
    continueSession: s.fn,
  });
  invariants(tag, r, { moved: true });
  const m = r.outcome?.message ?? "";
  assert(
    r.outcome?.kind === "error" &&
      /^review incomplete: a ref of the run repo moved.*\(after the proof reviewer's re-ask ran\)/.test(
        m,
      ) &&
      /the re-ask did not help/.test(m) === failed &&
      !/reask=true/.test(r.outcome?.reason ?? ""),
    `(${tag}) the moved ref is named with the re-ask (${m})`,
  );
}

// (G5) the seam is handed the scratch tree's fix fence and the run's permission stamp.
for (const headless of [false, true]) {
  const s = seam({ ok: true, text: READABLE, usage: USAGE, ms: 9 });
  const r = await direct(reviewer({ [CHECK]: REGRESSION_CHECK }, HEADED, withSession), {
    continueSession: s.fn,
    headless,
  });
  const ask = s.asks[0];
  assert(
    ask !== undefined &&
      JSON.stringify(ask.writeFence) === JSON.stringify(fixWriteFence(ask.cwd, r.repoRoot, 7)),
    `(G5 headless=${String(headless)}) the fence is the scratch tree's fix fence`,
  );
  assert(
    ask?.workCycleTrust === leanChildOpts(headless).workCycleTrust,
    `(G5 headless=${String(headless)}) the permission stamp is the run's (${String(ask?.workCycleTrust)})`,
  );
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-reask-guards");
