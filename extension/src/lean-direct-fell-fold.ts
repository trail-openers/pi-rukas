import { execWithSignal } from "./exec-cancel.ts";
import { buildDirectFellCause } from "./lean-direct-fell-cause.ts";
import type { DirectFellCause } from "./lean-direct-fell-cause.ts";
import { normaliseDirectBuild } from "./lean-direct-fold.ts";
/**
 * lean-direct-fell-fold — the step's own fold, and the cause a fall-through records from it.
 *
 * `runDirectAttempt` (`lean-direct-step.ts`) folds the child's tree through
 * `normaliseDirectBuild`; this owns the fold call and the one piece of judgement the fold leaves
 * behind on the record: WHICH fold arm dropped the work. A fold that accounted for the tree and
 * kept no file names what its reset took back; a fold that refused to account for the tree
 * carries its refusal. Every other fall-through arm (purse, config, an empty answer that reverted
 * nothing) has no report to record and keeps its reason alone.
 */
import type { NormaliseReport } from "./lean/build-types.ts";
import { resetWorktreeToBase } from "./lean/specify-reset.ts";
import { trace } from "./trace.ts";

export type { DirectFellCause } from "./lean-direct-fell-cause.ts";

/** What one fold of the step produced: the report, or `undefined` when the tree refused it. */
export interface DirectFoldOutcome {
  report: NormaliseReport | undefined;
  /** The fold arm's cause, set only when a fold arm is why the attempt fell through — the purse and
   *  config arms never reach a fold, and an empty tree that reverted nothing says no more than the
   *  step's reason already does. */
  fellCause?: DirectFellCause;
  /** The protected paths this fold took back (#3269), from its report or, when the fold refused
   *  after its reset, from the refusal itself. */
  protectedReverted?: string[];
}

/** A fold that refused to account for the tree: its message, and what the refusal still knew. */
interface Refused {
  refused: string;
  fellCause?: DirectFellCause;
  protectedReverted?: string[];
}

/**
 * The step's own fold, reused for the fix round: the same protected globs and the same reset when
 * the tree cannot be accounted for. A round's bytes are committed by THIS step and
 * never pushed — publish remains the first push of the branch, which is what lets the round run before
 * publish on an unpushed head.
 */
export async function directFold(opts: {
  exec: Parameters<typeof normaliseDirectBuild>[0]["exec"];
  wt: string;
  repoRoot: string;
  /** The DERIVED branch, never the raw record field. See `DirectCtx.run`. */
  branch: string;
  at: string;
  attempt: number;
  issue: number;
  issueTitle?: string;
  verify: Parameters<typeof normaliseDirectBuild>[0]["verify"];
  protectedPaths?: readonly string[];
  /** The changed-path count of the child's work, read while the tree still held it; -1
   *  (unreadable) says nothing and records nothing. */
  nonTestFilesChanged: number;
  /** Record this fold's outcome as the fall-through cause — only the attempt's own fold, never a
   *  fix round's, whose refusal leaves a delivered head standing. The arm itself is NOT taken from
   *  here: the fold's outcome decides it (`kept-nothing` when the report kept nothing, `threw` when
   *  the fold refused to account for the tree). */
  recordCause?: boolean;
  /** The run's kill signal; an aborted fold must not reset or commit. */
  signal?: AbortSignal;
}): Promise<DirectFoldOutcome> {
  const { recordCause, nonTestFilesChanged } = opts;
  const killed = (): boolean => opts.signal?.aborted === true;
  if (killed()) return { report: undefined };
  const exec = execWithSignal(opts.exec, opts.signal);
  const report = await normaliseDirectBuild({
    exec: opts.exec,
    wt: opts.wt,
    repoRoot: opts.repoRoot,
    branch: opts.branch,
    headBefore: opts.at,
    attempt: opts.attempt,
    issue: opts.issue,
    ...(opts.issueTitle === undefined ? {} : { issueTitle: opts.issueTitle }),
    verify: opts.verify,
    ...(opts.protectedPaths === undefined ? {} : { protected: opts.protectedPaths }),
    ...(opts.signal === undefined ? {} : { signal: opts.signal }),
  }).catch(async (err: unknown): Promise<Refused> => {
    if (killed()) return { refused: (err as Error).message };
    trace(`lean/direct: the fold could not account for the tree (${(err as Error).message})`);
    // A refusal here would leave the child's own commits on the branch, and a later start refuses over work no
    // remote has.
    await resetWorktreeToBase(exec, opts.wt, opts.at, opts.branch).catch((e: unknown) => {
      trace(`lean/direct: the tree could not be put back (${(e as Error).message})`);
    });
    const taken = (err as { protectedReverted?: string[] }).protectedReverted;
    const protectedReverted = taken === undefined ? {} : { protectedReverted: taken };
    if (!recordCause) return { refused: (err as Error).message, ...protectedReverted };
    // A refusal is the `threw` arm: the fold's own outcome decides the arm, never the caller's label.
    return {
      refused: (err as Error).message,
      ...protectedReverted,
      fellCause: buildDirectFellCause({
        arm: "threw",
        nonTestFilesChanged: Math.max(0, nonTestFilesChanged),
        throwMessage: (err as Error).message,
      }),
    };
  });
  if (killed()) return { report: undefined };
  if (report === undefined) return { report: undefined };
  if ("refused" in report)
    return {
      report: undefined,
      ...(report.fellCause === undefined ? {} : { fellCause: report.fellCause }),
      ...(report.protectedReverted === undefined
        ? {}
        : { protectedReverted: report.protectedReverted }),
    };
  const taken =
    report.protectedReverted === undefined ? {} : { protectedReverted: report.protectedReverted };
  // The kept-nothing arm: the fold accounted for the tree and kept no file. It records even
  // when nothing was reverted — an empty fold says what it saw instead of saying nothing — unless this
  // fold's emptiness IS the step's own empty answer: a visit whose seats never said they worked and
  // whose changed-path reading came back unreadable says nothing the record could vouch for, and the
  // step's reason already is the whole cause there. The cause names only what the fold observed: a
  // reset leaves no trace in the bytes, so no cause here can ever name who moved the tree.
  if (
    recordCause &&
    report.files.length === 0 &&
    !(report.reverted.length === 0 && nonTestFilesChanged < 0)
  )
    return {
      report,
      ...taken,
      fellCause: buildDirectFellCause({
        arm: "kept-nothing",
        nonTestFilesChanged: Math.max(0, nonTestFilesChanged),
      }),
    };
  return { report, ...taken };
}
