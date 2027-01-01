/**
 * lib/lean-direct-forge — the two seams a #2676 visit needs the outside world for: the forge the
 * publish step opens PRs against, and the executor that lets a case decide whether a red project
 * tier is the mainline's or this run's.
 *
 * Both live apart from the driver so the driver stays a driver. The forge records instead of
 * answering: the delivered-head contract this issue is about is what `publish` CLAIMED (its draft
 * flag and its body), and a row reads that back rather than trusting a scripted outcome. The tier
 * seam is one question with one answer — was the tier green where the base was checked out — which
 * is what turns an excuse into a judgement.
 */
import type { NormalizedPullRequest } from "../../src/forge-types.ts";
import type { PublishForge } from "../../src/lean/publish-deps.ts";
import { collapseEvents } from "../../src/spawn-collapse-events.ts";
import type { DispatchResult } from "../../src/types.ts";
import { checkPublicText } from "./lean-publish-forge.ts";

/** One PR the publish step opened, with the body it was handed. */
export interface CreatedPull {
  title: string;
  head: string;
  body: string;
}

/**
 * The forge's own view of the pull request, in the shape `publish` reads: `headRefName` is the field
 * the step's reuse decision turns on (this run's branch or another's), `isDraft` the claim it
 * publishes, `url` the field its unsettled-row check reads. One shape, shared by every read, so the
 * list arm and the view arm cannot disagree about the PR they are describing.
 */
function pullRow(draft: boolean, prUrl: string, issue: number): NormalizedPullRequest {
  return {
    number: 9,
    title: "the retry helper gives up too early",
    body: "",
    state: "OPEN",
    url: prUrl,
    headRefName: `lean/issue-${String(issue)}`,
    baseRefName: "main",
    crossRepository: false,
    author: undefined,
    mergeable: null,
    mergeStateStatus: null,
    isDraft: draft,
    labels: [],
    createdAt: undefined,
    updatedAt: undefined,
  };
}

/**
 * The forge the publish step runs against: it records every PR it was asked to open (title, head,
 * body) and answers the reads `publish` makes to settle its own claim. Nothing here decides a
 * verdict — the case reads `created` and asserts against it.
 *
 * Every read takes the FILTER `publish` passes and applies none of it: the case drives one run, so
 * the branch and state the caller filtered on are already the ones this forge holds, and a filter
 * read here would decide what the run saw rather than answer it.
 */
export function recordingForge(
  created: CreatedPull[],
  prUrl: string,
  issue: number,
  issueBody: string,
  freshPr = false,
): () => Promise<PublishForge> {
  // One row, handed to every read — see `pullRow` for the fields each read turns on.
  const row = () => pullRow(true, prUrl, issue);
  return async () => ({
    issueView: async () => ({
      number: issue,
      title: "the retry helper gives up too early",
      body: issueBody,
      state: "OPEN",
      url: "https://forge.invalid/o/r/issues/9",
      author: undefined,
      labels: [],
      createdAt: undefined,
      updatedAt: undefined,
    }),
    // The filters `publish` passes (`{ state, sourceBranch }`, `{ number }`) are ignored on purpose:
    // one run, one branch, one issue, so the answer is the same either way. A NON-empty list is the
    // load-bearing part — it puts the step on the REUSE arm, which asserts the row's `headRefName`
    // against the run's branch. A `[]` here would send it down the create arm and `created` would be
    // the assertion the case never meant to make.
    prList: async () => (freshPr ? [] : [row()]),
    prView: async () => row(),
    prDraft: async () => {},
    checkPublicText,
    prCreate: async (title: string, head: string, body: string) => {
      created.push({ title, head, body });
      return row();
    },
  });
}

/** A project command asked inside the base probe's own throwaway checkout.
 *
 *  The tree's name alone does not tell the tier's probe checkout apart from the ROSTER's base checkout:
 *  both sit under `.worktrees/` ending `-base`, and only one of them is a tier probe the harness answers
 *  without running. A roster run is the only base call that carries an `argv` (its rendered report
 *  command), so a call with one goes through to the case's own executor. Without that, the wrapper
 *  swallows the roster's base run and no row can observe what the base's runner was asked for. */
function isBaseProbeCall(cmd: string, o: Record<string, unknown> | undefined): boolean {
  // Only the tier the probe runs is answered; every git call the probe itself makes (`worktree add`, the
  // dependency links, the teardown) goes to the case's executor. A git call swallowed here means the
  // throwaway checkout is never created, and the tier inside it is answered green where no child ran —
  // which reads to the gate exactly like a base that passed the tier.
  if (cmd === "git") return false;
  if ((o as { argv?: unknown })?.argv !== undefined) return false;
  return String((o as { cwd?: string })?.cwd ?? "").includes("-base");
}

/**
 * The gate's executor with one answer changed: a project command asked inside the base probe's own
 * throwaway checkout comes back GREEN, and every other call (including every git call, so the tree,
 * the head and the ownership checks stay the run's real ones) goes where the gate sent it.
 *
 * That single answer is what makes a red tier a JUDGEMENT rather than an excuse. The gate asks the
 * same tier at the base commit; if the base passes it and the head fails it, the run's own edit is
 * what broke it, and the gate records the tier's own words as the verdict — words that can run to
 * thousands of characters, which is exactly the record shape the reason cap exists to bound.
 */
export function gateExec<E>(telemetry: {
  exec: (cmd: string, o?: Record<string, unknown>) => Promise<unknown>;
}): E {
  const inner = telemetry.exec;
  return ((cmd: string, o?: Record<string, unknown>) =>
    cmd === "git"
      ? inner(cmd, o)
      : isBaseProbeCall(cmd, o)
        ? Promise.resolve({ stdout: "the base tier is green\n" })
        : inner(cmd, o)) as unknown as E;
}

/** A dispatch result the step's readers accept: ok, no kill, no error stop, one turn of work. A
 *  `fired` trio stamps the child with the ceiling that ended it — `killCause` is what the arms'
 *  `fired()` reads back, and `ok:false` is what the fold reads as "this child never answered". */
export function childResult(
  fired?: { limit: "minutes" | "turns" | "tokens" | "stall"; value: number; used: number },
): DispatchResult {
  return {
    role: "developer",
    ok: fired === undefined,
    text: "implemented",
    toolUses: [{ name: "edit" }],
    ms: 0,
    exitCode: fired === undefined ? 0 : null,
    ...(fired === undefined ? {} : { killCause: "child-bound" }),
  };
}

/** A one-turn reply as the REAL collapse reads it: a thinking block only, or a text answer. */
export function collapsedReply(kind: "thinking" | "text"): DispatchResult {
  const block =
    kind === "thinking"
      ? { type: "thinking", thinking: "considering the issue" }
      : { type: "text", text: "nothing to change" };
  const message = { role: "assistant", content: [block], stopReason: "stop" };
  return collapseEvents(
    { type: "agent_end", messages: [message] } as never,
    null,
    "developer",
    14_500,
    0,
    "",
  );
}

/** The arms a case hands the step: no levers, and the ceiling the case named. `fired()` reads the
 *  stop back off the RESULT the step got (`killCause` is what the production arms read too), so an
 *  answered child is not read as a ceiling — a constant here would make every child a stop. */
export function caseArms(
  fired:
    | { limit: "minutes" | "turns" | "tokens" | "stall"; value: number; used: number }
    | undefined,
) {
  return (): never =>
    ({
      opts: {},
      fired: (result: { killCause?: string }) =>
        fired !== undefined && result.killCause === "child-bound" ? fired : undefined,
    }) as never;
}
