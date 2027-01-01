/**
 * lean-ready-verdict — may a host take a direct run's head as ready: `yes`, `no` or `could not verify`, with
 * the part that said so and why. The `attempts` mode has its own rules (`lean-direct-attempts.ts`); both speak
 * the same three words.
 *
 * `yes` needs every part to be a positive fact about the one head origin's branch holds. A missing fact and a
 * fact about another head are each `could not verify`; a `no` in any part wins. The verdict is derived from
 * the step log at each read and never stored, and no step, exit code or merge reads it: it is a report.
 *
 * The review part follows the hold rules of the review itself: a finding proven at the head that the base
 * passes is `no` at any severity, a CRITICAL or HIGH one proven at the head is `no` when the base fails it
 * too, and a finding of any severity whose check never answered is `could not verify`. A finding whose
 * check passed at the head on every run is refuted. MEDIUM and LOW findings proven at the head that are
 * not regressions are disclosed in the why and never decide the part (`lean-ready-facts.ts` counts them).
 */
import type { ReadyVerdict } from "./lean-direct-attempts.ts";
import type { DirectVerifyRecord } from "./lean-direct-fields.ts";
import type { GateReady, ReviewReady } from "./lean-ready-facts.ts";
import { compactPassedNothing } from "./lean-roster-no-pass.ts";
import type { LeanRun, Outcome } from "./lean/state.ts";
import { clipList, promptText } from "./lean/text-fence.ts";
import { redactSecrets } from "./secret-patterns.ts";

export type ReadyPartName = "finisher" | "tests" | "review" | "requirements" | "ci" | "paths";
export interface ReadyPart {
  part: ReadyPartName;
  state: ReadyVerdict;
  why: string;
}
export interface DirectReady {
  verdict: ReadyVerdict;
  /** Origin's head the verdict is about; `null` when none was published or read. */
  head: string | null;
  parts: ReadyPart[];
}

export interface DirectReadyFacts {
  head?: string;
  /** The branch the caller stacked the run on: a person merges a PR that is not into the mainline. */
  callerBase?: string;
  finisher?: { head?: string; ended?: boolean };
  gate?: DirectVerifyRecord;
  review?: ReviewReady;
  ci?: { head?: string; red?: string };
}

type Answer = Omit<ReadyPart, "part">;
const yes = (why: string): Answer => ({ state: "yes", why });
const no = (why: string): Answer => ({ state: "no", why });
const unverified = (why: string): Answer => ({ state: "could not verify", why });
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
  return yes(`${String(roster.total)} project tests ran, and none that passed at the base fails`);
}

function review(r: ReviewReady): Answer {
  const n = (count: number) => `${String(count)} finding(s)`;
  if (r.regressions !== 0)
    return no(`${n(r.regressions)} proven: the check passes at the base and fails`);
  if (r.holding !== 0)
    return no(
      `${n(r.holding)} of CRITICAL or HIGH severity proven at the head, where the base fails too`,
    );
  if (!r.complete) return unverified("the review did not finish");
  if (r.unjudged !== 0) return unverified(`${n(r.unjudged)} whose check never answered`);
  const minor = r.disclosed === 0 ? "" : `; ${n(r.disclosed)} of MEDIUM or LOW severity disclosed`;
  return yes(`the review finished, and no finding holds${minor}`);
}

function requirements(ready?: GateReady, r?: ReviewReady): Answer {
  if (r?.noCommand === true) return unverified("the ticket has no criterion with a command");
  if (ready?.ticket === undefined) return unverified("the ticket's commands did not all run");
  if (ready.ticket !== r?.ticket) return unverified("the ticket changed after its commands ran");
  if (ready.failed.length > 0) return no(`the command failed: ${names(ready.failed)}`);
  return ready.unproven.length > 0
    ? unverified(`no check ran and passed: ${names(ready.unproven)}`)
    : yes("the command of every criterion passed");
}

const ci = (red: string | undefined): Answer =>
  red === undefined ? yes("CI is green") : no(`CI is red: ${names([red])}`);

function paths(held: string[] | undefined, callerBase: string | undefined): Answer {
  if (callerBase !== undefined) return unverified("a person merges a PR not into the mainline");
  if (held === undefined) return unverified("the changed paths could not be read");
  return held.length > 0
    ? unverified(`a person merges a change to ${names(held)}`)
    : yes("no changed path needs a person");
}

export function directReady(f: DirectReadyFacts): DirectReady {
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
  const parts: ReadyPart[] = [
    { part: "finisher", ...at([f.finisher?.head], ended) },
    // A gate that read no head still says why.
    { part: "tests", ...at([tested ?? (gate && f.head)], () => tests(gate as DirectVerifyRecord)) },
    { part: "review", ...at([r?.head], () => review(r as ReviewReady)) },
    { part: "requirements", ...at([r?.head, tested], () => requirements(gate?.ready, r)) },
    { part: "ci", ...at([c?.head], () => ci(c?.red)) },
    { part: "paths", ...at([tested], () => paths(gate?.ready?.heldPaths, f.callerBase)) },
  ];
  const has = (state: ReadyVerdict) => parts.some((x) => x.state === state);
  const verdict = has("no") ? "no" : has("could not verify") ? "could not verify" : "yes";
  return { verdict, head: f.head ?? null, parts };
}

/**
 * The verdict of a direct run's record, in the run or from its saved file. `onOrigin`: origin's head as the
 * caller read it now; the handback's recorded one otherwise.
 */
export function directReadyOf(
  run: Pick<LeanRun, "steps" | "callerBase">,
  onOrigin?: string,
): DirectReady {
  // The newest step of a state speaks, and one that died says nothing. A repair visit is a newer `direct`,
  // and every fact is bound to its head, so an older review of an older head reads as another head.
  const of = (state: string, steps = run.steps): Outcome | undefined =>
    [...steps].reverse().find((s) => s.state === state)?.outcome;
  const [direct, review] = [of("direct"), of("review")?.readyFacts];
  // `ci` only after the newest `direct`: a restarted step makes an older CI answer stale.
  const ci = of("ci", run.steps.slice(run.steps.map((s) => s.state).lastIndexOf("direct") + 1));
  const ran = ci?.kind === "green" || (ci?.kind === "red" && ci.ciNotRun !== true);
  return directReady({
    head: of("publish")?.publishedHead && (onOrigin ?? of("handback")?.originHead),
    ...(run.callerBase === undefined ? {} : { callerBase: run.callerBase }),
    finisher: { head: direct?.directHead, ended: direct?.childEnded },
    gate: direct?.directVerify,
    review,
    // `ci` judges the head the review certified: it runs only over a certificate.
    ci: !ran ? {} : { head: review?.head, ...(ci?.kind === "red" ? { red: ci.reason ?? "" } : {}) },
  });
}

/** The verdict in plain words, then its parts. Each why can quote a test's name, so it stays in a code span. */
export const directReadyLines = ({ verdict, head, parts }: DirectReady): [string, ...string[]] => [
  `**Ready to merge: ${verdict}**, for commit ${head ?? "unknown"} (a report only)`,
  ...parts.map((r) => `- ${r.part}: ${r.state}, \`${r.why.replaceAll("`", "ˋ")}\``),
];
