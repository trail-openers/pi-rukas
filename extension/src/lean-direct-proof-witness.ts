/**
 * lean-direct-proof-witness — what protects a correct head while the proof-fix loop repairs a
 * regression (`lean-direct-proof-fix.ts`, #2751).
 *
 * A blocking check is green at the base, so undoing the change turns it green. The delivered head is
 * source only, so the project's gate has no test of the new behaviour and cannot see that. A WITNESS
 * can: a check of the behaviour the ISSUE asks for, red on an assertion at the base and green in every
 * run at the head. The loop re-runs each one every round and rejects a round that turns one red.
 *
 * Before round 1, one child that is neither the fixer nor the reviewer's session gets the issue and
 * the delivered head, not the findings, and writes such checks in the scratch tree. They go through
 * the reviewer's own grammar, path rules and runner. A reviewer check that was green at the head and
 * meets the definition counts too. With no witness from either, the child's failures are handed to
 * one more child, once; with none still, the loop does not move the head.
 *
 * The limits: a witness sees only what its check asserts, so a round may still undo requested
 * behaviour no witness covers, and the same model wrote the change, the witness and the fix. The
 * checks are not laid in the fixer's worktree, so it does not write to them; a rejection names them.
 */
import path from "node:path";
import { type RoundCtx, passClock } from "./lean-direct-proof-fix-round.ts";
import type { ProofRunRecord, WitnessRecord } from "./lean-direct-proof-record.ts";
import {
  PROOF_MAX_FINDINGS,
  type ProofFinding,
  type ProofVerdict,
  REVIEW_DONE,
  ROOTED_CHECK,
  ROOTED_COMMAND,
  atBase,
  checkState,
  commandNamesRoot,
  parseProofReply,
  treeRelative,
} from "./lean-direct-proof-review-checks.ts";
import { pathRefusals } from "./lean-direct-proof-review-repath.ts";
import {
  closeScratch,
  layChecks,
  openScratch,
  readChecks,
  refsMoved,
  refsSnapshot,
  runDependentRefKeys,
} from "./lean-direct-proof-review-tree.ts";
import { proveWithRunner, runnerNote } from "./lean-direct-proof-runner.ts";
import { type Uncovered, uncoveredBy } from "./lean-direct-proof-sufficiency.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { fixWriteFence } from "./lean/review-deps.ts";
import {
  type BudgetArms,
  type DispatchUsageRow,
  FIXER_ROLE,
  budgetSentence,
  dispatchUsageRow,
} from "./lean/step-budget.ts";
import { fenceText } from "./lean/text-fence.ts";
import { adversarialChildBoundMs } from "./review-bounds.ts";
import { tighterBound } from "./spawn-child-bound.ts";

/** The label the witness child's cost row is billed under. */
export const PROOF_WITNESS_ROLE = "proof-witness";

const ISSUE_MAX = 12_000;
/** The first ask, and the one that hands its failures back. */
const ASKS = 2;

export interface WitnessInput extends RoundCtx {
  issueBody: string;
  head: string;
  arm: () => BudgetArms;
  rows: DispatchUsageRow[];
  /** What the loop would work on: each one must be covered (`lean-direct-proof-sufficiency.ts`). */
  blocking: readonly ProofFinding[];
}

export interface Witnesses {
  found: ProofFinding[];
  /** The witness child's own check files; a reviewer's are already the loop's. */
  checks: Map<string, Buffer>;
  /** Why there is none, when `found` is empty. */
  why: string;
  /** The blocking findings `found` does not cover, when it is not empty. */
  uncovered: Uncovered[];
  /** A ref moved under the child: the step's incomplete. */
  incomplete?: string;
}

export function proofWitnessPrompt(o: {
  issue: number;
  issueBody: string;
  base: string;
  head: string;
  failures: readonly string[];
  /** The project's `verify.test` template, when it has one. */
  testRunner: string | undefined;
}): string {
  const again =
    o.failures.length === 0
      ? []
      : [
          `## An earlier attempt fell short\n\nIts check files are in the tree where they could be kept. A check that is already a witness stays one: leave it and write the missing check as another file. Correct or replace the others. What was wrong:\n\n${fenceText(o.failures.map((f) => `- ${f}`).join("\n"), ISSUE_MAX)}`,
        ];
  return [
    `You write witness checks for issue #${String(o.issue)}. The change at ${o.head} delivers it; the base before it is ${o.base}. Other work on this change follows, and your checks are how the driver knows the behaviour the issue asks for is still there after it.`,
    `## Issue\n\n${fenceText(o.issueBody, ISSUE_MAX)}`,
    [
      "## Your job",
      "",
      `Read the issue, then the change (\`git diff ${o.base}..${o.head}\`). For each main behaviour the ISSUE asks for that this head delivers, write one check: a NEW file in this tree, in the project's own test style, that runs the behaviour and asserts its result. Take what is right from the issue, not from what the code happens to do. Do not check a behaviour the head does not deliver, and do not check file names or source text when the behaviour can be run.`,
      "",
      "The driver runs each check itself, with only the named check files laid on a clean tree. A check is a witness only when all three runs at the head pass and the run at the base FAILS ON AN ASSERTION. An import, collection or setup error at the base proves nothing: when the thing under test does not exist there, catch that and assert, so the check fails with an assertion error instead.",
      "",
      `One file per check, each self-contained, never an existing file. The command must run the check file it names, from the tree's root, with no absolute path to the tree.${runnerNote(o.testRunner, "<check path>")} Do not edit source files, do not commit, do not push: nothing else you write is kept. At most six checks, the main behaviour first.`,
    ].join("\n"),
    ...again,
    [
      "## Reply",
      "",
      "End your reply with one line per check, then the done line as the very last line, exactly as shown: no bullet, bold or backticks, and no `|` inside the path or the command.",
      "",
      "FINDING: HIGH | <check path relative to this tree> | <command that runs it from this tree's root> | <the behaviour it asserts, in one line>",
      REVIEW_DONE,
    ].join("\n"),
  ].join("\n\n");
}

const norm = (check: string): string => path.posix.normalize(check);

/** Why a stated check may not be run as a witness at all, by the reviewer's rules, or `undefined`. */
function formProblem(scratch: string, f: ProofFinding, text: string): string | undefined {
  if (commandNamesRoot(scratch, f.command)) return ROOTED_COMMAND;
  if (commandNamesRoot(scratch, text)) return ROOTED_CHECK;
  return f.command.includes(f.check) ? undefined : "the command does not run the named check";
}

/**
 * The witnesses of the delivered head: the reviewer's `green` checks that are red on an assertion at
 * the base, and the witness child's. A child that fails or answers nothing readable is a failure
 * like any other, handed back once, and so is a blocking finding they do not cover; a child that could
 * not be started is not asked again.
 */
export async function findWitnesses(
  i: WitnessInput,
  green: readonly ProofFinding[],
): Promise<Witnesses> {
  const { ctx, deps, scratch, head } = i;
  const { repoRoot, issue } = ctx;
  const base = ctx.run.baseSha;
  // The same dependent set the reviewer's bracket watches, read from the run's recorded base once.
  const watchedRefs = runDependentRefKeys(i.branch, ctx.run);
  const baseTree = `${scratch}-base`;
  let opened = false;

  /** Why `f`'s one run at the base is not red on an assertion, or `undefined` when it is. */
  const baseProblem = async (
    f: ProofFinding,
    checks: ReadonlyMap<string, Buffer>,
    runs: ProofRunRecord[],
  ): Promise<string | undefined> => {
    opened = opened || (await openScratch(deps, repoRoot, baseTree, base));
    if (!opened || !(await layChecks(deps, repoRoot, baseTree, base, checks)))
      return "at base: the base tree could not be made";
    const b = await atBase(baseTree, f, { env: i.env, clock: passClock(i), runs });
    return b.kind === "red" ? undefined : b.kind === "green" ? b.why : `at base: ${b.why}`;
  };

  const found: ProofFinding[] = [];
  const kept = new Map<string, Buffer>();
  let failures: string[] = [];
  let unstarted = false;
  let earlier: ReadonlyMap<string, Buffer> = new Map();
  let uncovered: Uncovered[] = [];
  const done = (incomplete?: string): Witnesses => ({
    found,
    checks: kept,
    why: failures.join(" / "),
    uncovered,
    ...(incomplete === undefined ? {} : { incomplete }),
  });

  /** One child's answer, its checks judged; what failed is left in `failures`. */
  const ask = async (attempt: number): Promise<string | undefined> => {
    const prior = failures;
    failures = [];
    if (!(await layChecks(deps, repoRoot, scratch, head, earlier))) {
      failures = ["the scratch tree could not be put at the head"];
      return undefined;
    }
    const before = await refsSnapshot(deps, repoRoot, issue);
    // Armed as the child is sent: the tree and the snapshot took their own time. The loop's `dispatch`
    // reads the review's stop as it sends, and throws past it (`unlessStopped`).
    const budget = i.arm();
    const { childBoundMs, ...arms } = budget.opts;
    let result: Awaited<ReturnType<ReviewDeps["dispatch"]>>;
    try {
      result = await deps.dispatch(
        {
          role: FIXER_ROLE,
          cwd: scratch,
          prompt: proofWitnessPrompt({
            issue,
            issueBody: i.issueBody,
            base,
            head,
            failures: prior,
            testRunner: i.config.verify.test,
          }),
        },
        {
          childBoundMs: tighterBound(childBoundMs, adversarialChildBoundMs()),
          writeFence: fixWriteFence(scratch, repoRoot, issue),
          ...arms,
        },
      );
    } catch (err) {
      unstarted = true;
      const why = (err as Error)?.message ?? String(err);
      failures = [`the witness child was not started: ${why}`, ...prior];
      return undefined;
    }
    i.rows.push({ ...dispatchUsageRow(result), role: PROOF_WITNESS_ROLE });
    const movedRef = async (): Promise<string | undefined> =>
      refsMoved(before, await refsSnapshot(deps, repoRoot, issue), i.branch, watchedRefs);
    const moved = await movedRef();
    if (moved !== undefined) return moved;
    const fired = budget.fired(result);
    if (fired !== undefined || !result.ok || result.killCause !== undefined || result.errorStop) {
      failures = [
        `the witness child failed (${fired === undefined ? (result.killCause ?? result.errorStop ?? `exit ${String(result.exitCode)}`) : budgetSentence("review", fired)})`,
      ];
      return undefined;
    }
    const reply = parseProofReply(result.text ?? "");
    if (!reply.ok || reply.findings.length === 0) {
      failures = [
        reply.ok ? "the reply named no check" : `the witness reply was unreadable: ${reply.why}`,
      ];
      return undefined;
    }
    try {
      await judge(
        reply.findings.slice(0, PROOF_MAX_FINDINGS).map((f) => treeRelative(scratch, f)),
        attempt,
      );
    } catch (err) {
      failures.push(`the checks could not be read: ${(err as Error)?.message ?? String(err)}`);
    }
    // Asked again after the driver ran the child's checks, as the review asks after the reviewer's.
    return movedRef();
  };

  const judge = async (stated: readonly ProofFinding[], attempt: number): Promise<void> => {
    const record = (
      finding: ProofFinding,
      over: Pick<WitnessRecord, "qualified" | "why">,
    ): void => {
      i.evidence?.witnesses.push({ finding, attempt, text: checks.get(finding.check), ...over });
    };
    const miss = (f: ProofFinding, why: string): void => {
      failures.push(`${f.claim} (${f.check}): ${why}`);
      record(f, { qualified: false, why });
    };
    const refusals = await pathRefusals(deps, scratch, [head, base], stated);
    const taken = new Set([...i.checks.keys(), ...kept.keys()].map(norm));
    const runnable: ProofFinding[] = [];
    const checks = new Map<string, Buffer>();
    for (const f of stated) {
      const refusal = refusals.get(f)?.why;
      const bytes = refusal === undefined ? readChecks(scratch, [f.check]).get(f.check) : undefined;
      const bad =
        refusal ??
        (taken.has(norm(f.check)) ? "it names a path another check has" : undefined) ??
        formProblem(scratch, f, bytes?.toString("utf8") ?? "");
      if (bad !== undefined || bytes === undefined) {
        miss(f, bad ?? "the check file could not be read");
        continue;
      }
      taken.add(norm(f.check));
      checks.set(f.check, bytes);
      runnable.push(f);
    }
    earlier = new Map([...kept, ...checks]);
    if (runnable.length === 0) return;
    const all = new Map([...i.checks, ...checks]);
    if (!(await layChecks(deps, repoRoot, scratch, head, all))) {
      for (const f of runnable) miss(f, "the scratch tree could not be put at the head");
      return;
    }
    for (const f of runnable) {
      const own = i.evidence?.headRuns(f) ?? [];
      // Green in every run is what a witness proves at the head. A command whose runner cannot start is
      // replaced on the finding itself, so the base and every round run the one that did.
      const green = async (): Promise<ProofVerdict> => {
        const s = await checkState(scratch, f, { env: i.env, clock: passClock(i), runs: own });
        return { proven: s.state === "green", why: s.why };
      };
      const at = await proveWithRunner(f, i.config.verify.test, own, green);
      const why = at.proven
        ? await baseProblem(f, all, i.evidence?.baseRuns(f) ?? [])
        : `at head: ${at.why}`;
      if (why !== undefined) {
        miss(f, why);
        continue;
      }
      record(f, { qualified: true, why: "green at the head, red on an assertion at the base" });
      found.push(f);
      kept.set(f.check, checks.get(f.check) as Buffer);
    }
  };

  try {
    for (const f of green) {
      const runs: ProofRunRecord[] = [];
      const qualified = (await baseProblem(f, i.checks, runs)) === undefined;
      i.evidence?.asWitness.set(f, { qualified, runs });
      if (qualified) found.push(f);
    }
    for (let n = 1; n <= ASKS && !unstarted; n++) {
      if (n > 1 && found.length > 0 && uncovered.length === 0) break;
      const moved = await ask(n);
      if (moved !== undefined) return done(moved);
      if (found.length === 0) continue;
      const probed = { ...i, checks: new Map([...i.checks, ...kept]) };
      uncovered = await uncoveredBy(probed, head, i.blocking, found);
      failures.push(...uncovered.map((u) => `${u.why}: the issue may ask for something there`));
    }
    return done();
  } finally {
    closeScratch(baseTree);
  }
}
