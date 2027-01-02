/**
 * The `ci` step's two outside reads: the project's full verify tier, and the forge's own answer about
 * the PR/MR.
 *
 * This file grades the forge's answer; `ci-tier-run.ts` owns running the full tier. `readForge`
 * keeps both forges' argv and row grading here while `ci.ts` keeps the step's decision.
 */
import { isFullCommitSha } from "../commit-sha.ts";
import { ghAnswered, ghLastLine } from "../gh-failure.ts";
import { ghJsonUnsupportedReason, isGhNoChecks } from "../gh-json-unsupported.ts";
import { verifyHostEnv } from "../work-driver-verify-cmd.ts";
import { fetchRefHeads } from "./base-fetch.ts";
import { baseConflictReason } from "./ci-base-conflict.ts";
import type { CiDeps } from "./ci-deps.ts";
import { RULES_PAGE, ghBaseCommitCmd, ghReads, ghRequiredReads } from "./ci-deps.ts";
import { glRead, glRowGrade } from "./ci-forge-gl.ts";
import type { GlForge } from "./ci-forge-gl.ts";
import { CI_POLL_MS, READ_AGAIN_FOR_MS, READ_AGAIN_MS } from "./ci-poll.ts";
import { redMayChange } from "./ci-rerun.ts";
import type { WorkConfig } from "./config.ts";
import { MINUTE_MS, deadlineStopsSteps } from "./deadline.ts";
import type { HandlerCtx } from "./engine.ts";
import { oneLine } from "./text-fence.ts";
import { VerifyInfraError } from "./verify-types.ts";

/**
 * The project config, read ONCE per step and passed down, so the tier, the wait bound and the tier's bound
 * all obey the same commit's `.pi/work.json`.
 */
export async function ciConfig(deps: CiDeps, ctx: HandlerCtx): Promise<WorkConfig> {
  return await deps.loadConfig(ctx.repoRoot, ctx.run.baseSha).catch((err: unknown) => {
    throw new VerifyInfraError(`could not load the project config: ${(err as Error).message}`);
  });
}

export { tierFailure } from "./ci-tier-run.ts";

/**
 * `gh pr checks` exits **8** while checks are pending (gh 2.103.3: `8: Checks pending`), and the shared
 * executor rejects on any non-zero exit — without this the pending reply, the whole point of the poll, would
 * read as an infra throw. stdout still carries the rows, so the exit is tolerated as a signal about WHERE the
 * checks are, not about whether the read worked. The tolerance is a `gh` contract and stays gh-only: `glab`
 * has no such code, so a failed glab read is the infra throw it is.
 */
const GH_CHECKS_PENDING_EXIT = 8;

/** The states the merge gate's read calls pending, queued or in progress. */
const PENDING_ROWS = ["pending", "queued", "in_progress", "waiting"];
const RED_ROWS = ["fail", "failure", "cancelled", "cancel", "timed_out", "error"];
/** GitHub counts these as success and this step does not: a `paths-ignore:` gate then always reads
 *  green, which is a gate that cannot fail. */
const NOT_PASSING_ROWS = ["skipped", "skipping", "neutral"];
/**
 * A row's grade, read the way the merge gate reads one: gh's bucket first, the raw state as fallback.
 * GitLab rows carry no bucket and use `glRowGrade`, the shared table in `forge-gl-grade.ts`, so neither
 * side drifts on whether `skipped` counts as green.
 */
type RowGrade = "pending" | "red" | "not-passing" | "unknown";

/** One poll's read of the forge: the PR's own verdict plus its check rows. */
interface ForgeRead {
  /** The PR state verbatim, or `undefined` for an MR — GitLab's state is cross-checked in readiness. */
  state: unknown;
  /** `mergeStateStatus` verbatim (or the composed GitLab readiness), or `""` when the forge was silent. */
  mergeStateStatus: string;
  /** The PR head this verdict was observed at. */
  prHead: string | undefined;
  /** The branch the PR merges into, as GitHub named it. Undefined on GitLab, which nothing asks it of. */
  base?: unknown;
  /** Whether the forge says the PR cannot merge because its base moved. */
  conflict?: boolean;
  /** The base commit a restart must use, from the forge's conflict evidence. */
  baseHead?: unknown;
  /** The check rows, or `undefined` when the reply was not an array. */
  rows: { name?: unknown; state?: unknown; bucket?: unknown; blocking?: unknown }[] | undefined;
  /** The composition's own words for a GitLab verdict — every field it read.
   *  Undefined on GitHub, where `mergeStateStatus` is gh's own word and needs no
   *  gloss. */
  detail?: string;
  /** The `detailed_merge_status` the composition read, verbatim — the word an
   *  operator looks up, and the one an expired wait quotes. Undefined on GitHub. */
  status?: string;
}

/** A row's grade, or `undefined` when the row is simply passing. */
function gradeRow(
  row: { state?: unknown; bucket?: unknown; blocking?: unknown },
  gitlab: boolean,
): RowGrade | undefined {
  // GitLab rows have no bucket and their `status` words are not gh's, so the shared table decides them.
  if (gitlab) return glRowGrade({ state: row.state, blocking: row.blocking });
  const v = String(row.bucket ?? row.state ?? "")
    .toLowerCase()
    .trim();
  // "Nothing said" is not a pass: graded passing the step would merge on it. Graded `unknown` it waits,
  // and an expired wait hands the run back.
  if (v === "pass" || v === "success" || v === "none") return undefined;
  if (PENDING_ROWS.includes(v)) return "pending";
  if (RED_ROWS.includes(v)) return "red";
  if (NOT_PASSING_ROWS.includes(v)) return "not-passing";
  return "unknown";
}
/**
 * The names shown to a human for rows graded in `want`. Both bounds exist because the strings come from the
 * forge — a handback line that quotes them must not grow with however many rows a repo runs.
 */
const HANDBACK_NAME_CHARS = 80;
const HANDBACK_NAMES = 10;

function namesOf(
  rows: { name?: unknown; state?: unknown; bucket?: unknown; blocking?: unknown }[],
  want: RowGrade,
  gitlab: boolean,
): string[] {
  return rows
    .filter((r) => gradeRow(r, gitlab) === want)
    .slice(0, HANDBACK_NAMES)
    .map((r) => oneLine(String(r.name ?? "(unnamed)"), HANDBACK_NAME_CHARS));
}

/** A `gh` read that failed. The poll asks again unless the failure is itself an answer. */
class GhReadError extends VerifyInfraError {
  constructor(
    why: string,
    readonly cause: unknown,
  ) {
    super(why);
  }
}

/** Run one CLI read, or throw — an unreadable forge is never a verdict. */
async function cli(
  deps: CiDeps,
  repoRoot: string,
  cmd: string,
  why: string,
  /** Exit codes whose rejection still carries usable stdout ({@link GH_CHECKS_PENDING_EXIT}) — a pending
   *  reply is DATA, not a failed read. */
  okExitCodes: readonly number[] = [],
): Promise<string> {
  const read = (c: string) =>
    deps.exec(c, {
      cwd: repoRoot,
      timeout: 60_000,
      maxBuffer: 512 * 1024,
      // The driver's own forge read: this `gh` is a host-channel call, so it gets the host env.
      env: verifyHostEnv(),
    });
  const ran = await read(cmd)
    .then((r) => ({ err: undefined as unknown, out: r as { stdout?: string } | undefined }))
    .catch((err: unknown) => ({ err, out: undefined as { stdout?: string } | undefined }));
  if (ran.err !== undefined) {
    if (isGhNoChecks(ran.err)) return "[]";
    const e = ran.err as { code?: unknown; stdout?: unknown };
    const pending =
      typeof e.code === "number" &&
      okExitCodes.includes(e.code) &&
      typeof e.stdout === "string" &&
      e.stdout.trim() !== "";
    if (!pending) {
      const unsupported = await ghJsonUnsupportedReason(ran.err, cmd, (c) =>
        read(c).then((r) => String((r as { stdout?: unknown }).stdout ?? "")),
      );
      if (unsupported !== undefined) throw new VerifyInfraError(`${why}: ${unsupported}`);
      throw new GhReadError(why, ran.err);
    }
    return String(e.stdout);
  }
  return ran.out?.stdout ?? "";
}

/** Parse a `gh --json` reply, or throw — an unreadable reply is not a verdict. */
function json(text: string, why: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new VerifyInfraError(`${why}: the reply was not JSON`);
  }
}

/**
 * The commit an MR's target branch is at now. The MR's own `diff_refs.start_sha` is the target's head from
 * when the source was last pushed, so after a push to the target it still names the old base.
 */
async function targetHead(deps: CiDeps, repoRoot: string, target: unknown): Promise<unknown> {
  if (typeof target !== "string" || target === "") return undefined;
  const heads = await fetchRefHeads(repoRoot, target, (cmd, opts) =>
    deps.exec(cmd, opts ?? {}),
  ).catch((err: unknown) => {
    throw new GhReadError("could not read the MR's target branch", err);
  });
  const row = heads.stdout.split("\n").find((line) => line.endsWith(`\trefs/heads/${target}`));
  return row?.split("\t")[0];
}

/**
 * One read of the forge, from ONE moment: the verdict and the head it is about.
 *
 * GitHub: verdict, rows and head out of the same `gh pr view` — two reads of a moving PR are two
 * moments, and a green about another head is no evidence about this one. A conflict's restart base
 * comes from the REST pull-request read because older gh versions cannot request `baseRefOid`.
 *
 * GitLab: readiness is composed from `detailed_merge_status` and its cross-checks, head from
 * `diff_refs.head_sha` of the same reply; a conflict's restart base from the remote's target branch.
 */
async function readForge(
  deps: CiDeps,
  repoRoot: string,
  prNumber: number,
  gitlab: boolean,
  forge: GlForge,
): Promise<ForgeRead> {
  if (gitlab) {
    // Both reads are the adapter's own argv, so the command strings stay in its pinned glab form.
    const read = await glRead(forge, prNumber);
    const mr = forge.lastMrRow(prNumber) as
      | { has_conflicts?: unknown; target_branch?: unknown }
      | undefined;
    const conflict = mr?.has_conflicts === true || read.status === "conflict";
    return {
      state: undefined,
      mergeStateStatus: read.mergeStateStatus,
      prHead: read.prHead,
      rows: read.rows,
      detail: read.detail,
      status: read.status,
      conflict,
      baseHead: conflict ? await targetHead(deps, repoRoot, mr?.target_branch) : undefined,
    };
  }
  const reads = ghReads(prNumber);
  const view = json(
    await cli(deps, repoRoot, reads.view, "could not read the PR state"),
    "could not read the PR state",
  ) as {
    mergeStateStatus?: unknown;
    state?: unknown;
    headRefOid?: unknown;
    baseRefName?: unknown;
    mergeable?: unknown;
  };
  const rows = json(
    await cli(deps, repoRoot, reads.checks, "could not read the PR's checks", [
      GH_CHECKS_PENDING_EXIT,
    ]),
    "could not read the PR's checks",
  );
  const conflict = view.mergeable === "CONFLICTING";
  let baseHead: unknown;
  if (conflict) {
    const pr = json(
      await cli(deps, repoRoot, ghBaseCommitCmd(prNumber), "could not read the PR base"),
      "could not read the PR base",
    ) as { base?: { sha?: unknown } };
    baseHead = pr.base?.sha;
  }
  return {
    state: view.state,
    mergeStateStatus: typeof view.mergeStateStatus === "string" ? view.mergeStateStatus : "",
    prHead: typeof view.headRefOid === "string" ? view.headRefOid : undefined,
    base: view.baseRefName,
    conflict,
    baseHead,
    rows: Array.isArray(rows) ? (rows as ForgeRead["rows"]) : undefined,
  };
}

/** The ruleset rules no check answers for. Any other rule may want a verdict that `gh pr checks` has no row
 *  for (a required workflow, code scanning, a deployment, a rule this list has never seen). */
const RULES_WITHOUT_CHECKS =
  /^(creation|update|deletion|non_fast_forward|required_linear_history|required_signatures|pull_request|merge_queue|copilot_code_review|repository_\w+|\w+_pattern)$/;

/** One rule of the rules endpoint, as far as {@link requiredCheckGap} reads it. */
interface RulesetRule {
  type?: unknown;
  parameters?: { required_status_checks?: unknown } | null;
}

/**
 * Why a BLOCKED PR whose every row passed may still lack a check, or `undefined` when every check its target
 * branch requires is among those rows.
 *
 * GitHub says BLOCKED for an approval nobody gave and for a required check that never reported, and a check
 * that never reported has no row to grade. So the required names are read and looked for: a name without a
 * row, a rule no row can answer for, and an answer that does not say are each a reason. A read that failed
 * throws, as every other read of the poll does.
 */
async function requiredCheckGap(
  deps: CiDeps,
  repoRoot: string,
  base: unknown,
  rows: NonNullable<ForgeRead["rows"]>,
): Promise<string | undefined> {
  if (typeof base !== "string" || base === "")
    return "the forge named no target branch, so its required checks are not known";
  const why = `the checks ${oneLine(base, HANDBACK_NAME_CHARS)} requires could not be read`;
  const reads = ghRequiredReads(base);
  let branch: { protection?: { required_status_checks?: { contexts?: unknown } } } | null;
  let rules: unknown;
  try {
    branch = json(await cli(deps, repoRoot, reads.branch, why), why) as typeof branch;
    rules = json(await cli(deps, repoRoot, reads.rules, why), why);
  } catch (err) {
    if (err instanceof GhReadError) throw err;
    return (err as Error).message;
  }
  const required: unknown = branch?.protection?.required_status_checks?.contexts;
  // A full page may not be the whole list.
  if (!Array.isArray(required) || !Array.isArray(rules) || rules.length >= RULES_PAGE) return why;
  const names: unknown[] = [...required];
  for (const rule of rules as (RulesetRule | null)[]) {
    const type = String(rule?.type);
    if (type === "required_status_checks") {
      const checks = rule?.parameters?.required_status_checks;
      if (!Array.isArray(checks)) return why;
      names.push(...checks.map((c: { context?: unknown } | null) => c?.context));
    } else if (!RULES_WITHOUT_CHECKS.test(type))
      return `the rule ${oneLine(type, HANDBACK_NAME_CHARS)} may want a verdict no row shows`;
  }
  const missing = names.filter(
    (name) => typeof name !== "string" || !rows.some((row) => row.name === name),
  );
  if (missing.length === 0) return undefined;
  const shown = missing
    .slice(0, HANDBACK_NAMES)
    .map((name) => oneLine(String(name), HANDBACK_NAME_CHARS));
  return `required checks not reported: ${shown.join(", ")}`;
}

export const CHECKS_FAILED = "checks not passing";
export const NO_CHECKS_REASON =
  "no checks reported — refusing to read the absence of evidence as green";

/**
 * The forge's required-check verdict for this PR, POLLED until the checks are terminal, the bound
 * expires, or the run's cycle deadline arrives.
 *
 * A still-running CI makes `mergeStateStatus` UNSTABLE, so a step that read once after publish would grade
 * that as red and spend a build round on code that is not broken. A pending or unrecognised row is WAITED;
 * red is reserved for a row that actually failed. Every iteration re-issues BOTH reads — including the
 * head — so a PR that moves off the verified head mid-wait is caught. An empty rows list is an immediate
 * red: "no checks reported" is the absence of evidence.
 *
 * The two bounds are SEQUENTIAL and separate: the wait gets the `ci` budget's minutes and the full tier
 * keeps its own afterwards ({@link ciTierBudgetMs}). Still pending when the wait expires is a handback,
 * never a red.
 *
 * On GitLab the same arms serve the composed readiness of `forge-merge.ts`, keyed on the readiness VALUE
 * and never on one status word, so the retry covers the whole retryable group — `checking`, `unchecked`,
 * `preparing`, `approvals_syncing` and `ci_still_running` — rather than the single word this step once
 * knew. The arms, in the order they decide:
 *
 *   - on GitHub a red row is red once it repeats ({@link redMayChange}), or when no time is left to ask;
 *   - a GitLab red or any not-passing JOB ROW is red immediately, whatever the readiness says.
 *     The rows are evidence about this commit and they have already answered; the readiness only says the
 *     forge has not finished deciding, and waiting on it would spend the `ci` budget on a build that is
 *     already red and hand back instead of routing a fix round;
 *   - no red row, and either a row still pending or a GitLab readiness that is neither CLEAN nor DIRTY:
 *     WAIT on this bound, and name in the reason what is being waited on — the pending rows, or
 *     `readiness <value>` with the composition's detail when only the readiness is undecided (an empty
 *     reason would be a handback nobody can act on);
 *   - on GitHub, UNSTABLE or UNKNOWN with terminal green rows is also WAIT: the forge's status can lag
 *     those rows. If the bound expires without an explaining check, the handback says so instead of red;
 *   - a GitLab DIRTY readiness is a verdict, not a wait: red, quoting the composition's detail, because the value
 *     that blocked the merge (`not_approved`, `need_rebase`, …) is the actionable part of the refusal.
 *
 * A `gh` read that fails starts the whole poll again after {@link READ_AGAIN_MS}, so a head and rows from two
 * moments are never graded together. It does so for {@link READ_AGAIN_FOR_MS} at most and inside both bounds
 * above; then, or at once when the failure is an answer, the run hands back.
 *
 * `undefined` says no check stands against the head, NOT that the forge would merge it: a GitHub `BLOCKED`
 * that {@link requiredCheckGap} explains by no check is about something a person gives, such as an approval.
 * `land` reads the forge again and merges on `CLEAN` alone.
 */
export async function checksRedReason(
  deps: CiDeps,
  ctx: HandlerCtx,
  repoRoot: string,
  prNumber: number,
  verified: string,
  ciMinutes: number,
  gitlab: boolean,
  forge: GlForge,
): Promise<string | undefined> {
  const start = deps.now();
  const waitMs = deps.waitTimeoutMs ?? ciMinutes * 60_000;
  const asked = new Set<unknown>();
  let failures = 0;
  let failingSince = start;
  /** Wait to ask again after a failed read, or throw when this was the last time. */
  const askAgain = async (err: unknown): Promise<void> => {
    if (!(err instanceof GhReadError)) throw err;
    if (failures++ === 0) failingSince = deps.now();
    const next = deps.now() + READ_AGAIN_MS;
    if (
      ghAnswered(err.cause) ||
      next - failingSince > READ_AGAIN_FOR_MS ||
      next - start > waitMs ||
      deadlineStopsSteps(ctx.run.deadlineMs, ctx.now() + READ_AGAIN_MS, "ci")
    )
      throw new VerifyInfraError(
        `${err.message}: asked ${failures === 1 ? "once" : `${String(failures)} times`}, gh last wrote: ${ghLastLine(err.cause)}`,
      );
    await deps.sleep(READ_AGAIN_MS);
  };
  for (;;) {
    let read: ForgeRead;
    try {
      read = await readForge(deps, repoRoot, prNumber, gitlab, forge);
    } catch (err) {
      await askAgain(err);
      continue;
    }
    if (!gitlab && read.state !== "OPEN") return `the PR is ${String(read.state)}, not OPEN`;
    if (read.prHead === undefined || !isFullCommitSha(read.prHead))
      throw new VerifyInfraError(
        "the forge gave no full head OID for the PR the checks were read at",
      );
    if (read.prHead !== verified)
      return `the PR head ${read.prHead.slice(0, 12)} is not the verified head ${verified.slice(0, 12)}`;
    if (read.conflict === true) return baseConflictReason(read.baseHead);
    if (read.rows === undefined || read.rows.length === 0) return NO_CHECKS_REASON;
    const failed = namesOf(read.rows, "red", gitlab);
    const red = [...failed, ...namesOf(read.rows, "not-passing", gitlab)];
    if (red.length > 0) {
      const timeLeft =
        deps.now() - start + CI_POLL_MS < waitMs &&
        !deadlineStopsSteps(ctx.run.deadlineMs, ctx.now() + CI_POLL_MS, "ci");
      const gh = (cmd: string) => cli(deps, repoRoot, cmd, "could not run the failed checks again");
      if (gitlab || failed.length === 0 || !timeLeft || !(await redMayChange(gh, verified, asked)))
        return `${failed.length === 0 ? "skipped " : ""}${CHECKS_FAILED}: ${red.join(", ")}`;
      await deps.sleep(CI_POLL_MS);
      continue;
    }
    // A row in no list is not evidence of a pass either: it waits, and an expired wait hands back — an
    // unreadable forge state never becomes red.
    const waiting = [
      ...namesOf(read.rows, "pending", gitlab),
      ...namesOf(read.rows, "unknown", gitlab),
    ];
    // GitLab's retryable readiness waits on the same bound as the rows: both mean the forge has not
    // finished deciding, and neither is a verdict. The arm asks the readiness VALUE, so every status the
    // composition calls UNKNOWN is waited whether or not this poll has seen that word before.
    // A DIRTY composition is NOT waited: the forge has already answered, and waiting on an answer that
    // cannot change turns a verdict into an expired wait — a handback where a red was due.
    const glDecided = gitlab && read.mergeStateStatus === "DIRTY";
    const githubUnsettled =
      !gitlab && (read.mergeStateStatus === "UNSTABLE" || read.mergeStateStatus === "UNKNOWN");
    if (
      waiting.length > 0 ||
      (gitlab && read.mergeStateStatus !== "CLEAN" && !glDecided) ||
      githubUnsettled
    ) {
      // The reason must name what is being waited on. When only the readiness is
      // undecided there is no pending row to list, and a reason quoting nothing
      // leaves an operator with a handback and nothing to act on. The quoted
      // value is the one the operator can look up: the
      // `detailed_merge_status` the composition read, not the readiness word it
      // mapped it to.
      const why =
        waiting.length > 0
          ? waiting.join(", ")
          : githubUnsettled
            ? `mergeStateStatus is ${read.mergeStateStatus}: no check explains it`
            : `readiness ${read.status ?? read.mergeStateStatus}${
                read.detail === undefined || read.detail === "" ? "" : ` (${read.detail})`
              }`;
      // The whole-cycle arm is consulted on every WAIT, not only between steps: a poll that ignores it can
      // outlive the host's deadline and the run dies with no document. Read on the context's injected
      // clock so poll and engine cannot disagree about where step work ends.
      const cycle = ctx.run.deadlineMs;
      if (deadlineStopsSteps(cycle, ctx.now(), "ci"))
        throw new VerifyInfraError(
          `the ci wait stopped with ${Math.max(0, Math.round((cycle ?? 0) - ctx.now()) / MINUTE_MS)} min left of the cycle deadline: the run is inside its handoff allowance`,
        );
      if (deps.now() - start >= waitMs)
        throw new VerifyInfraError(
          githubUnsettled && waiting.length === 0
            ? `${why} after ${Math.round(waitMs / 60_000)} min`
            : `CI checks still pending after ${Math.round(waitMs / 60_000)} min: ${why}`,
        );
      failures = 0;
      await deps.sleep(CI_POLL_MS);
      continue;
    }
    // Every row terminal and none failed: the forge's own word is the last authority, since it encodes
    // the repo's branch protection.
    if (read.mergeStateStatus === "CLEAN") return undefined;
    const blocked = !gitlab && read.mergeStateStatus === "BLOCKED";
    let detail = read.detail;
    if (blocked) {
      try {
        detail = await requiredCheckGap(deps, repoRoot, read.base, read.rows);
      } catch (err) {
        await askAgain(err);
        continue;
      }
    }
    if (blocked && detail === undefined) return undefined;
    const word = read.mergeStateStatus === "" ? "unreadable" : read.mergeStateStatus;
    return `mergeStateStatus is ${word}${detail ? ` (${detail})` : ""}`;
  }
}
