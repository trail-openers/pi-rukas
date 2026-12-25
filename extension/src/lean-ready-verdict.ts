/**
 * lean-ready-verdict — may a host take this head as ready: `yes`, `no` or `could-not-verify`, with reasons.
 *
 * `yes` needs every part to be a positive fact about the one head origin's branch holds. A missing fact, a
 * fact about another head and a record of an older release are each `could-not-verify`; a `no` in any part
 * wins. The verdict is derived from the step log at each read and never stored. It changes nothing in a run.
 * A malformed record is dropped on load, which can only withhold a `yes`.
 */
import { isFullCommitSha } from "./commit-sha.ts";
import type { DirectVerifyRecord } from "./lean-direct-fields.ts";
import { compactPassedNothing } from "./lean-roster-no-pass.ts";
import type { LeanRun } from "./lean/state.ts";
import { clipList, promptText } from "./lean/text-fence.ts";
import { redactSecrets } from "./secret-patterns.ts";

export type ReadyState = "yes" | "no" | "could-not-verify";
export interface ReadyReason {
  part: "finisher" | "tests" | "review" | "requirements" | "ci" | "paths";
  state: ReadyState;
  why: string;
}
export interface ReadyVerdict {
  verdict: ReadyState;
  /** Origin's head the verdict is about; `null` when none was published or read. */
  head: string | null;
  reasons: ReadyReason[];
}

/** What the direct gate saw beside its verdict. */
export interface GateReady {
  /** Why a green suite may not speak for every test the base has. */
  doubts: string[];
  /** How many tests and modules ran on neither side, skipped or not collected, in files left as they were. */
  idle?: number;
  /** The changed paths a person has to merge. */
  heldPaths: string[];
  /** The criteria whose command failed, and the others no command passed. */
  failed: string[];
  unproven: string[];
  /** The digest of the ticket's criteria; absent when their commands did not all run to an answer. */
  ticket?: string;
}

export interface ReviewReady {
  head: string;
  /** The review read every finding to its end, and no ref moved. */
  complete: boolean;
  /** What the merge judge said of the findings; a proof alone decides nothing. */
  held: string[];
  unjudged: number;
  cut: boolean;
  /** For the reader. Findings of any severity whose check passes at the base and fails at the head. */
  regressions: number;
  /** The other findings: CRITICAL and HIGH ones, and any whose check was not seen green at the head. */
  unsettled: number;
  ticket: string;
  noCommand?: boolean;
}

/** The outcome fields recorded for the verdict: on `direct`, `review`, `ci` and `handback`. */
export interface ReadyFields {
  /** The last developer child ended by itself, and its work is what shipped. */
  childEnded?: boolean;
  readyFacts?: ReviewReady;
  /** The head `ci` was clean at, of a PR the forge says merges into the mainline. */
  ciHead?: string;
  /** What an unprepared run's draft says of its checks: that run has no `ci` step. */
  ciRead?: Answer & { head: string };
  /** Origin's head of the run's branch, as the handback read it. */
  originHead?: string;
}

export interface ReadyFacts {
  head?: string;
  /** The branch the caller stacked the run on: a person merges a PR that is not into the mainline. */
  callerBase?: string;
  finisher?: { head?: string; ended?: boolean };
  gate?: DirectVerifyRecord;
  review?: ReviewReady;
  ci?: { head?: string; red?: string; read?: Answer };
}

type Answer = Omit<ReadyReason, "part">;
const yes = (why: string): Answer => ({ state: "yes", why });
const no = (why: string): Answer => ({ state: "no", why });
const unverified = (why: string): Answer => ({ state: "could-not-verify", why });
/** A run's own words for a public comment. Redacted before the clip, which could cut a secret unknowable. */
const quote = (text: string): string => promptText(redactSecrets(text).text, 300);
const names = (list: readonly string[]): string => quote(clipList(list, 5));

function tests({ newlyFailing = [], tierRed, roster, ready, ...gate }: DirectVerifyRecord): Answer {
  if (newlyFailing.length > 0) return no(`passed at the base and fail: ${names(newlyFailing)}`);
  if (tierRed !== undefined) return no(`verify.${tierRed.name} passed at the base and fails`);
  const said = (gate.reason ?? "nothing").replace(/^direct verify \(telemetry only\): /, "");
  const open = (why: string) => unverified(`${why}; the gate said: ${quote(said)}`);
  if (gate.verdict !== "green" || gate.wallCut === true || gate.verifiedHead === undefined)
    return open(`the test gate is ${gate.wallCut === true ? "cut" : gate.verdict}`);
  if (roster === undefined || !(roster.total > 0) || compactPassedNothing(roster))
    return open("no project test is known to have passed");
  if (ready?.doubts.length !== 0 || roster.baseVersionRed !== 0)
    return open(
      `skipped, changed or not compared, so a lost test would not show: ${names(ready?.doubts ?? ["not recorded"])}`,
    );
  const idle = ready.idle ? `; ${String(ready.idle)} skipped or not collected, as at the base` : "";
  return yes(
    `${String(roster.total)} project tests ran, and none that passed at the base fails${idle}`,
  );
}

function review(r: ReviewReady): Answer {
  const seen = `; findings: ${String(r.regressions)} proven by a check, ${String(r.unsettled)} not settled by one`;
  if (r.held.length > 0) return no(`worth holding the merge for: ${names(r.held)}${seen}`);
  if (!r.complete) return unverified("the review did not finish");
  if (r.unjudged !== 0) return unverified(`${String(r.unjudged)} finding(s) not judged${seen}`);
  if (r.cut)
    return unverified(`the judge did not see all of the ticket, the diff or a check${seen}`);
  return yes(`the review finished, and no finding is worth holding the merge for${seen}`);
}

/** `judged`: the tests and the review are both `yes`. */
function requirements(judged: boolean, ready?: GateReady, r?: ReviewReady): Answer {
  if (r?.noCommand === true && !judged && !ready?.failed.length)
    return unverified("no command in the ticket, and the review and the tests are not both yes");
  if (ready?.ticket === undefined) return unverified("the ticket's commands did not all run");
  if (ready.ticket !== r?.ticket) return unverified("the ticket changed after its commands ran");
  if (ready.failed.length > 0) return no(`the command failed: ${names(ready.failed)}`);
  if (r.noCommand === true && !ready.unproven.some((c) => c.endsWith("(command)")))
    return yes("no command in the ticket; the review and the tests judged it");
  return ready.unproven.length > 0
    ? unverified(`no check ran and passed: ${names(ready.unproven)}`)
    : yes("the command of every criterion passed");
}

const ci = ({ red, read }: NonNullable<ReadyFacts["ci"]>): Answer =>
  read !== undefined
    ? { state: read.state, why: quote(read.why) }
    : red === undefined
      ? yes("CI is green")
      : no(`CI is red: ${names([red])}`);

function paths(held: string[] | undefined, callerBase: string | undefined): Answer {
  if (callerBase !== undefined) return unverified("a person merges a PR not into the mainline");
  if (held === undefined) return unverified("the changed paths could not be read");
  return held.length > 0
    ? unverified(`a person merges a change to ${names(held)}`)
    : yes("no changed path needs a person");
}

export function readyVerdict(f: ReadyFacts): ReadyVerdict {
  /** `judge`'s answer, when everything it reads is about the one head. */
  const at = (heads: (string | undefined)[], judge: () => Answer): Answer => {
    if (f.head === undefined) return unverified("no head was published, or origin's was not read");
    if (heads.includes(undefined)) return unverified("not run, not clean or not recorded");
    return heads.every((h) => h === f.head) ? judge() : unverified("read at another head");
  };
  const { gate, review: r, ci: c } = f;
  const tested = gate?.verifiedHead;
  const ended = (): Answer =>
    f.finisher?.ended === true
      ? yes("the last developer child ended by itself")
      : unverified("the last developer child was cut, lost work or never started");
  // A gate that read no head still says why.
  const suite = at([tested ?? (gate && f.head)], () => tests(gate as DirectVerifyRecord));
  const reviewed = at([r?.head], () => review(r as ReviewReady));
  const judged = suite.state === "yes" && reviewed.state === "yes";
  const reasons: ReadyReason[] = [
    { part: "finisher", ...at([f.finisher?.head], ended) },
    { part: "tests", ...suite },
    { part: "review", ...reviewed },
    { part: "requirements", ...at([r?.head, tested], () => requirements(judged, gate?.ready, r)) },
    { part: "ci", ...at([c?.head], () => ci(c ?? {})) },
    { part: "paths", ...at([tested], () => paths(gate?.ready?.heldPaths, f.callerBase)) },
  ];
  const has = (state: ReadyState) => reasons.some((x) => x.state === state);
  const verdict = has("no") ? "no" : has("could-not-verify") ? "could-not-verify" : "yes";
  return { verdict, head: f.head ?? null, reasons };
}

/** The verdict of a run's record, in the run or from its saved file. */
export function readyOf(
  run: Pick<LeanRun, "steps" | "callerBase">,
  onOrigin?: string,
): ReadyVerdict {
  // The newest step of a state speaks, and one that died says nothing.
  const of = (state: string) => [...run.steps].reverse().find((s) => s.state === state)?.outcome;
  const [direct, review, ci] = [of("direct"), of("review")?.readyFacts, of("ci")];
  const read = of("review")?.ciRead;
  return readyVerdict({
    head: of("publish")?.publishedHead && (onOrigin ?? of("handback")?.originHead),
    callerBase: run.callerBase,
    finisher: { head: direct?.directHead, ended: direct?.childEnded },
    gate: direct?.directVerify,
    review,
    // `ci` judges the head the review certified.
    ci:
      ci?.kind === "red"
        ? { head: review?.head, red: ci.reason ?? "" }
        : ci === undefined && read !== undefined
          ? { head: read.head, read }
          : { head: ci?.ciHead },
  });
}

/** The verdict in plain words, then its reasons. Each why can quote a test's name, so it stays in a code span. */
export const readyLines = ({ verdict, head, reasons }: ReadyVerdict): [string, ...string[]] => [
  `**Ready to merge: ${verdict.replaceAll("-", " ")}**, for commit ${head ?? "unknown"} (a report only)`,
  ...reasons.map(
    (r) => `- ${r.part}: ${r.state.replaceAll("-", " ")}, \`${r.why.replaceAll("`", "ˋ")}\``,
  ),
];

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isTexts = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");
const isHead = (v: unknown): v is string => typeof v === "string" && isFullCommitSha(v);

/** {@link GateReady} from the gate or from a file. The verdict asks whether a list is empty, so a cap is safe. */
export function gateReadyField(v: unknown): { ready?: GateReady } {
  if (!isMap(v)) return {};
  const lists = [v.doubts, v.heldPaths, v.failed, v.unproven];
  if (!lists.every(isTexts)) return {};
  const [doubts = [], heldPaths = [], failed = [], unproven = []] = lists.map((list) =>
    list.slice(0, 25).map((x) => x.slice(0, 300)),
  );
  const ticket = typeof v.ticket === "string" ? { ticket: v.ticket } : {};
  const idle = Number.isSafeInteger(v.idle) ? { idle: v.idle as number } : {};
  return { ready: { doubts, heldPaths, failed, unproven, ...ticket, ...idle } };
}

export function readyFields(oc: Record<string, unknown>): ReadyFields {
  const { childEnded, readyFacts, ciHead, ciRead, originHead } = oc;
  const isReview = (v: unknown): v is ReviewReady =>
    isMap(v) &&
    isHead(v.head) &&
    typeof v.complete === "boolean" &&
    [v.regressions, v.unsettled, v.unjudged].every(Number.isSafeInteger) &&
    isTexts(v.held) &&
    typeof v.cut === "boolean" &&
    typeof v.ticket === "string";
  const isRead = (v: unknown): v is NonNullable<ReadyFields["ciRead"]> =>
    isMap(v) &&
    isHead(v.head) &&
    ["yes", "no", "could-not-verify"].includes(String(v.state)) &&
    typeof v.why === "string";
  return {
    ...(typeof childEnded === "boolean" ? { childEnded } : {}),
    ...(isReview(readyFacts) ? { readyFacts } : {}),
    ...(isHead(ciHead) ? { ciHead } : {}),
    ...(isRead(ciRead) ? { ciRead } : {}),
    ...(isHead(originHead) ? { originHead } : {}),
  };
}
