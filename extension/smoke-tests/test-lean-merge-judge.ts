#!/usr/bin/env bun
/**
 * The merge judge (`lean-direct-merge-judge.ts`): three fresh children without tools per finding, two equal
 * votes decide, and whatever gives no clear vote leaves the finding not judged.
 */
import { execp } from "../src/exec.ts";
import { judgeHolds } from "../src/lean-direct-merge-judge.ts";
import type { ProofFinding } from "../src/lean-direct-proof-review-checks.ts";
import type { ReviewDeps } from "../src/lean/review-args.ts";
import type { BudgetArms, DispatchUsageRow } from "../src/lean/step-budget.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { result } from "./lib/lean-review-fixtures.ts";
import { tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";

const { assert, failures } = makeAssert();
const { dir, cleanup } = tempGitRepo("merge-judge");
const base = worktreeCommit(dir, { "a.py": "n = 1\n" });
const range = `${base}..${worktreeCommit(dir, { "a.py": "n = 2\n" })}`;
const long = `${base}..${worktreeCommit(dir, { "b.txt": "word\n".repeat(20_000) })}`;
const finding = (claim: string, over = {}): ProofFinding => ({ severity: "LOW", check: "c.py", command: "python c.py", claim, ...over });
type Dispatch = ReviewDeps["dispatch"];

/** `answer` gets the prompt and how many children were asked the same before. */
async function run(
  answer: (prompt: string, nth: number, o: Parameters<Dispatch>[1]) => ReturnType<Dispatch>,
  over: Partial<Parameters<typeof judgeHolds>[1]> & { bound?: number } = {},
) {
  const calls: Parameters<Dispatch>[] = [];
  const rows: DispatchUsageRow[] = [];
  const { bound, ...rest } = over;
  const dispatch: Dispatch = async (spec, o) => {
    const nth = calls.filter(([s]) => s.prompt === spec.prompt).length;
    calls.push([spec, o]);
    return answer(spec.prompt, nth, o);
  };
  const got = await judgeHolds(
    { exec: execp, dispatch } as unknown as ReviewDeps,
    {
      repoRoot: dir,
      range,
      ticket: "make n two",
      findings: [finding("x")],
      checks: new Map([["c.py", Buffer.from("assert n == 1\n")]]),
      stopped: () => undefined,
      arm: () => ({ opts: bound === undefined ? {} : { childBoundMs: bound }, fired: () => undefined }) as BudgetArms,
      rows,
      ...rest,
    },
  );
  return { got, calls, rows, said: JSON.stringify(got) };
}

const H = "Real.\nDECISION: HOLD";
const M = "Fine.\n\n**DECISION: MERGE**\n";
for (const [label, votes, want] of [
  ["three for holding", [H, H, H], "held"],
  ["two for holding", [M, H, H], "held"],
  ["two for merging", [M, H, M], "clear"],
  ["one each and no answer", [M, H, "Hard to say."], "open"],
  ["one vote and two errors", [M, new Error("x"), new Error("x")], "open"],
  ["two votes and an error", [H, new Error("x"), H], "held"],
  ["children that were killed", [M, { text: M, ok: false }, { text: M, killCause: "timeout" }], "open"],
  ["children that a bound ended", [M, { text: M, boundedPartial: { bound: "turns" } }, { text: M, errorStop: {} }], "open"],
  ["merging named in a sentence", [M, "I would write DECISION: MERGE if it were tested.", "?"], "open"],
  ["both lines in one answer", [M, `${M}\n${H}`, H], "held"],
] as [string, (string | Error | object)[], string][]) {
  const { got, said, calls, rows } = await run(async (_p, nth) => {
    const v = votes[nth];
    if (v instanceof Error) throw v;
    return result(typeof v === "string" ? { text: v } : (v as object));
  });
  const is = got.held.length === 1 ? "held" : got.unjudged === 1 ? "open" : "clear";
  assert(is === want && got.cut === false, `${label}: ${want} (${said})`);
  assert(calls.length === 3 && rows.every((r) => r.role === "merge-judge"), `${label}: three children, billed as judges (${String(calls.length)})`);
}
{
  const { got, calls } = await run(async (p) => result({ text: p.includes("| second") ? H : M }), {
    ticket: "make $& `n` %s two",
    findings: [finding("first"), finding("second", { command: "pytest c.py", reviewerCommand: "python c.py", severity: "HIGH" }), finding("third", { check: "none.py" })],
  });
  const prompts = calls.map(([s]) => s.prompt);
  assert(calls.length === 9 && got.held.join() === "HIGH: second" && got.unjudged === 0, `each finding has its own three votes (${JSON.stringify(got)})`);
  assert(
    prompts.some((p) => p.includes("## Ticket\nmake $& `n` %s two\n") && /\n-n = 1\n\+n = 2\n/.test(p) && p.includes("\nFINDING: HIGH | c.py | python c.py | second\n") && p.includes("## The reviewer's check\nassert n == 1\n")),
    `the prompt holds the ticket, the diff, the reviewer's line and the check (${prompts[3]})`,
  );
  assert(prompts.some((p) => p.includes("| third\n\n## The reviewer's check\n(not available)")), "a check file nobody has is named as such");
  assert(calls.every(([s, o]) => s.cwd === undefined && o.extraArgs?.includes("--no-tools") === true), "no judge has tools");
}
{
  let started = 0;
  let open = (): void => {};
  const all = new Promise<void>((resolve) => (open = resolve));
  const { got } = await run(async () => (++started === 6 && open(), await all, result({ text: M })), { findings: [finding("x"), finding("y")] });
  assert(got.unjudged === 0, "every judge runs beside the others");
}
{
  const hung = await run((_p, _n, o) => new Promise((_r, reject) => o.signal?.addEventListener("abort", () => reject(new Error("aborted")))), { bound: 100 });
  assert(hung.got.unjudged === 1, `the step's bound ends a judge that does not answer (${hung.said})`);
  const late = await run(async () => result({ text: M }), { stopped: () => "no time" });
  assert(late.got.unjudged === 1 && late.calls.length === 0, `a step without time asks nobody (${late.said})`);
  const blind = await run(async () => result({ text: M }), { range: "nowhere..HEAD" });
  assert(blind.got.unjudged === 1 && blind.calls.length === 0, `a diff that cannot be read: not judged (${blind.said})`);
  const none = await run(async () => result({ text: M }), { findings: [] });
  assert(none.said === '{"held":[],"unjudged":0,"cut":false}' && none.calls.length === 0, `no finding: nothing to ask (${none.said})`);
  for (const over of [{ range: long }, { ticket: "x".repeat(60_001) }]) {
    const cut = await run(async () => result({ text: M }), over);
    assert(cut.got.cut && (cut.calls[0]?.[0].prompt.length ?? 0) < 63_000, `a ticket or a diff cut to fit is told (${cut.said})`);
  }
}

cleanup();
process.exit(failures());
