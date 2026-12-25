/**
 * lean-ready-verdict — may a host take this head as ready: `yes`, `no` or `could-not-verify`, with reasons.
 *
 * `yes` needs every part to be a positive fact about the one head the run hands over. A missing fact, a fact
 * about another head and a record of an older release are each `could-not-verify`; a `no` in any part wins.
 * The verdict is derived from the step log at each read and never stored. It changes nothing in a run.
 * This module also owns the shapes the steps record for it. A malformed one is dropped on load, which can
 * only withhold a `yes`.
 */
import { isFullCommitSha } from "./commit-sha.ts";
import type { DirectVerifyRecord } from "./lean-direct-fields.ts";
import { compactPassedNothing } from "./lean-roster-no-pass.ts";
import type { LeanRun } from "./lean/state.ts";
import { clipList, oneLine } from "./lean/text-fence.ts";

export type ReadyState = "yes" | "no" | "could-not-verify";
export interface ReadyReason {
  part: "finisher" | "tests" | "review" | "requirements" | "ci" | "paths";
  state: ReadyState;
  why: string;
}
export interface ReadyVerdict {
  verdict: ReadyState;
  /** The published head the verdict is about; `null` when the run published none. */
  head: string | null;
  reasons: ReadyReason[];
}

/** How the last developer child ended, and what the verdict says of it. */
const LAST_CHILD = {
  ended: "the last developer child ended by itself",
  cut: "a developer child was cut before it finished",
  "lost-work": "the finisher lost the work, and the first child's was put back",
  "no-finisher": "there was no time for the finisher",
};
export type LastChild = keyof typeof LAST_CHILD;

/** What the direct gate saw beside its verdict. */
export interface GateReady {
  /** Tests that passed at the base and did not run at the head; absent when that could not be told. */
  gone?: string[];
  /** Tiers that were red at the head at least once and were excused without comparing what failed. */
  uncompared: string[];
  /** The `command` criteria that ran and failed. */
  failedCommands: string[];
}

export interface ReviewReady {
  head: string;
  /** The review read every finding to its end, and no ref moved. */
  complete: boolean;
  /** Findings of any severity whose check passes at the base and fails at the head. */
  regressions: number;
  /** The other CRITICAL and HIGH findings. */
  unproven: number;
  /** Findings whose check the driver refused or did not reach. */
  unrun: number;
  /** The ticket's criteria; absent when its spec could not be read. */
  criteria?: { id: string; verify: string }[];
  /** The changed paths a person has to merge; absent when they could not be read. */
  heldPaths?: string[];
}

/** The outcome fields recorded for the verdict: on `direct`, `review` and `ci`. */
export interface ReadyFields {
  lastChild?: LastChild;
  readyFacts?: ReviewReady;
  /** The head a green `ci` was read at. */
  ciHead?: string;
}

export interface ReadyFacts {
  head?: string;
  /** The branch the caller stacked the run on: a person merges a PR that is not into the mainline. */
  callerBase?: string;
  finisher?: { head?: string; end?: LastChild };
  gate?: DirectVerifyRecord;
  review?: ReviewReady;
  ci?: { head?: string; green: boolean; excused: boolean };
}

type Answer = Omit<ReadyReason, "part">;
const yes = (why: string): Answer => ({ state: "yes", why });
const no = (why: string): Answer => ({ state: "no", why });
const unverified = (why: string): Answer => ({ state: "could-not-verify", why });
const names = (list: readonly string[]): string => oneLine(clipList(list, 5), WHY_MAX);
const WHY_MAX = 300;

function finisher(end: LastChild | undefined): Answer {
  if (end === undefined) return unverified("how the last developer child ended was not recorded");
  return (end === "ended" ? yes : unverified)(LAST_CHILD[end]);
}

function tests(gate: DirectVerifyRecord): Answer {
  const { newlyFailing = [], tierRed, roster, ready } = gate;
  if (newlyFailing.length > 0)
    return no(`tests that passed at the base fail: ${names(newlyFailing)}`);
  if (tierRed !== undefined) return no(`verify.${tierRed.name} passed at the base and fails`);
  if (gate.verdict !== "green" || gate.wallCut === true)
    return unverified(`the test gate is ${gate.verdict}: ${oneLine(gate.reason, WHY_MAX)}`);
  if (roster === undefined || !(roster.total > 0) || compactPassedNothing(roster))
    return unverified("no project test is known to have passed");
  if (roster.baseVersionRed !== 0)
    return unverified(
      `the change edits ${String(roster.baseVersionRed)} test file(s) whose old version fails`,
    );
  if (ready?.gone === undefined)
    return unverified("not known whether a test vanished or is now skipped");
  if (ready.gone.length > 0)
    return unverified(`passed at the base and did not run: ${names(ready.gone)}`);
  if (ready.uncompared.length > 0)
    return unverified(`red and not compared with the base: ${names(ready.uncompared)}`);
  return yes(`${String(roster.total)} project tests ran, and none that passed at the base fails`);
}

function review(r: ReviewReady): Answer {
  if (r.regressions > 0)
    return no(`${String(r.regressions)} finding(s) proven: the check passes at the base and fails`);
  if (!r.complete) return unverified("the review did not finish");
  if (r.unproven > 0)
    return unverified(`${String(r.unproven)} CRITICAL or HIGH finding(s) not proven either way`);
  if (r.unrun > 0) return unverified(`${String(r.unrun)} check(s) of the review were not run`);
  return yes("the review finished, and no finding is proven");
}

function requirements({ criteria = [] }: ReviewReady, gate: DirectVerifyRecord): Answer {
  const failed = gate.ready?.failedCommands ?? [];
  if (failed.length > 0) return no(`the command failed: ${names(failed)}`);
  if (criteria.length === 0) return unverified("the ticket's criteria could not be read");
  const open = criteria.filter(
    (c) => c.verify !== "command" || gate.commandCriteria?.[c.id] !== "passed",
  );
  if (open.length > 0)
    return unverified(
      `no check ran and passed: ${names(open.map((c) => `${c.id} (${c.verify})`))}`,
    );
  return yes(`the command of every criterion passed: ${names(criteria.map((c) => c.id))}`);
}

function ci(green: boolean, excused: boolean): Answer {
  if (!green) return unverified("CI is not known to be green");
  if (excused) return unverified("CI is green, but the full tier fails as it does at the base");
  return yes("CI is green");
}

function paths({ heldPaths }: ReviewReady, callerBase: string | undefined): Answer {
  if (callerBase !== undefined)
    return unverified("a person merges this: the PR is not into the mainline");
  if (heldPaths === undefined) return unverified("the changed paths could not be read");
  return heldPaths.length > 0
    ? unverified(`a person merges a change to ${names(heldPaths)}`)
    : yes("no changed path needs a person");
}

/** The whole rule. */
export function readyVerdict(f: ReadyFacts): ReadyVerdict {
  /** `judge`'s answer, when everything it reads is about the one head. */
  const at = (heads: (string | undefined)[], judge: () => Answer): Answer => {
    if (f.head === undefined) return unverified("the run published no head");
    if (heads.includes(undefined)) return unverified("not run, or not recorded");
    return heads.every((h) => h === f.head) ? judge() : unverified("read at another head");
  };
  const { gate, review: r } = f;
  const reasons: ReadyReason[] = [
    { part: "finisher", ...at([f.finisher?.head], () => finisher(f.finisher?.end)) },
    { part: "tests", ...at([gate?.verifiedHead], () => tests(gate as DirectVerifyRecord)) },
    { part: "review", ...at([r?.head], () => review(r as ReviewReady)) },
    {
      part: "requirements",
      ...at([r?.head, gate?.verifiedHead], () =>
        requirements(r as ReviewReady, gate as DirectVerifyRecord),
      ),
    },
    { part: "ci", ...at([f.ci?.head], () => ci(f.ci?.green === true, f.ci?.excused !== false)) },
    { part: "paths", ...at([r?.head], () => paths(r as ReviewReady, f.callerBase)) },
  ];
  const has = (state: ReadyState) => reasons.some((x) => x.state === state);
  const verdict = has("no") ? "no" : has("could-not-verify") ? "could-not-verify" : "yes";
  return { verdict, head: f.head ?? null, reasons };
}

/** The verdict of a run's record, in the run or from its saved file. `onOrigin`: the branch's head, when read. */
export function readyOf(
  run: Pick<LeanRun, "steps" | "callerBase">,
  onOrigin?: string,
): ReadyVerdict {
  // The newest step of a state speaks, and one that died says nothing.
  const of = (state: string) => [...run.steps].reverse().find((s) => s.state === state)?.outcome;
  const [direct, published, ciStep] = [of("direct"), of("publish")?.publishedHead, of("ci")];
  const head = published && (onOrigin ?? of("handback")?.shippedHead ?? published);
  return readyVerdict({
    ...(head === undefined ? {} : { head }),
    callerBase: run.callerBase,
    finisher: { head: direct?.directHead, end: direct?.lastChild },
    gate: direct?.directVerify,
    review: of("review")?.readyFacts,
    ci: {
      head: ciStep?.ciHead,
      green: ciStep?.kind === "green",
      excused: ciStep?.preexistingFailures !== undefined,
    },
  });
}

const WORDS = { yes: "yes", no: "no", "could-not-verify": "could not verify" } as const;

/** The verdict in plain words, for the handback comment. */
export const readyText = ({ verdict, reasons }: ReadyVerdict): string =>
  [
    `Ready to merge: ${WORDS[verdict]} (a report only, this run does not act on it)`,
    ...reasons.map((r) => `- ${r.part}: ${WORDS[r.state]}, ${r.why}`),
  ].join("\n");

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isTexts = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** {@link GateReady} from the gate or from a file. The verdict asks whether a list is empty, so a cap is safe. */
export function gateReadyField(v: unknown): { ready?: GateReady } {
  if (!isMap(v) || !isTexts(v.uncompared) || !isTexts(v.failedCommands)) return {};
  const cap = (list: string[]) => list.slice(0, 25).map((x) => x.slice(0, WHY_MAX));
  return {
    ready: {
      ...(isTexts(v.gone) ? { gone: cap(v.gone) } : {}),
      uncompared: cap(v.uncompared),
      failedCommands: cap(v.failedCommands),
    },
  };
}

/** The outcome fields, rebuilt from a record. */
export function readyFields(oc: Record<string, unknown>): ReadyFields {
  const { readyFacts: r, ciHead } = oc;
  const lastChild = (Object.keys(LAST_CHILD) as LastChild[]).find((end) => end === oc.lastChild);
  const isHead = (v: unknown): v is string => typeof v === "string" && isFullCommitSha(v);
  const isReview = (v: unknown): v is ReviewReady =>
    isMap(v) &&
    isHead(v.head) &&
    typeof v.complete === "boolean" &&
    [v.regressions, v.unproven, v.unrun].every(isCount) &&
    (v.heldPaths === undefined || isTexts(v.heldPaths)) &&
    (v.criteria === undefined ||
      (Array.isArray(v.criteria) &&
        v.criteria.every((c) => isMap(c) && isTexts([c.id, c.verify]))));
  return {
    ...(lastChild === undefined ? {} : { lastChild }),
    ...(isReview(r) ? { readyFacts: r } : {}),
    ...(isHead(ciHead) ? { ciHead } : {}),
  };
}
