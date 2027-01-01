import { existsSync } from "node:fs";
import path from "node:path";
import { idleCallerSuite } from "../lean-caller-verify.ts";
import { resetGateTree } from "../lean-direct-tree.ts";
import { runHookProvisioning } from "../lean-project-provision.ts";
import { verifyHostEnv } from "../work-driver-verify-cmd.ts";
import { WORKTREE_SETUP_HOOK, linkShareableDeps } from "../worktree-provision.ts";
import { testLocationOf } from "./config-test-location.ts";
import { leanRosterBaseSetupEnabled } from "./roster-base-setup-switch.ts";
import { NO_HOOKS } from "./specify-reset.ts";
import type { ProjectRosterRecord } from "./state-outcome-maps.ts";
import {
  PREEXISTING_NAMES_CAP,
  PREEXISTING_NAME_MAX_CHARS,
  ROSTER_FILES_CAP,
  ROSTER_NAMES_CAP,
  projectRosterProblem,
} from "./state-outcome-maps.ts";
import { probeWorktreePath } from "./verify-baseline.ts";
import { listProjectTestFilesAtBase, undeliveredDeps } from "./verify-roster-base.ts";
import {
  type SuiteRun,
  renderRosterCommand,
  retargetRosterCommand,
  runProjectSuite,
} from "./verify-roster-command.ts";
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
 * The project suite at the base commit, in a throwaway checkout.
 *
 * The tree is at `probeWorktreePath`, under the repo's `.worktrees/`. A project with a
 * `.pi/worktree-setup` gets it run there, as its own worktree did: a base missing what the hook
 * generates fails the tests that need it, and a head failure on them would then be excused. Without
 * one, dependencies are symlinked (`linkShareableDeps`). The report is read BEFORE the `finally`
 * removes the tree: a roster re-read after teardown is a roster read from nothing.
 */
async function runProjectSuiteAtBase(opts: {
  exec: VerifyExec;
  repoRoot: string;
  baseSha: string;
  issue: number;
  timeoutMs: number;
  command: { bin: string; args: string[]; report: string };
  headTree: string;
  /** The test files to run (`verify-roster-ids.ts`); absent is the whole suite. */
  files?: readonly string[];
}): Promise<SuiteRun> {
  const { exec, repoRoot, baseSha, timeoutMs } = opts;
  const abs = probeWorktreePath(repoRoot, opts.issue, "roster");
  const run = retargetRosterCommand(opts.command, opts.headTree, abs, opts.files);
  const hostEnv = verifyHostEnv();
  const remove = () =>
    exec("git", {
      argv: [...NO_HOOKS, "worktree", "remove", "--force", abs],
      cwd: repoRoot,
      timeout: 60_000,
      maxBuffer: 256 * 1024,
      env: hostEnv,
    }).catch(() => undefined);
  // A registration a killed run left behind makes the next `worktree add` at this path refuse.
  await remove();
  try {
    try {
      await exec("git", {
        argv: [...NO_HOOKS, "worktree", "add", "--detach", abs, baseSha],
        cwd: repoRoot,
        timeout: 120_000,
        maxBuffer: 1024 * 1024,
        env: hostEnv,
      });
    } catch (err) {
      return {
        ran: false,
        reason: `the base commit ${baseSha.slice(0, 12)} could not be checked out: ${(err as Error)?.message ?? String(err)}`,
      };
    }
    // A configured template with no `{report}` reports to a path this gate cannot predict; reading
    // the head tree's report as the base's is the one reading that would grade a green on bytes
    // from the wrong tree, so the base run is not run at all.
    if (run.bin === "")
      return {
        ran: false,
        reason:
          "the roster command writes no report the base run can be asked for, so the base run's per-test verdicts cannot be read",
      };
    // A base run is only evidence about the project's suite if the suite could actually run, so the
    // dependencies are verified HERE — before the command is asked, and after provisioning has had its
    // turn. `linkShareableDeps` never throws and reports no problem for the shape that matters: it
    // checks a candidate at its SOURCE, so a checkout whose dependency tree never landed is recorded as
    // a success. A base that cannot import its own suite fails every test, and a head failure naming the
    // same tests is then excused as "already failing at base" — a green graded on a run nobody watched.
    // So the checkout is asked directly, in its own cwd, before it is believed: every dependency the
    // repo carries at its root or in a package dir must be a directory here. A project with nothing to
    // link has no expected locations, no problem, and is not this refusal.
    const hook = path.join(repoRoot, WORKTREE_SETUP_HOOK);
    const viaHook = leanRosterBaseSetupEnabled() && existsSync(hook);
    const provisioned = await (viaHook
      ? runHookProvisioning(exec, repoRoot, abs, hook)
      : linkShareableDeps(exec, repoRoot, abs)
    ).catch(
      (err: unknown) =>
        ({
          problem: `the provisioner itself failed: ${(err as Error)?.message ?? String(err)}`,
        }) as const,
    );
    // On the hook path only the hook's own failure refuses: its other problems are judged against
    // repoRoot (a hook that installs from scratch has no source there), which the run's own worktree
    // only traces, and `undeliveredDeps` below asks what this checkout actually received.
    const problem = viaHook && !("hookFailed" in provisioned) ? undefined : provisioned.problem;
    const undelivered = await undeliveredDeps(exec, repoRoot, baseSha, abs);
    if (undelivered === undefined)
      return {
        ran: false,
        reason: `the base commit's dependency listing could not be read at ${baseSha.slice(0, 12)}, so no base run may excuse a head failure`,
      };
    if (problem !== undefined || undelivered.length > 0)
      return {
        ran: false,
        reason: `the base checkout ${abs} never received the project's dependencies (${
          problem ?? `never arrived: ${clip(undelivered)}`
        }), so its suite could not have run and no head failure may be excused against it`,
      };
    return await runProjectSuite(exec, { cwd: abs, ...run, timeoutMs, reportCwd: abs });
  } finally {
    await remove();
  }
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
  const head = opts.rerun?.head ?? (await runHead());
  const headMs = clock() - headAt;
  if (opts.rerun === undefined) opts.legSeconds?.({ head: secondsOf(clock, headAt) });
  if (!head.ran) return none(`at head: ${head.reason}`);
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
  if ("reason" in ask) return none(ask.reason);
  const baseAt = clock();
  // No file to run: no head failure, a cap skip, or only failures in files the base does not have.
  const runBase = ask.files?.length !== 0;
  const runAtBase = (files?: { files?: string[] }, ms = timeoutMs) =>
    runProjectSuiteAtBase({
      exec,
      repoRoot,
      baseSha,
      issue: opts.issue,
      timeoutMs: ms,
      command: rendered,
      headTree: wt,
      ...files,
    });
  let base: SuiteRun = !runBase ? { ran: true, passed: [], failed: [] } : await runAtBase(ask);
  // A narrowed base run can lose state another file sets up, so a head failure it shows failing there is
  // not excused by it: the whole base suite answers before the failure is charged to the base.
  // Both sides are whole names here: a name is cut only for the record.
  const shared =
    runBase && ask.files !== undefined
      ? headFailed.filter((n) => base.ran && base.failed.includes(n))
      : [];
  if (shared.length > 0) {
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
  const wholeBase = runBase && (ask.files === undefined || shared.length > 0);
  if (runBase) opts.legSeconds?.({ base: secondsOf(clock, baseAt) });
  if (!base.ran) return none(`at the base commit: ${base.reason}`);
  if (opts.unconfirmed === true && !skipBase && base.passed.length === 0)
    return none(
      "no test passed at the base commit, and nobody confirmed the command: it may not be able to run here",
    );

  // What the suite did on both sides, recorded BEFORE the red arms: a roster red carries it, so the
  // tests that turned the run red are a record a host reads rather than the absence of a roster.
  const recordedFiles = preexisting.slice(0, ROSTER_FILES_CAP);
  const observed: ProjectRosterRecord = {
    baseSha,
    files: recordedFiles,
    passed: recordNames(head.passed).slice(0, ROSTER_NAMES_CAP),
    failed: recordNames(headFailed).slice(0, ROSTER_NAMES_CAP),
    baseFailed: recordNames(base.failed).slice(0, ROSTER_NAMES_CAP),
    total: head.passed.length + head.failed.length,
    baseTotal: base.passed.length + base.failed.length,
    // Carried only when the cap actually cut the list: a record naming every file has none to disclose.
    ...(preexisting.length > recordedFiles.length ? { fileCount: preexisting.length } : {}),
    ...(skipBase ? { baseSkipped: true } : {}),
    headExit: head.exitCode,
    // The head run covered the project's `verify.full` tier AND exited 0: a tier is judged by its exit,
    // and an accepted report can name no failure beside a non-zero one (a coverage floor).
    ...(head.exitCode === 0 && fullTierSatisfiedBy(opts.fullTier, rendered, head, wt)
      ? { fullSatisfied: true }
      : {}),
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
    const recordedShared = record.failed.filter((name) => record.baseFailed.includes(name));
    const same =
      completeShared.length === recordedShared.length &&
      completeShared.every((name, i) => name === recordedShared[i]);
    // The record caps each side independently; preserve the complete set only when that cut
    // would otherwise hide or fold a shared failure in the direct gate's disclosure.
    return same ? undefined : completeShared;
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
    ? `${unexplainedReason(absent)} base skipped: head failures reach the names cap`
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
