/**
 * lean-direct-pair — two independent direct attempts, and one of them delivered.
 *
 * Bench data (pi-ab-bench campaign-6 panel, c38–c41) showed the direct seat's losses are mostly
 * run-to-run variance in reading the issue: the same driver passes a task in one cycle and fails it
 * in the next. A second independent attempt, with a selection between the two, turns that variance
 * into a choice. `PI_ENSEMBLE_LEAN_DIRECT_PAIR` on (the shipped default) makes attempt B from the
 * run's base after attempt A was folded and gated, under the step's re-buy purse (one round). The
 * pair then selects:
 *
 *   1. exactly one head green on its own gate: that head;
 *   2. otherwise, a selector seat reads the problem, the criteria and both diffs and names the head
 *      that implements the issue more completely and correctly. Its answer is the last line made of
 *      the word CHOICE, a colon, a space and A or B. No readable answer keeps A.
 *
 * The worktree and branch end on the chosen head. Every failure on the way (B kept nothing, a fold
 * that cannot account for the tree, a throw) ends on A, so the pair can only add a candidate, never
 * lose the first one. Off (`"0"`), the step makes one attempt, the release before.
 */
import type { DirectVerify } from "./lean-direct-verify.ts";
import type { BuildDispatch, BuildExec, NormaliseReport } from "./lean/build-types.ts";
import { criteriaBlock } from "./lean/spec-blocks.ts";
import type { PiSpec } from "./lean/spec.ts";
import type { DispatchUsageRow } from "./lean/step-budget.ts";
import { trace } from "./trace.ts";

/** Whether the direct step makes a second attempt and selects between the two. */
export function leanDirectPairEnabled(): boolean {
  return process.env.PI_ENSEMBLE_LEAN_DIRECT_PAIR !== "0";
}

/** The selector's answer line. The selector prompt describes it in words, never in this form. */
export const PAIR_CHOICE = /CHOICE: ([AB])\b/g;

/** How much of each diff the selector is shown. */
export const PAIR_DIFF_CAP = 40_000;

export interface PairOpts {
  wt: string;
  headBefore: string;
  headA: string;
  verifyA: DirectVerify;
  issue: number;
  spec: PiSpec;
  /** The attempt brief, re-used for B: the same seat, a fresh child. */
  prompt: string;
  exec: BuildExec;
  dispatch: BuildDispatch;
  /** One developer dispatch's options (write fence and budget), armed per call. */
  dispatchOpts: () => Parameters<BuildDispatch>[1];
  /** The usage row of a dispatch, for the outcome's `dispatches`. */
  usageRow: (r: Awaited<ReturnType<BuildDispatch>>) => DispatchUsageRow;
  /** Fold the child's work on top of `headBefore`, source only. */
  fold: (headBefore: string) => Promise<NormaliseReport | undefined>;
  /** The direct gate on the current tree. Never throws. */
  gate: () => Promise<DirectVerify>;
}

export interface PairAnswer {
  head: string;
  verify: DirectVerify;
  /** Which head was delivered and why, for the record's reason. */
  note: string;
}

/** Make attempt B and select between A and B. Always ends with the worktree on the returned head. */
export async function directPair(opts: PairOpts, rows: DispatchUsageRow[]): Promise<PairAnswer> {
  const git = (argv: string[]) =>
    opts
      .exec("git", { argv, cwd: opts.wt, timeout: 60_000, maxBuffer: 8 * 1024 * 1024 })
      .then((r) => ({ ok: true, out: (r?.stdout ?? "").trim() }))
      .catch(() => ({ ok: false, out: "" }));
  const land = async (head: string): Promise<void> => {
    await git(["reset", "-q", "--hard", head]);
    await git(["clean", "-fdq"]);
  };
  const keepA = async (why: string): Promise<PairAnswer> => {
    await land(opts.headA);
    trace(`lean/direct: pair kept A (${why})`);
    return { head: opts.headA, verify: opts.verifyA, note: `pair: delivered A (${why})` };
  };
  try {
    await land(opts.headBefore);
    const b = await opts.dispatch(
      { role: "developer", prompt: opts.prompt, cwd: opts.wt },
      opts.dispatchOpts(),
    );
    rows.push(opts.usageRow(b));
    const fold = await opts.fold(opts.headBefore).catch(() => undefined);
    if (fold === undefined || fold.files.length === 0) return keepA("attempt B kept nothing");
    const headB = (await git(["rev-parse", "HEAD"])).out;
    if (!/^[0-9a-f]{40}$/.test(headB) || headB === opts.headBefore)
      return keepA("attempt B made no head");
    if ((await git(["rev-parse", `${headB}^`])).out !== opts.headBefore)
      return keepA("attempt B is not a commit on the base");
    const verifyB = await opts.gate();
    const aGreen = opts.verifyA.verdict === "green";
    const bGreen = verifyB.verdict === "green";
    if (aGreen && !bGreen) return keepA(`only A is green on its gate (B ${verifyB.verdict})`);
    if (bGreen && !aGreen) {
      await land(headB);
      return {
        head: headB,
        verify: verifyB,
        note: `pair: delivered B (only B is green on its gate; A ${opts.verifyA.verdict})`,
      };
    }
    const diffA = (await git(["diff", opts.headBefore, opts.headA])).out.slice(0, PAIR_DIFF_CAP);
    const diffB = (await git(["diff", opts.headBefore, headB])).out.slice(0, PAIR_DIFF_CAP);
    const selector = await opts.dispatch(
      { role: "developer", prompt: selectorPrompt(opts, diffA, diffB), cwd: opts.wt },
      opts.dispatchOpts(),
    );
    rows.push(opts.usageRow(selector));
    const picks = [...(selector.text ?? "").matchAll(PAIR_CHOICE)];
    const pick = picks.length === 0 ? undefined : picks[picks.length - 1]?.[1];
    if (pick !== "B") return keepA(pick === "A" ? "the selector chose A" : "no readable choice");
    await land(headB);
    return { head: headB, verify: verifyB, note: "pair: delivered B (the selector chose B)" };
  } catch (err) {
    return keepA(`the pair threw (${(err as Error).message})`);
  }
}

/** A backtick fence longer than any run inside `text`. */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

function selectorPrompt(opts: PairOpts, diffA: string, diffB: string): string {
  return [
    `Two independent attempts were made at issue #${opts.issue}. Choose the one that implements the issue more completely and correctly.`,
    "",
    "## The problem",
    "",
    opts.spec.problem,
    "",
    "## The acceptance criteria",
    "",
    criteriaBlock(opts.spec),
    "",
    "## Attempt A (diff against the base)",
    "",
    fenceFor(diffA),
    diffA,
    fenceFor(diffA),
    "",
    "## Attempt B (diff against the base)",
    "",
    fenceFor(diffB),
    diffB,
    fenceFor(diffB),
    "",
    "## How to answer",
    "",
    "Judge against the problem and every criterion: which attempt handles every case and behaviour the issue names, in the places the code actually implements them, without breaking existing behaviour? Read the code in the worktree if you need context. **Do not edit any file.** End your reply with one line made of the word CHOICE, a colon, a space and the letter of the attempt you choose.",
  ].join("\n");
}
