/**
 * lean-direct-attempts-step — the `direct` step in the `attempts` mode: several blind sessions, a
 * cross-check of their tests, and one commit.
 *
 * Each session works in a scratch tree of its own at the run's base (`openScratch`: a local clone with
 * no remote), is given the ticket and nothing of the others, and is asked for the change and tests
 * for it. Then no model is asked anything: every attempt's test files are run with the project's
 * `verify.test` runner, in argv form, at the base, on the attempt's own change and on each other
 * attempt's non-test change (`runTestFile`), in a fresh scratch clone for every cell.
 * `lean-direct-attempts.ts` reads those runs for soundness, agreement and the pick.
 *
 * The pick's files, its tests included, are laid into the run's worktree and committed by the build
 * fold (`normaliseBuild`), so a protected path is reverted exactly as in every other fold; any path
 * the commit does not match is counted, because the cross-check then ran on other bytes than the commit.
 * The head's own gate is asked as the single-session step asks it.
 *
 * The sessions are not walled from each other's trees by more than their write fence and their
 * ignorance of the paths: this is a guardrail against a session copying, not a security boundary.
 */
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  ATTEMPT_COUNT,
  type AttemptRuns,
  type AttemptSplit,
  type AttemptsRecord,
  type Cell,
  judgeAttempts,
  recordPaths,
  recordWhy,
  runnableTest,
  splitChanged,
} from "./lean-direct-attempts.ts";
import { directSourceRoots, directTestFileProblem } from "./lean-direct-fold.ts";
import { directGateReserveMs } from "./lean-direct-gate-wall.ts";
import { closeScratch, openScratch } from "./lean-direct-proof-review-tree.ts";
import { usableRunner } from "./lean-direct-proof-runner.ts";
import {
  DIRECT_FELL_EMPTY,
  DIRECT_FELL_NO_HEAD,
  type DirectConfig,
  type DirectCtx,
  type DirectStepDeps,
  type DirectVerdict,
  directWriteFence,
} from "./lean-direct-step.ts";
import { type DirectVerify, directVerifyDeps, directVerifyOutcome } from "./lean-direct-verify.ts";
import { personMergedPaths } from "./lean-land-grant.ts";
import { entryAt } from "./lean/build-capture.ts";
import { changedSet, headSha } from "./lean/build-git.ts";
import { normaliseBuild } from "./lean/build-normalise.ts";
import { TEST_RUNNER_PLACEHOLDER } from "./lean/config.ts";
import { leanIssueSection } from "./lean/issue-prose.ts";
import { criteriaBlock } from "./lean/spec-blocks.ts";
import type { PiSpec } from "./lean/spec.ts";
import { runTestFile } from "./lean/specify-proof.ts";
import { type DispatchUsageRow, dispatchUsageRow } from "./lean/step-budget.ts";
import { trace } from "./trace.ts";

/** Why the step fell through when no attempt left a non-test change. */
export const ATTEMPTS_FELL_EMPTY = "no attempt left a change";

/** The brief of one attempt: the ticket, where it works, and that tests are part of the change. */
export function attemptPrompt(o: {
  issue: number;
  spec: PiSpec;
  worktree: string;
  testRunner?: string;
  issueBody?: string;
}): string {
  const issueSection = leanIssueSection(o.issueBody, undefined, o.spec.problem);
  return [
    `Issue #${String(o.issue)}.`,
    "",
    "## The problem",
    "",
    o.spec.problem,
    "",
    ...(issueSection === "" ? [] : [issueSection, ""]),
    "## The acceptance criteria",
    "",
    criteriaBlock(o.spec),
    "",
    "## What to do",
    "",
    `Your working directory \`${o.worktree}\` holds the code. Make the change the issue asks for, and add tests for it that fail without your change and pass with it, in the project's own test location and naming style.`,
    o.testRunner === undefined
      ? "Use whatever command runs this repository's tests."
      : `The project runs one test file with \`${o.testRunner}\` — the literal \`${TEST_RUNNER_PLACEHOLDER}\` is replaced by the file's path.`,
    "Leave your work in the working directory. Do not push, and do not open a pull request.",
  ].join("\n");
}

type SnapshotEntry = { bytes: Buffer; mode: number };
type AttemptSnapshot = Map<string, SnapshotEntry | null>;

/** One attempt after its session: its tree, its captured bytes, and what it changed there. */
interface Attempt extends AttemptSplit {
  n: number;
  dir: string;
  tokens: number;
  ran: boolean;
  snapshot: AttemptSnapshot;
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Capture the changed paths before another step can read or change the session's tree. */
function readSnapshot(dir: string, paths: readonly string[]): AttemptSnapshot | undefined {
  const out: AttemptSnapshot = new Map();
  try {
    for (const rel of paths) {
      const entry = entryAt(dir, rel);
      if (entry.kind === "other") return undefined;
      if (entry.kind === "absent") {
        out.set(rel, null);
        continue;
      }
      const abs = path.join(dir, rel);
      const st = lstatSync(abs);
      if (!st.isFile()) return undefined;
      out.set(rel, { bytes: readFileSync(abs), mode: st.mode });
    }
  } catch {
    return undefined;
  }
  return out;
}

/** Put captured `paths` in `dst`, or remove them where the snapshot says `null`. A path whose
 *  directory resolves outside `dst` (through a provisioned link) is left alone. */
function lay(
  snapshot: ReadonlyMap<string, SnapshotEntry | null>,
  dst: string,
  paths: readonly string[],
): void {
  const top = realpathSync(dst);
  for (const rel of paths) {
    const to = path.resolve(dst, rel);
    if (to === top || !to.startsWith(`${top}${path.sep}`) || !snapshot.has(rel)) continue;
    mkdirSync(path.dirname(to), { recursive: true });
    const dir = realpathSync(path.dirname(to));
    if (dir !== top && !dir.startsWith(`${top}${path.sep}`)) continue;
    rmSync(to, { recursive: true, force: true });
    const one = snapshot.get(rel);
    if (one === null || one === undefined) continue;
    writeFileSync(to, one.bytes);
    chmodSync(to, one.mode & 0o777);
  }
}

/** Paths whose committed presence, bytes or executable bit differ from the pick's snapshot. */
function differingPaths(
  wt: string,
  wanted: readonly string[],
  kept: readonly string[],
  snapshot: ReadonlyMap<string, SnapshotEntry | null>,
): string[] {
  const wantedSet = new Set(wanted);
  const keptSet = new Set(kept);
  const differs: string[] = [];
  for (const rel of new Set([...wanted, ...kept])) {
    let same = wantedSet.has(rel) && keptSet.has(rel) && snapshot.has(rel);
    const expected = snapshot.get(rel);
    if (same) {
      const actual = entryAt(wt, rel);
      if (expected === null) same = actual.kind === "absent";
      else if (expected === undefined || actual.kind !== "file") same = false;
      else {
        try {
          const abs = path.join(wt, rel);
          const st = lstatSync(abs);
          same =
            st.isFile() &&
            readFileSync(abs).equals(expected.bytes) &&
            (st.mode & 0o111) === (expected.mode & 0o111);
        } catch {
          same = false;
        }
      }
    }
    if (!same) differs.push(rel);
  }
  return differs;
}

/** Run the `attempts` mode's direct step. Called by `runDirectAttempt` once the purse and the config allow a child. */
export async function runAttempts(
  ctx: DirectCtx,
  deps: DirectStepDeps,
  o: { wt: string; headBefore: string; spec: PiSpec; cfg: DirectConfig },
): Promise<DirectVerdict> {
  const { wt, headBefore, cfg } = o;
  const base = ctx.run.baseSha;
  const tree = (name: string): string =>
    path.join(path.dirname(wt), `lean-${String(ctx.issue)}-${name}`);
  const numbers = Array.from({ length: ATTEMPT_COUNT }, (_, i) => i + 1);
  const cross = tree("cross");
  const rows: DispatchUsageRow[] = [];
  const fell = (reason: string, attempts?: AttemptsRecord): DirectVerdict => ({
    kind: "fell-through",
    reason,
    ...(rows.length === 0 ? {} : { dispatches: rows }),
    ...(attempts === undefined ? {} : { attempts }),
  });
  try {
    const roots = await directSourceRoots(deps.exec, wt, headBefore, cfg.verify);
    const runs = runnableTest(cfg.verify);
    // The sessions, in parallel. A session that could not be given a tree, or whose dispatch
    // rejected, is not an empty attempt: the record must say that it could not run.
    const attempts = await Promise.all(
      numbers.map(async (n): Promise<Attempt> => {
        const dir = tree(`attempt-${String(n)}`);
        const none: Attempt = {
          n,
          dir,
          tokens: 0,
          tests: [],
          other: [],
          run: [],
          ran: false,
          snapshot: new Map(),
        };
        let opened: boolean;
        try {
          opened = await openScratch(deps, ctx.repoRoot, dir, base);
        } catch (err) {
          trace(
            `lean/direct attempts: attempt ${String(n)} tree could not be made: ${errorMessage(err)}`,
          );
          return none;
        }
        if (!opened) return none;
        const fence = directWriteFence(dir, ctx.repoRoot, ctx.issue);
        const result = await deps
          .dispatch(
            {
              role: "developer",
              prompt: attemptPrompt({
                issue: ctx.issue,
                spec: o.spec,
                worktree: dir,
                ...(cfg.testRunner === undefined ? {} : { testRunner: cfg.testRunner }),
                ...(deps.issueBody === undefined ? {} : { issueBody: deps.issueBody }),
              }),
              cwd: dir,
            },
            {
              writeFence: { ...fence, scratch: `${fence.scratch}-attempt-${String(n)}` },
              ...deps.arm(cfg.buildRow).opts,
              extraArgs: ["--no-skills"],
            },
          )
          .catch((err: unknown) => {
            trace(
              `lean/direct attempts: attempt ${String(n)} dispatch rejected: ${errorMessage(err)}`,
            );
            return undefined;
          });
        if (result === undefined) return none;
        const row = dispatchUsageRow(result);
        rows.push(row);
        const changed = await changedSet(deps.exec, dir, base).catch((err: unknown) => {
          trace(
            `lean/direct attempts: attempt ${String(n)} paths could not be read: ${errorMessage(err)}`,
          );
          return undefined;
        });
        if (changed === undefined) return none;
        const carried = changed.filter((rel) => entryAt(dir, rel).kind !== "other");
        const snapshot = readSnapshot(dir, carried);
        if (snapshot === undefined) return none;
        const split = splitChanged(carried, {
          isTest: (rel) => directTestFileProblem(rel, cfg.verify, roots) !== undefined,
          runs,
          exists: (rel) => snapshot.has(rel) && snapshot.get(rel) !== null,
        });
        // A session that died (a provider fault, a ceiling) before it changed anything says nothing
        // about the ticket; what one wrote before it died is kept, as the single-session step keeps it.
        const ran = result.ok || carried.length > 0;
        return { ...none, ...split, snapshot, tokens: row.usage.output, ran };
      }),
    );

    // The cross-check: every cell gets a fresh clone, so no earlier cell's bytes or outputs remain.
    const template = usableRunner(cfg.testRunner);
    let unverified: string | undefined;
    if (template === undefined) unverified = "no usable verify.test runner is configured";
    const cell = async (tests: Attempt, change?: Attempt): Promise<Cell> => {
      if (template === undefined || unverified !== undefined) return "error";
      try {
        if (!(await openScratch(deps, ctx.repoRoot, cross, base))) return "error";
        if (change !== undefined) lay(change.snapshot, cross, change.other);
        lay(tests.snapshot, cross, tests.tests);
        for (const file of tests.run) {
          const proof = await runTestFile(deps.exec, { wt: cross, template, file });
          if (proof.kind === "infra") return "error";
          if (proof.kind !== "green") return "fail";
        }
        return "pass";
      } catch (err) {
        trace(`lean/direct attempts: a cross-check cell could not run: ${errorMessage(err)}`);
        return "error";
      } finally {
        closeScratch(cross);
      }
    };
    const observed: AttemptRuns[] = [];
    for (const a of attempts) {
      const seen: AttemptRuns & { on: Record<number, Cell> } = {
        n: a.n,
        ran: a.ran,
        changed: a.ran && a.other.length > 0,
        on: {},
        tokens: a.tokens,
      };
      observed.push(seen);
      if (!seen.ran || !seen.changed || a.run.length === 0) continue;
      seen.own = await cell(a, a);
      if (seen.own !== "pass") continue;
      seen.atBase = await cell(a);
      if (seen.atBase !== "fail") continue;
      for (const b of attempts)
        if (b.ran && b.n !== a.n && b.other.length > 0) seen.on[b.n] = await cell(a, b);
    }
    const judged = judgeAttempts(observed);
    const record: AttemptsRecord = {
      rows: judged.rows,
      agreement: judged.agreement,
      differing: 0,
      ...(unverified === undefined ? {} : { unverified }),
    };
    const pick = attempts.find((a) => a.n === judged.pick);
    trace(
      `lean/direct attempts: ${judged.rows.map((r) => `${String(r.n)}:${r.changed ? (r.sound ? "sound" : "unsound") : "empty"}/${String(r.passed)}`).join(" ")} — pick ${String(judged.pick)} (${judged.agreement})`,
    );
    if (pick === undefined) return fell(ATTEMPTS_FELL_EMPTY, record);
    record.pick = pick.n;

    // The pick becomes the run's commit, through the fold every other build goes through.
    const wanted = [...pick.other, ...pick.tests];
    lay(pick.snapshot, wt, wanted);
    const fold = await normaliseBuild({
      exec: deps.exec,
      wt,
      repoRoot: ctx.repoRoot,
      branch: ctx.run.branch,
      headBefore,
      frozen: {},
      attempt: deps.buildAttempts + 1,
      issue: ctx.issue,
      ...(cfg.protectedPaths === undefined ? {} : { protected: cfg.protectedPaths }),
    }).catch((err: unknown) => {
      trace(`lean/direct attempts: the fold refused the pick (${(err as Error).message})`);
      return undefined;
    });
    if (fold === undefined) {
      record.differing = wanted.length;
      if (wanted.length > 0) record.differs = recordPaths(wanted);
      return fell(DIRECT_FELL_NO_HEAD, record);
    }
    const kept = [...fold.files, ...fold.deleted];
    const differs = differingPaths(wt, wanted, kept, pick.snapshot);
    record.differing = differs.length;
    if (differs.length > 0) record.differs = recordPaths(differs);
    if (kept.length === 0) return fell(DIRECT_FELL_EMPTY, record);
    const head = await headSha(deps.exec, wt).catch(() => "");
    if (!/^[0-9a-f]{40}$/.test(head) || head === headBefore)
      return fell(DIRECT_FELL_NO_HEAD, record);
    const person = await personMergedPaths(
      ctx.repoRoot,
      base,
      kept,
      cfg.protectedPaths ?? [],
    ).catch(() => undefined);
    // A list the record's cap would cut is not a list the verdict may read as complete.
    if (person !== undefined && recordPaths(person).length === person.length)
      record.personPaths = person;

    let verify: DirectVerify;
    try {
      verify = await directVerifyOutcome(
        { ...ctx, reserveMs: directGateReserveMs(ctx.run.deadlineMs, ctx.now()) },
        deps.verifyDeps ?? directVerifyDeps(),
      );
    } catch (err) {
      verify = {
        verdict: "unknown",
        reason: recordWhy(`the gate could not run (${(err as Error).message})`),
      };
    }
    return { kind: "delivered", head, verify, dispatches: rows, attempts: record };
  } finally {
    for (const dir of [cross, ...numbers.map((n) => tree(`attempt-${String(n)}`))])
      closeScratch(dir);
  }
}
