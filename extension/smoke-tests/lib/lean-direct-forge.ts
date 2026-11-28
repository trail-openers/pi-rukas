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
import type { DispatchResult } from "../../src/types.ts";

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
function pullRow(draft: boolean, prUrl: string, issue: number): Record<string, unknown> {
  return {
    number: 9,
    title: "the retry helper gives up too early",
    body: "",
    state: "OPEN",
    url: prUrl,
    headRefName: `lean/issue-${String(issue)}`,
    baseRefName: "main",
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
): () => Promise<Record<string, unknown>> {
  // `prList` is the seam the step's whole reuse decision turns on, so it gets the field-by-field
  // shape `publish` reads (`headRefName` against the branch, `url` for the unsettled-row check,
  // `isDraft` for the claim) rather than the shorthand the other reads tolerate.
  const listed = (): Record<string, unknown> => ({
    number: 9,
    title: "the retry helper gives up too early",
    body: "",
    state: "OPEN",
    url: prUrl,
    headRefName: `lean/issue-${String(issue)}`,
    baseRefName: "main",
    author: undefined,
    mergeable: null,
    mergeStateStatus: null,
    isDraft: true,
    labels: [],
    createdAt: undefined,
    updatedAt: undefined,
  });
  // One row, handed to every read. `headRefName` is the field the step's reuse decision turns on
  // (its own branch or somebody else's), `isDraft` the claim it publishes, `url` the field its
  // unsettled-row check reads — so one shape, shared, cannot drift between the two arms.
  const row = () => pullRow(true, prUrl, issue);
  return async () => ({
    issueView: async () => ({
      number: issue,
      title: "the retry helper gives up too early",
      body: issueBody,
      state: "OPEN" as const,
      url: "https://forge.invalid/o/r/issues/9",
      labels: [],
    }),
    // The filters `publish` passes (`{ state, sourceBranch }`, `{ number }`) are ignored on purpose:
    // one run, one branch, one issue, so the answer is the same either way. A NON-empty list is the
    // load-bearing part — it puts the step on the REUSE arm, which asserts the row's `headRefName`
    // against the run's branch. A `[]` here would send it down the create arm and `created` would be
    // the assertion the case never meant to make.
    prList: async (_filter?: Record<string, unknown>) => [row()],
    prView: async (_filter?: Record<string, unknown>) => row(),
    prDraft: async (_filter?: Record<string, unknown>) => {},
    prCreate: async (title: string, head: string, body: string) => {
      created.push({ title, head, body });
      return row();
    },
  });
}

/** A project command asked inside the base probe's own throwaway checkout. */
function isBaseProbeCall(o: Record<string, unknown> | undefined): boolean {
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
      : isBaseProbeCall(o)
        ? Promise.resolve({ stdout: "the base tier is green\n" })
        : inner(cmd, o)) as unknown as E;
}

/** A dispatch result the step's readers accept: ok, no kill, no error stop, one turn of work. */
export function childResult(): DispatchResult {
  return {
    role: "developer",
    ok: true,
    text: "implemented",
    toolUses: [{ name: "edit" }],
    turns: 2,
  } as unknown as DispatchResult;
}

/** The arms a case hands the step: no levers, and the ceiling the case named (if any) fires. */
export function caseArms(
  fired:
    | { limit: "minutes" | "turns" | "tokens" | "stall"; value: number; used: number }
    | undefined,
) {
  return (): never => ({ opts: {}, fired: () => fired }) as never;
}
