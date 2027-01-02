import path from "node:path";
import { execWithSignal } from "../exec-cancel.ts";
import { idleCallerSuite } from "../lean-caller-verify.ts";
import { resetGateTree } from "../lean-direct-tree.ts";
import { testLocationOf } from "./config-test-location.ts";
import type { ProjectRosterRecord } from "./state-outcome-maps.ts";
import {
  PREEXISTING_NAMES_CAP,
  PREEXISTING_NAME_MAX_CHARS,
  ROSTER_FILES_CAP,
  ROSTER_NAMES_CAP,
  projectRosterProblem,
} from "./state-outcome-maps.ts";
import { runProjectSuiteAtBase } from "./verify-roster-base-run.ts";
import { listProjectTestFilesAtBase } from "./verify-roster-base.ts";
import { type SuiteRun, renderRosterCommand, runProjectSuite } from "./verify-roster-command.ts";
import { editedTestFiles, runEditedBaseVersions } from "./verify-roster-edited.ts";
import { baseFilesFor } from "./verify-roster-ids.ts";
import { fullTierSatisfiedBy } from "./verify-suite-command.ts";
import type { VerifyExec, VerifyRosterConfig } from "./verify-types.ts";

/** The three answers to "what did the project's suite do?". `none` is never read as a colour. */
export type ProjectRosterOutcome =
  | {
      status: "roster";
      record: ProjectRosterRecord;
      /** Tests that failed in the first head run and passed when the same head was run again. */
      unstable?: string;
      /** Complete shared failures when the capped record cannot represent them all. */
      preexisting?: string[];
    }
  | {
      status: "red";
      reason: string;
      record?: ProjectRosterRecord;
      /** Head failures the base has no result for: red, and not tests this run broke. */
      absent?: readonly string[];
      /** Complete shared failures when the capped record cannot represent them all. */
      preexisting?: string[];
    }
  | { status: "none"; reason: string };

/** Why a roster could not be built — prose for the hand-back, never a verdict. */
function none(reason: string): ProjectRosterOutcome {
  return { status: "none", reason };
}

/**
 * Seconds one roster leg took, to two decimals — the figure the gate records per leg. The clock is
 * the gate's, threaded from `directVerifyOutcome` (`ctx.now`), so a driven case's frozen clock
 * decides what a leg cost; the figure then says that a leg RAN under that clock, and a leg under a
 * running clock still says what it cost.
 */
function secondsOf(now: () => number, at: number): number {
  return Math.max(0, Math.round((now() - at) / 10) / 100);
}

/** What one roster leg cost, as the roster says it to the gate: the head run, the base run, and the
 *  edited files' base re-runs. A leg that never ran says nothing — silence is the absence of a figure,
 *  never a zero a reader could mistake for a run that took no time. */
export type RosterLegSeconds = { head?: number; base?: number; edited?: number };

/** The roster reports its own legs, because only it knows where its runs begin and end. */
export type RosterLegSink = (seconds: RosterLegSeconds) => void;

export async function buildProjectRoster(opts: {
  exec: VerifyExec;
  repoRoot: string;
  wt: string;
  baseSha: string;
  issue: number;
  timeoutMs: number;
  config: VerifyRosterConfig;
  /** The project's `verify.full` tier, verbatim, for {@link fullTierSatisfiedBy}. */
  fullTier?: string;
  /** Nobody confirmed the command (`config-detect.ts`): a base run counts only when a test passed in it. */
  unconfirmed?: boolean;
  /** Called with each project-suite leg's seconds as it ends, so the gate can record them apart. */
  legSeconds?: RosterLegSink;
  /** The gate's clock — the same one its wall is read on; {@link secondsOf}. Production passes the
   *  run's clock, which is also the seam a driven case freezes. Absent is the host's wall clock. */
  now?: () => number;
  /** The gate's time left, in ms, when the whole base suite is asked for (an excused failure). Absent is `timeoutMs`. */
  remainingMs?: () => number;
  /** Start the whole base suite beside the first head run, cancelling it if the head makes it unnecessary. */
  concurrentBaseHead?: boolean;
  /** A second head run that passed everything, standing in for the first, and what the first had failing. */
  rerun?: { head: SuiteRun; unstable: string };
}): Promise<ProjectRosterOutcome> {
  const { exec, repoRoot, wt, baseSha, timeoutMs, config } = opts;
  const loc = testLocationOf(config);
  if (loc === undefined)
    return none(
      "the project configured no verify.testDir (or verify.testDirs) + verify.testGlob pair, so the pre-existing test files this gate must run cannot be listed",
    );
  const listed = await listProjectTestFilesAtBase(exec, repoRoot, baseSha, loc);
  if ("reason" in listed) return none(listed.reason);
  const preexisting = listed.files;
  // An empty pre-existing set is `none` (the hand-back), never a roster whose totals would be
  // refused on load: a project that configures a test location with no tests in it has given the
  // gate nothing to judge, which is not the same as a suite that passed.
  if (preexisting.length === 0)
    return none(
      `the base commit carries no test file matching ${loc.testDirs.map((d) => path.join(d, loc.testGlob)).join(" or ")}, so there is no project suite for this gate to judge`,
    );

  const rendered = renderRosterCommand(config, wt);
  if ("reason" in rendered) return none(rendered.reason);

  const clock = opts.now ?? Date.now;
  const headAt = clock();
  const parallelBaseAt =
    opts.concurrentBaseHead === true && opts.rerun === undefined ? clock() : undefined;
  const runHead = (ms = timeoutMs): Promise<SuiteRun> =>
    runProjectSuite(exec, {
      cwd: wt,
      bin: rendered.bin,
      args: rendered.args,
      report: rendered.report,
      timeoutMs: ms,
      // Read from the WORKTREE: the probe tree is removed before the caller reads anything.
      reportCwd: wt,
    });
  const runAtBase = (files?: { files?: string[] }, ms = timeoutMs, executor = exec) =>
    runProjectSuiteAtBase({
      exec: executor,
      repoRoot,
      baseSha,
      issue: opts.issue,
      timeoutMs: ms,
      command: rendered,
      headTree: wt,
      ...files,
    });
  let headMs = 0;
  let headEnded = headAt;
  const headPromise = Promise.resolve(opts.rerun?.head ?? runHead()).then((head) => {
    headEnded = clock();
    headMs = headEnded - headAt;
    return head;
  });
  const speculativeBaseController =
    parallelBaseAt === undefined ? undefined : new AbortController();
  const parallelBasePromise =
    speculativeBaseController === undefined
      ? undefined
      : runAtBase(undefined, timeoutMs, execWithSignal(exec, speculativeBaseController.signal));
  const baseResultPromise =
    parallelBasePromise === undefined
      ? Promise.resolve({ status: "fulfilled", value: undefined } as const)
      : parallelBasePromise.then(
          (value) => ({ status: "fulfilled", value }) as const,
          (reason) => ({ status: "rejected", reason }) as const,
        );
  const headResult = await headPromise.then(
    (value) => ({ status: "fulfilled", value }) as const,
    (reason) => ({ status: "rejected", reason }) as const,
  );
  // Wait for an already-started leg before teardown when the head itself cannot be judged.
  if (headResult.status === "rejected") {
    await baseResultPromise;
    throw headResult.reason;
  }
  const head = headResult.value;
  if (opts.rerun === undefined) opts.legSeconds?.({ head: secondsOf(() => headEnded, headAt) });
  if (!head.ran) {
    await baseResultPromise;
    return none(`at head: ${head.reason}`);
  }
  // Deduped ONCE, so the two red arms below and the roster's own `failed` list cannot disagree.
  const headFailed = uniqueNames(head.failed);

  // THE BASE-LEG SKIP. Both red arms range over `head.failed` — `newlyFailing` ∩ what the base
  // passed, `unexplained` what the base never named — so an accepted head run that failed nothing
  // leaves a base run nothing to decide, and the suite would be paid for twice for two empty sets.
  // The condition is the ACCEPTED run, not a quiet report: a run that handed back still hands back.
  // At the names cap the base cannot excuse the failures either: skipping it avoids a whole-suite
  // checkout and run whose answer cannot cover the head.
  const headGreen = headFailed.length === 0;
  const capSkip = !headGreen && headFailed.length >= ROSTER_NAMES_CAP;
  const skipBase = headGreen || capSkip;
  // THE BASE-LEG NARROWING. Both red arms range over the head's own failing tests, so a derived pytest is
  // run over their files alone. A command nobody confirmed also gets a file that passed at the head: a
  // test passing in the base run is the evidence that the command works there.
  const ask = skipBase
    ? { files: [] }
    : await baseFilesFor({
        exec,
        repoRoot,
        wt,
        baseSha,
        config,
        failed: headFailed,
        passed: opts.unconfirmed === true ? head.passed : [],
      });
  if ("reason" in ask) {
    speculativeBaseController?.abort();
    await baseResultPromise;
    return none(ask.reason);
  }
  const baseAt = clock();
  // A speculative base is used only when the head actually needs a base answer. In particular, a
  // green or capped head keeps the established skip decision even if that speculative leg rejects.
  const baseNeeded = !skipBase && ask.files?.length !== 0;
  // A green or unnecessary head cancels the speculative leg; a red head keeps it running beside
  // the head until its result is needed. Both are settled before any tree is torn down.
  if (skipBase || !baseNeeded) speculativeBaseController?.abort();
  const baseResult = await baseResultPromise;
  const parallelBase = baseResult.status === "fulfilled" ? baseResult.value : undefined;
  if (baseNeeded && baseResult.status === "rejected" && ask.files === undefined)
    throw baseResult.reason;
  const parallelBaseUsed = baseNeeded && parallelBase?.ran === true ? parallelBase : undefined;
  const keepFailedWholeBase =
    baseNeeded && parallelBase !== undefined && !parallelBase.ran && ask.files === undefined;
  // No file to run: no head failure, a cap skip, or only failures in files the base does not have.
  const runBase = parallelBaseUsed !== undefined || baseNeeded;
  let base: SuiteRun =
    parallelBaseUsed ??
    (!runBase
      ? { ran: true, passed: [], failed: [] }
      : keepFailedWholeBase
        ? parallelBase
        : await runAtBase(ask));
  // A narrowed base run can lose state another file sets up, so a head failure it shows failing there is
  // not excused by it: the whole base suite answers before the failure is charged to the base.
  // Both sides are whole names here: a name is cut only for the record.
  const shared =
    runBase && ask.files !== undefined
      ? headFailed.filter((n) => base.ran && base.failed.includes(n))
      : [];
  if (shared.length > 0 && parallelBaseUsed === undefined) {
    // The whole base suite takes the time the gate has left. With none left the failure is not excused.
    // Capped by the per-run timeout every run has: an unbounded gate clock must not make the run unbounded.
    const ms = Math.floor(Math.min(timeoutMs, opts.remainingMs?.() ?? timeoutMs));
    if (ms < 1)
      return none(
        `the narrowed base run fails ${clip(shared)} too, and no time is left for the whole base suite that would judge it`,
      );
    base = await runAtBase(undefined, ms);
  }
  // The base named every test only when the whole suite ran.
  const wholeBase =
    runBase && (parallelBaseUsed !== undefined || ask.files === undefined || shared.length > 0);
  if (parallelBaseAt !== undefined && parallelBaseUsed !== undefined)
    opts.legSeconds?.({ base: secondsOf(clock, parallelBaseAt) });
  else if (runBase) opts.legSeconds?.({ base: secondsOf(clock, baseAt) });
  if (!base.ran) return none(`at the base commit: ${base.reason}`);
  if (opts.unconfirmed === true && !skipBase && base.passed.length === 0)
    return none(
      "no test passed at the base commit, and nobody confirmed the command: it may not be able to run here",
    );

  // A speculative base is cancelled when the head makes it unnecessary; only a base run that
  // actually answered the head contributes to the record.
  const recordedBase = base;
  const recordedBaseFailed = recordedBase.ran
    ? recordNames(recordedBase.failed).slice(0, ROSTER_NAMES_CAP)
    : [];
  const recordedBaseTotal = recordedBase.ran
    ? recordedBase.passed.length + recordedBase.failed.length
    : 0;
  const baseSkipped = recordedBaseTotal === 0;

  // What the suite did on both sides, recorded BEFORE the red arms: a roster red carries it, so the
  // tests that turned the run red are a record a host reads rather than the absence of a roster.
  const recordedFiles = preexisting.slice(0, ROSTER_FILES_CAP);
  const observed: ProjectRosterRecord = {
    baseSha,
    files: recordedFiles,
    passed: recordNames(head.passed).slice(0, ROSTER_NAMES_CAP),
    failed: recordNames(headFailed).slice(0, ROSTER_NAMES_CAP),
    baseFailed: recordedBaseFailed,
    total: head.passed.length + head.failed.length,
    baseTotal: recordedBaseTotal,
    // Carried only when the cap actually cut the list: a record naming every file has none to disclose.
    ...(preexisting.length > recordedFiles.length ? { fileCount: preexisting.length } : {}),
    ...(baseSkipped ? { baseSkipped: true } : {}),
    headExit: head.exitCode,
    // The head run covered the project's `verify.full` tier AND exited 0: a tier is judged by its exit,
    // and an accepted report can name no failure beside a non-zero one (a coverage floor).
    ...(head.exitCode === 0 && fullTierSatisfiedBy(opts.fullTier, rendered, head, wt)
      ? { fullSatisfied: true }
      : {}),
  };
  const redWith = (
    reason: string,
    absent: readonly string[],
    record: ProjectRosterRecord = observed,
  ): ProjectRosterOutcome => {
    const disclosure = sharedDisclosure(record);
    return {
      status: "red",
      reason,
      absent,
      ...(disclosure === undefined ? {} : { preexisting: disclosure }),
      ...(projectRosterProblem(record) === undefined ? { record } : {}),
    };
  };
  const unexplainedReason = (names: readonly string[]): string =>
    `project tests fail that the base run never ran: ${clip(names)} — they are new, or could not be collected at ${baseSha.slice(0, 12)}, so this run did not break them, but its head fails them`;

  // The base roster is the record of what was already broken. Anything failing at head that the
  // base shows PASSING is this run's regression, and the roster — not the line comparison — is
  // the arbiter.
  const basePassed = new Set(uniqueNames(base.passed));
  const baseFailed = new Set(uniqueNames(base.failed));
  // A module that cannot be imported is reported by its own name alone, in place of its tests.
  const passedAtBase = (name: string): boolean =>
    basePassed.has(name) ||
    (!baseFailed.has(name) &&
      !name.includes("::") &&
      base.passed.some((p) => p.startsWith(`${name}::`) || p.startsWith(`${name}.`)));
  const newlyFailing = headFailed.filter(passedAtBase);
  // Failing on BOTH sides is the mainline's own and is not charged. A name the base has no result for is
  // a new test, or one the base could not collect: the head ships it failing, and did not break it.
  const absent = headFailed.filter((name) => !passedAtBase(name) && !baseFailed.has(name));
  const completeShared = headFailed.filter((name) => baseFailed.has(name));
  const sharedDisclosure = (record: ProjectRosterRecord): string[] | undefined => {
    // A speculative base did not decide a green/capped head, so it cannot disclose shared failures.
    if (skipBase) return undefined;
    const recordedShared = record.failed.filter((name) => record.baseFailed.includes(name));
    const same =
      completeShared.length === recordedShared.length &&
      completeShared.every((name, i) => name === recordedShared[i]);
    return same ? undefined : completeShared;
  };
  if (!capSkip && newlyFailing.length > 0) {
    // A test this run broke fails again on the same bytes; one that a loaded host upset does not. So the
    // red has to repeat: only a second head run that passes every test of the first takes its place.
    const room = Math.floor(opts.remainingMs?.() ?? timeoutMs);
    if (opts.rerun === undefined && absent.length === 0 && room > 2 * headMs) {
      const againAt = clock();
      // What the first run left in the tree must not be what makes the second one pass.
      await resetGateTree(exec, wt, "HEAD");
      const again = await runHead(Math.min(timeoutMs, room));
      const passedAgain = new Set(again.ran ? again.passed : []);
      opts.legSeconds?.({ head: secondsOf(clock, againAt - headMs) });
      if (
        again.ran &&
        again.exitCode === 0 &&
        again.failed.length === 0 &&
        [...headFailed, ...head.passed].every((name) => passedAgain.has(name))
      )
        return buildProjectRoster({ ...opts, rerun: { head: again, unstable: clip(headFailed) } });
    }
    return redWith(newlyFailingReason(newlyFailing, baseSha), absent);
  }
  if (!capSkip && absent.length > 0) return redWith(unexplainedReason(absent), absent);
  // A cap-skipped roster still owes the edited-file leg: its base versions are independent of the
  // skipped suite. Defer the red until that leg has run, then carry its record as well.
  const capReason = capSkip
    ? `${unexplainedReason(absent)} ${
        baseSkipped
          ? "base skipped: head failures reach the names cap"
          : "the speculative base run was not needed because head failures reach the names cap"
      }`
    : undefined;
  // A test that passed at the base and neither passes nor fails at the head was skipped, deleted or not
  // collected there, so nothing judged the head on it. Only a base run that named every test can say so: a
  // narrowed one names only the failing ids, and a base that was skipped names nothing.
  if (wholeBase && base.ran) {
    const headSeen = new Set([...head.passed, ...head.failed]);
    const vanished = uniqueNames(base.passed).filter((name) => !headSeen.has(name));
    if (vanished.length > 0)
      return none(
        `project tests that passed at the base are not run at the head (skipped, deleted or not collected): ${clip(vanished)} — nothing judged the head on them`,
      );
  }

  const idle = idleCallerSuite(config, head.passed);
  if (idle !== undefined) return none(idle);
  const edited = await editedTestFiles(exec, wt, baseSha, preexisting);
  if (edited === undefined)
    return none("could not tell which pre-existing test files this run edited");
  if (config.test === undefined && edited.length > 0)
    return none(
      "this run edited pre-existing test files and no verify.test runner template is configured, so their base versions cannot be run",
    );

  const editedAt = clock();
  const baseVersions = await runEditedBaseVersions({
    exec,
    repoRoot,
    wt,
    baseSha,
    template: config.test ?? "",
    timeoutMs,
    edited,
  });
  // The figure is said whether or not anything was re-run: an unedited run paid nothing, and a leg
  // that took no time is a different fact from a leg that was never asked.
  opts.legSeconds?.({ edited: secondsOf(clock, editedAt) });
  // The cap red is already a judgement; an infrastructure failure in the independent edited leg
  // must not erase it (the edited leg still had its own run and timing).
  if (!baseVersions.ok)
    return capReason === undefined ? none(baseVersions.reason) : redWith(capReason, absent);
  // A failing base version of a WEAKENED test is not builder-fixable — no build round makes the old
  // expectation pass — so it is RECORDED for review to accept or withhold, and land refuses it
  // unaccepted. Other edited tests remain in editedFiles even when their base version is red. A list
  // past the cap is a hand-back: land could not tell an accepted list from a cut one.
  const red = baseVersions.redFiles;
  if (red.length > PREEXISTING_NAMES_CAP)
    return none(
      `the base versions of ${String(red.length)} weakened edited test files fail against the head code, more than the ${String(PREEXISTING_NAMES_CAP)} a review may accept: ${clip(red)}`,
    );

  const roster: ProjectRosterRecord = {
    ...observed,
    // Every edited file not classified as weakened and red belongs here; baseVersionRed is the
    // second list, what land needs the newest review to accept.
    ...(baseVersions.editedFiles.length === 0
      ? {}
      : { editedFiles: baseVersions.editedFiles.slice(0, ROSTER_NAMES_CAP) }),
    ...(red.length === 0 ? {} : { baseVersionRed: red }),
  };
  // The step log's reader is the last word on what a durable roster may assert; asking it here
  // turns a would-be-unloadable record into a hand-back an operator can read.
  if (projectRosterProblem(roster) !== undefined)
    return none("the roster this run built is not a record the step log would accept");
  if (capReason !== undefined) return redWith(capReason, absent, roster);
  const unstable = opts.rerun?.unstable;
  const disclosure = sharedDisclosure(roster);
  return {
    status: "roster",
    record: roster,
    ...(disclosure === undefined ? {} : { preexisting: disclosure }),
    ...(unstable === undefined ? {} : { unstable }),
  };
}

/**
 * Why a roster red: the tests that were green at the base and fail now, named.
 *
 * One sentence for one verdict, written once: the roster's own comparison and the tier arm that ranks
 * with it must be able to say the same thing about the same names, and two copies of the wording are two
 * chances to say it differently.
 */
function newlyFailingReason(names: readonly string[], baseSha: string): string {
  return `project tests that passed at the base commit now fail: ${clip(names)} — these were green at ${baseSha.slice(0, 12)}, so this run broke them`;
}

/** Order-preserving dedupe of non-blank whole names; stream order is what an operator re-running the suite sees. */
function uniqueNames(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of names) {
    if (name.trim() === "" || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

/** The names as the record holds them: cut to its bound, after every comparison has read them whole. */
function recordNames(names: readonly string[]): string[] {
  return uniqueNames(names.map((name) => name.slice(0, PREEXISTING_NAME_MAX_CHARS)));
}

/** A short list for a reason line; the record carries the full capped sets. */
function clip(names: readonly string[]): string {
  const shown = names.slice(0, 10);
  const rest = names.length - shown.length;
  return `${shown.join(", ")}${rest > 0 ? ` (+${String(rest)} more)` : ""}`;
}
