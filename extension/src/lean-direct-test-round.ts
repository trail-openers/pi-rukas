/**
 * lean-direct-test-round — the run's one test round: when two or more parts of the issue are unseen on
 * an otherwise ready head, the developer is asked once for one test per part, and the same breaks are
 * judged again on the head the round delivers.
 *
 *  - **When.** A review whose certificate is clean, that buys no repair, with the land switch on, and
 *    two or more parts unseen after the fold (`unseenParts`). One unseen part is listed and buys
 *    nothing. A repair the review buys anyway carries the parts in its brief, and no round is taken.
 *  - **Bounds.** One round per run, in total: a repair that carried unseen parts in its brief was the
 *    run's round, and no round follows it. It is a build round, so `MAX_BUILD_ATTEMPTS` counts it
 *    (`mayRepair`), and it is taken only when the repair's own deadline room says its gate still fits
 *    (`testRoundOutOfTime`). A round out of budget is not taken; the review says why
 *    (`directNoTestRound`) and lists the parts as it would.
 *  - **The visit.** The repair visit runs the child with the parts' brief alone, and keeps tests only:
 *    every path the round changed must be one lean already classes as a test
 *    (`directTestFileProblem`), or a Rust file changed only inside its `#[cfg(test)]` items
 *    (`lean-direct-test-round-rust.ts`). A change of any other file, a round that left no commit, or a
 *    gate that is not green drops the round: the worktree goes back to the ready head it started at.
 *  - **After.** The review after the round lays each break of the round again with the same judge at
 *    the round's head. A part counts as closed only when every break of it is held there, and for the
 *    round's parts that verdict decides the row: the review's own breaks of them do not list them
 *    again (`roundListRows`). What stays unseen is listed, and the PR comment says the round ran and
 *    which parts it closed.
 */
import { inert } from "./lean-derive-inert.ts";
import { directSourceRoots, directTestFileProblem } from "./lean-direct-fold.ts";
import { leanDirectLandEnabled } from "./lean-direct-land-switch.ts";
import { ROUND_LEAD, unseenParts } from "./lean-direct-parts-comment.ts";
import type { PartRow } from "./lean-direct-parts-record.ts";
import type { PartPlant, ReadParts } from "./lean-direct-parts.ts";
import { testRoundOutOfTime } from "./lean-direct-repair-room.ts";
import type {
  RoundPartAfter,
  RoundPlant,
  TestRoundAfter,
  TestRoundFields,
  TestRoundRan,
} from "./lean-direct-test-round-record.ts";
import { rustTestOnlyChange } from "./lean-direct-test-round-rust.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import { MAX_BUILD_ATTEMPTS, mayRepair } from "./lean/machine.ts";
import { gitQuiet } from "./lean/specify-reset.ts";
import type { Outcome, Step } from "./lean/state.ts";
import { newestDecided } from "./lean/state.ts";
import type { ExecFn } from "./worktree.ts";

/** The fewest unseen parts that buy a round. */
export const TEST_ROUND_MIN = 2;

/** The round child's one rule, in place of a repair's. */
export const TEST_ROUND_RULE =
  "This is the run's one test round: add tests only. A change to any file that is not a test drops the whole round, and the head goes back to where it was.";

/** The breaks of the unseen parts, each with what the judge said of it, from the review's read parts. */
function roundPlants(read: ReadParts | undefined): RoundPlant[] {
  const judged = read?.judged ?? [];
  return (read?.plants ?? []).flatMap((p, i): RoundPlant[] => {
    const r = judged[i];
    if (r?.class !== "unseen") return [];
    const { criterion, text, part, why } = r;
    const { file, old, probeFile, probe } = p;
    return [
      {
        ...{ criterion, text, part, before: "unseen", why },
        ...(r.package === undefined ? {} : { package: r.package }),
        ...{ file, old, new: p.new, probeFile, probe },
        ...(p.probeBefore === undefined ? {} : { probeBefore: p.probeBefore }),
      },
    ];
  });
}

/** A review that bought a repair whose brief carried unseen parts: that repair was the run's round. */
const carriedParts = (s: Step): boolean =>
  s.state === "review" &&
  s.outcome?.proofBlocking !== undefined &&
  unseenParts(s.outcome.directParts).length > 0;

/** What a review with a clean certificate and no repair says of a round: the one it buys, why none, or nothing. */
export function testRoundDecision(
  ctx: HandlerCtx,
  rows: readonly PartRow[] | undefined,
  read: ReadParts | undefined,
): Pick<TestRoundFields, "directTestRound" | "directNoTestRound"> {
  if (!leanDirectLandEnabled() || unseenParts(rows).length < TEST_ROUND_MIN) return {};
  const no = (why: string) => ({ directNoTestRound: why });
  if (ctx.steps.some((s) => s.state === "review" && s.outcome?.directTestRound !== undefined))
    return no("no test round: a run takes one, and this run took it");
  if (ctx.steps.some(carriedParts))
    return no("no test round: a run takes one, and this run's repair carried the parts");
  const attempts = ctx.run.counters.buildAttempts;
  if (attempts >= MAX_BUILD_ATTEMPTS)
    return no(
      `no test round: no build attempt is left (${String(attempts)} of ${String(MAX_BUILD_ATTEMPTS)})`,
    );
  if (!mayRepair(ctx.run)) return no("no test round: this run takes no repair");
  const late = testRoundOutOfTime(ctx);
  if (late !== undefined) return no(late);
  const plants = roundPlants(read);
  return plants.length === 0
    ? no("no test round: the breaks of the unseen parts were not kept")
    : { directTestRound: plants };
}

/** The round's parts as the child's brief reads them: each break's part, unseen, with its probe. */
export const roundBriefRows = (plants: readonly RoundPlant[]): PartRow[] =>
  plants.map((p) => ({
    ...{ criterion: p.criterion, text: p.text, part: p.part, class: "unseen", why: p.why },
    ...(p.probe === undefined ? {} : { probe: p.probe }),
  }));

/**
 * Why the commits `from..head` change a file that is not a test, or `undefined`. A Rust source file
 * counts as a test when every hunk of it lies in its test items (`rustTestOnlyChange`).
 */
export async function roundSourceChange(
  exec: ExecFn,
  wt: string,
  from: string,
  head: string,
  verify: Parameters<typeof directTestFileProblem>[1],
): Promise<string | undefined> {
  const diff = await gitQuiet(exec, wt, ["diff", "--name-only", "--no-renames", "-z", from, head]);
  if (diff === undefined) return "the test round's change could not be read";
  const roots = await directSourceRoots(exec, wt, from, verify).catch(() => []);
  const paths = diff.stdout.split("\0").filter((p) => p !== "");
  for (const p of paths) {
    if (directTestFileProblem(p, verify, roots) !== undefined) continue;
    // A Rust file whose every change lies in its `#[cfg(test)]` items is a test change.
    if (await rustTestOnlyChange(exec, wt, from, head, p)) continue;
    return `the test round changed ${p}, which is not a test`;
  }
  return undefined;
}

/**
 * The round's visit, ended: the delivered head with the round's times when it kept tests only and its
 * gate is green; otherwise the worktree back at the ready head `from`, delivered as it was, and why.
 */
export async function endTestRound(
  o: {
    exec: ExecFn;
    wt: string;
    verify: Parameters<typeof directTestFileProblem>[1];
    from: string;
    earlier: Outcome | undefined;
    startedAt: number;
    now: () => number;
  },
  out: Outcome,
): Promise<Outcome> {
  if (out.kind !== "delivered" || typeof out.directHead !== "string") return out;
  const head = out.directHead;
  const verdict = out.directVerify?.verdict ?? "not run";
  const why =
    head === o.from
      ? "the test round left no new commit"
      : ((await roundSourceChange(o.exec, o.wt, o.from, head, o.verify)) ??
        (verdict === "green"
          ? undefined
          : `the test round's gate was ${verdict} (${(out.directVerify?.reason ?? "").slice(0, 300)})`));
  const ran = (at: string, dropped?: string): TestRoundRan => ({
    ...{ startedAt: o.startedAt, endedAt: o.now(), from: o.from, head: at },
    ...(dropped === undefined ? {} : { dropped }),
  });
  if (why === undefined) return { ...out, directTestRoundRan: ran(head) };
  if (head !== o.from) {
    const back = await gitQuiet(o.exec, o.wt, ["reset", "-q", "--hard", o.from]);
    if (back === undefined)
      throw new Error(`lean direct test round: could not put the worktree back at ${o.from}`);
  }
  const e = o.earlier;
  return {
    kind: "delivered",
    reason: `direct test round dropped at ${o.from.slice(0, 12)}: ${why}`,
    directHead: o.from,
    ...(e?.directVerify === undefined ? {} : { directVerify: e.directVerify }),
    ...(e?.ticketReview === undefined ? {} : { ticketReview: e.ticketReview }),
    ...(out.dispatches === undefined ? {} : { dispatches: out.dispatches }),
    childEnded: false,
    directTestRoundRan: ran(o.from, why),
  };
}

/** The round the review after it judges: its breaks to lay again, all its parts, and its visit. */
export interface RoundToJudge {
  plants: PartPlant[];
  before: RoundPlant[];
  ran: TestRoundRan | undefined;
  /** Why the breaks are not laid again, or `undefined` when they are. */
  notLaid?: string;
  now: () => number;
}

const hasBreak = (p: RoundPlant): boolean =>
  [p.file, p.old, p.new, p.probeFile, p.probe].every((v) => v !== undefined);

/** The break of a round part, as the judge takes it. */
function asPlant(p: RoundPlant): PartPlant[] {
  if (!hasBreak(p)) return [];
  const row: PartRow = {
    ...{ criterion: p.criterion, text: p.text, part: p.part, class: "not-judged" },
    ...{ why: "not judged yet", file: p.file as string, probe: p.probe as string },
  };
  const plant = { file: p.file, old: p.old, new: p.new, probeFile: p.probeFile, probe: p.probe };
  return [
    {
      row,
      ...(plant as Omit<PartPlant, "row" | "probeBefore">),
      ...(p.probeBefore === undefined ? {} : { probeBefore: p.probeBefore }),
    },
  ];
}

/**
 * The round a review at `head` judges again, or `undefined`: only the first review after the round's
 * visit judges it. A round that was dropped, or a head that is not the round's, lays no break again.
 */
export function roundToJudge(
  steps: readonly Step[],
  head: string | undefined,
  now: () => number,
): RoundToJudge | undefined {
  const decided = steps.filter((s) => s.outcome !== undefined);
  let at = decided.length - 1;
  while (at >= 0 && decided[at]?.outcome?.directTestRound === undefined) at--;
  const before =
    decided[at]?.state === "review" ? decided[at]?.outcome?.directTestRound : undefined;
  const after = decided.slice(at + 1);
  if (before === undefined || after.some((s) => s.state === "review")) return undefined;
  const ran = newestDecided(after, "direct")?.outcome?.directTestRoundRan;
  const notLaid =
    ran === undefined
      ? "the test round's visit left no record"
      : (ran.dropped ?? (ran.head !== head ? "the review is not at the round's head" : undefined));
  return {
    plants: notLaid === undefined ? before.flatMap(asPlant) : [],
    before,
    ran,
    notLaid,
    now,
  };
}

/** The review's record of the round: each break's verdict before and after it, and its times. */
export function roundAfterField(
  round: RoundToJudge | undefined,
  judged: readonly PartRow[],
): Pick<TestRoundFields, "directTestRoundParts"> {
  if (round === undefined) return {};
  let k = 0;
  const parts = round.before.map((b): RoundPartAfter => {
    const base = { criterion: b.criterion, text: b.text, part: b.part, before: b.before };
    const pkg = b.package === undefined ? {} : { package: b.package };
    if (round.notLaid !== undefined)
      return { ...base, after: b.before, why: round.notLaid, ...pkg };
    if (!hasBreak(b))
      return { ...base, after: "not-judged", why: "the break was too long to keep", ...pkg };
    const r = judged[k++];
    const rpkg = r?.package === undefined ? pkg : { package: r.package };
    return {
      ...base,
      after: r?.class ?? "not-judged",
      why: r?.why ?? "the judge stopped",
      ...rpkg,
    };
  });
  const ran = round.ran;
  const after: TestRoundAfter = {
    ...(ran === undefined ? {} : { startedAt: ran.startedAt }),
    endedAt: round.now(),
    ...(ran?.dropped === undefined ? {} : { dropped: ran.dropped }),
    parts,
  };
  return { directTestRoundParts: after };
}

/** The round's parts as rows of the review's list, each with its verdict after the round. */
const roundRows = (after: TestRoundAfter | undefined): PartRow[] =>
  (after?.parts ?? []).map((p) => ({
    ...{ criterion: p.criterion, text: p.text, part: p.part, class: p.after, why: p.why },
    ...(p.package === undefined ? {} : { package: p.package }),
  }));

const partKey = (r: { criterion: string; part: string }): string =>
  `${r.criterion}\0${r.part.toLowerCase()}`;

/**
 * The review's list: its own rows, then the round's. For a part of the round, the round's verdict after
 * it decides the row, so the review's own breaks of that part are left out.
 */
export function roundListRows(
  rows: readonly PartRow[] | undefined,
  after: TestRoundAfter | undefined,
): PartRow[] {
  const round = roundRows(after);
  const theirs = new Set(round.map(partKey));
  return [...(rows ?? []).filter((r) => !theirs.has(partKey(r))), ...round];
}

const iso = (ms: number | undefined): string =>
  ms === undefined ? "an unrecorded time" : new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * The PR's text for the round, `""` when none ran: when it ran, and each of its parts, closed by the
 * round when every break of it was held after the round, else unseen. Issue text is made inert.
 */
export function roundComment(after: TestRoundAfter | undefined): string {
  if (after === undefined || after.parts.length === 0) return "";
  const parts = new Map<string, RoundPartAfter[]>();
  for (const p of after.parts) {
    const key = partKey(p);
    parts.set(key, [...(parts.get(key) ?? []), p]);
  }
  const folded = [...parts.values()].map((of) => ({
    p: of[0] as RoundPartAfter,
    closed: of.every((x) => x.after === "held"),
  }));
  const lines = folded.map(
    ({ p, closed }) =>
      `- ${inert(`${p.criterion}, "${p.text}": the part "${p.part}"`)}: ${closed ? "unseen, closed by the test round" : "unseen"}.`,
  );
  const n = folded.filter((f) => f.closed).length;
  return [
    `${ROUND_LEAD} From ${iso(after.startedAt)} to ${iso(after.endedAt)}, the developer was asked for one test per part the review found no test for, and the same breaks were judged again at the round's head.`,
    ...(after.dropped === undefined ? [] : [`The round was dropped: ${inert(after.dropped)}.`]),
    "",
    ...lines,
    "",
    `Closed by the test round: ${String(n)} of ${String(folded.length)} ${folded.length === 1 ? "part" : "parts"}.`,
  ].join("\n");
}
