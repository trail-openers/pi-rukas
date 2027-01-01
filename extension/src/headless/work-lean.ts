/**
 * headless/work-lean — the lean verb's entry: `pi-rukas-headless work-lean <issue>`
 * and its identical second key `work` (epic #1883, #2837). One run of the
 * lean /work engine (`runWorkLean`) on the headless DriverHost, so a host that
 * drives `work` drives the lean pipeline the same way.
 *
 * This module is the verb: the parser, the document, and the run's own code.
 * The two tiers it runs inside — the supervisor and the result guarantee — are
 * `lean-run.ts`'s, and it never calls `runHeadless` (the signal contract, exit
 * 20/21, belongs to the bridge).
 *
 *   work-lean <issue> [--json] [--merge <allowed|never>] [--unprepared <draft|refuse>]
 *     [--verify-full <cmd>] [--verify-test <cmd>] [--verify-roster <cmd>] [--test-dir <dir> --test-glob <glob>]
 *     [--restart] [--continue-pr]
 *
 * The verb adds no policy of its own: it parses one positional issue number,
 * calls the same entry point the `/work-lean` command calls, and reports the
 * run's own code. The engine is the authority on what "done" means — a run's
 * `code`/`state` come from its step log, and this module restates them rather
 * than deciding anything.
 *
 * `--json` is accepted and changes nothing, as with every other S6 subcommand.
 *
 * The verb passes `{ headless: true }` to the engine: a headless run's children
 * need the /work-cycle trust stamp, and the mode belongs to THIS run rather
 * than to the process, so a second lean run in the same host is not stamped by
 * the first one's having come through here.
 *
 * Exit codes, taken from the run:
 *   0   `landed`
 *  10   `handed-back`
 *  11   `not-ready`
 *  30   the run threw for any reason other than a held lock, with `error.code:
 *       "crash"`
 *  40   bad arguments, an old `.pi/work-state` file for the issue, or a live run
 *       already holds its lock (`error.code: "refused"`) — the same answer `work` gives a cycle it
 *       could not enter, and for the same reason: re-running it now only
 *       collides again.
 */

import type { Forge } from "../forge.ts";
import { type CallerMerge, asLeanRun } from "../lean-caller-merge.ts";
import { assertSameCaller, callerCommandsOf, callerDiffers } from "../lean-caller-verify-args.ts";
import { CALLER_FLAGS, type CallerVerify } from "../lean-caller-verify.ts";
import { publicWords } from "../lean-public-words.ts";
import type { Unprepared } from "../lean-unprepared.ts";
import { runWorkLean } from "../lean/command.ts";
// The single-line rules for everything this verb prints, in one module: see its
// header for why the bounds live there and are re-exported from here.
import {
  MESSAGE_MAX,
  TRACE_MAX,
  blank,
  clip,
  errorFields,
  oneline,
  safeText,
  traceLabel,
} from "./work-lean-trace.ts";
export { MESSAGE_MAX, NAME_MAX, TRACE_MAX } from "./work-lean-trace.ts";
import { LeanAdoptRefusal } from "../lean/adopt.ts";
import type { RunLeanResult } from "../lean/engine.ts";
import { refuseLegacyWorkState } from "../lean/legacy-work-state.ts";
import { LeanLockError, acquireLock } from "../lean/lock.ts";
import { EXIT_CODES, exitCodeFor } from "../lean/machine.ts";
import { LeanRestartRefusal } from "../lean/restart.ts";
import { newestDecided } from "../lean/state.ts";
import { oneLine } from "../lean/text-fence.ts";
import { traceWarn } from "../trace.ts";
import { ensureGitExclude } from "../work-driver-git-exclude.ts";
import { EXIT } from "./exit-code.ts";
import { type VerbContext, type VerbOutcome, emitVerbDoc } from "./verb.ts";
import { leanAnswerDocument } from "./work-answer.ts";
import {
  type ContinuePrFn,
  defaultContinuePr,
  runContinuePrVerb,
} from "./work-lean-continue-pr.ts";
import { type LeanVerbPlan, type LeanVerbPolicy, planLeanVerb } from "./work-lean-plan.ts";
import { prepareLeanRestart } from "./work-lean-restart.ts";
import { leanResultDocument } from "./work-lean-result.ts";
/**
 * What `work-lean` accepts besides its issue number, in one list as every other
 * verb publishes its own (`work` lists `--timeout` the same way). `--json` is
 * accepted and changes nothing; `--timeout` takes minutes and means what it means
 * to `work` (#1920 item 2): the run starts no new step once its deadline is
 * inside the handoff allowance, and it ends with a result document rather than
 * being killed mid-step. `WORK_LEAN_VALUE_FLAGS` names which of these take a
 * value, because the parser must not read the next token as positional for a
 * flag that has none.
 */
export const WORK_LEAN_FLAGS = [
  "--base",
  "--json",
  "--merge",
  "--spec-intake",
  "--restart",
  "--continue-pr",
  // #2929 — adopt an existing head (a stop-salvage ref or a branch) instead of building one.
  "--adopt",
  ...Object.values(CALLER_FLAGS),
  "--timeout",
  "--unprepared",
] as const;
/** The flags that take one value. Published beside the bools for `--capabilities`. */
export const WORK_LEAN_VALUE_FLAGS = [
  "--base",
  "--merge",
  "--spec-intake",
  "--adopt",
  ...Object.values(CALLER_FLAGS),
  "--timeout",
  "--unprepared",
] as const;

export const USAGE =
  "usage: work-lean <issue> [--json] [--restart | --continue-pr] [--timeout <minutes>] [--base <branch>] [--spec-intake <require|derive>] [--merge <allowed|never>] [--unprepared <draft|refuse>] [--verify-full <cmd>] [--verify-test <cmd with {file}>] [--verify-roster <cmd with {report}>] [--test-dir <dir> --test-glob <glob>]";

/** What a run is described by once its document is built. */
export interface LeanRunOutcome {
  summary: string;
  result: RunLeanResult;
}

/** The run seam: the same signature `runWorkLean` has. */
export type RunLean = (
  repoRoot: string,
  issue: number,
  opts?: {
    headless?: boolean;
    timeoutMs?: number;
    callerMerge?: CallerMerge;
    unprepared?: Unprepared;
    callerVerify?: CallerVerify;
    restart?: boolean;
    /** #2929 — the 40-hex head the verb's entry check resolved (`lean/adopt.ts`). */
    adopt?: string;
    base?: string;
  },
) => Promise<LeanRunOutcome>;

/**
 * Whether this throw is the engine refusing to start behind a live run.
 *
 * A TYPE test, not a message match: `lean/lock.ts` raises `LeanLockError` for
 * every refusal it makes, so "a run holds this issue" is a fact the class
 * carries rather than wording this verb has to keep in sync with another
 * module's prose. Anything else — a schema violation from `lean/state.ts`, a
 * git blow-up, a throw wrapped in somebody else's Error — is a crash, which is
 * the honest answer: this verb cannot tell a reworded refusal from a real
 * failure, and reporting a crash is the safe direction (a host that re-runs a
 * refused cycle collides again and sees 40 then).
 */
function lockHeld(err: unknown): boolean {
  return err instanceof LeanLockError;
}

/**
 * What the document says when a crash's Error has nothing to say at all.
 *
 * Applied in `fail()` alone: it is the stand-in for a CRASH with no reason, not
 * a rule for any text this verb prints. The success path's summary goes through
 * `clip` with no stand-in, so a run that reported an empty summary is reported
 * that way rather than being handed a word this verb invented.
 */
const UNKNOWN_CRASH = "unknown error";

/**
 * The document one crash or one refusal is described by.
 *
 * Extracted UNCHANGED from `fail` (#1920 slice B) so the verb's thin facade can
 * rebuild the byte-identical answer rather than copy it: #1924 hardened these
 * two documents — a refusal at 40, a crash at 30 — and their tests must stay
 * green, so there is exactly one place that writes them.
 */
export function leanFailureDocument(
  issue: number,
  refused: boolean,
  message: string,
): Record<string, unknown> {
  return {
    subcommand: "work-lean",
    issue,
    exitCode: refused ? EXIT.refused : EXIT.crash,
    error: { code: refused ? "refused" : "crash", message },
  };
}

/**
 * Does this object have the shape `RunLeanResult` says it has? The engine's
 * return value is the host's document, so a field that is missing or of the
 * wrong type is reported as a crash rather than thrown at the caller.
 *
 * `summary` and `code` are checked here rather than where they are printed:
 * both are typed non-optional and both are values this verb puts in front of a
 * host, so a `null` from a JSON round-trip is a malformed outcome, judged once
 * and before anything reads it.
 *
 * The code is judged against `EXIT_CODES` and `exitCodeFor` rather than being
 * range-checked: those two ARE the state→code contract, and this verb restates
 * the run's answer instead of keeping its own copy of it. `{code: 99, state:
 * "landed"}` is a malformed outcome, not a document that tells the host to
 * exit 99 for work that landed.
 */
function wellFormed(outcome: unknown): outcome is LeanRunOutcome {
  const o = outcome as LeanRunOutcome | undefined;
  const result = o?.result;
  if (
    typeof o?.summary !== "string" ||
    typeof result !== "object" ||
    result === null ||
    result.run === undefined ||
    !Array.isArray(result.run?.steps) ||
    typeof result.code !== "number" ||
    typeof result.state !== "string" ||
    !Object.hasOwn(EXIT_CODES, result.state)
  )
    return false;
  // `exitCodeFor` throws on a non-terminal state, which the `hasOwn` test above
  // already refused, so this only ever compares two numbers.
  return result.code === exitCodeFor(result.state);
}

export async function runWorkLeanVerb(
  argv: readonly string[],
  ctx: VerbContext,
  run: RunLean = runWorkLean,
  adopt: ContinuePrFn = defaultContinuePr,
  policy?: LeanVerbPolicy,
  forge?: Forge,
): Promise<VerbOutcome> {
  const plan = planLeanVerb(argv, policy);
  // The refusal's bytes go out through the context's print channel — the one
  // latch-backed writer the supervised composition owns — so the one-document
  // property holds on the refusal arm too, and no second copy is printed.
  if (plan.refusal !== undefined) return emitVerbDoc(ctx, plan.refusal);
  // `--continue-pr` is the ENTRY path, not a run: it adopts the issue's open PR (read the branch, merge
  // the base, verify, push) and never drives the engine, so `run` is not reached. The argv is judged
  // first (above), so a bad `--timeout` alongside it is still the parser's refusal, not a refresh.
  if (plan.continuePr === true) {
    const issue = plan.issue as number;
    // The refresh puts the issue's worktree at the PR head — a hard reset of the per-issue worktree —
    // so it takes the SAME per-issue lock the engine takes for a run: a live run on this issue is
    // refused at 40 with the verb's existing lock-refusal document rather than having its in-flight
    // tree reset under it. Released the moment the refresh is done, landed or refused.
    let release: () => void;
    try {
      release = acquireLock(ctx.repoRoot, issue);
    } catch (err) {
      // EVERY refusal `acquireLock` raises is a `LeanLockError` and means a live run holds the issue:
      // the same refusal (40, `error.code: "refused"`) the engine path answers with. Anything else is
      // a fault it could not judge, which is a crash, as everywhere else in this verb.
      const refused = err instanceof LeanLockError;
      const message = oneLine(
        publicWords((err as Error)?.message ?? String(err), ctx.repoRoot),
        MESSAGE_MAX - 1,
      );
      return emitVerbDoc(ctx, {
        exitCode: refused ? EXIT.refused : EXIT.crash,
        doc: leanFailureDocument(issue, refused, message),
      });
    }
    try {
      return emitVerbDoc(ctx, await runContinuePrVerb(issue, ctx, adopt));
    } finally {
      release();
    }
  }
  return emitVerbDoc(ctx, await runLeanPlan(plan, ctx, run, forge));
}

/**
 * The host's courtesy channel, guarded once.
 *
 * Every message the verb tells the host goes through here: a `sendUserMessage`
 * that throws (a closed stream, a Pi mid-turn rejection) is traced and dropped,
 * so a broken chat channel never costs a finished run its document.
 */
function buildSay(ctx: VerbContext, issue: number): (text: string) => void {
  return (text: string): void => {
    try {
      ctx.host.sendUserMessage(text, { deliverAs: "steer" });
    } catch (err) {
      traceWarn(`work-lean: #${issue} could not tell the host — ${oneline(safeText(err))}`);
    }
  };
}

/** Drive one judged argv through the engine and build its document. */
async function runLeanPlan(
  plan: LeanVerbPlan,
  ctx: VerbContext,
  run: RunLean,
  forge?: Forge,
): Promise<VerbOutcome> {
  const issue = plan.issue as number;
  const timeoutMs = plan.timeoutMs;
  const merge = { value: plan.merge };
  const asked = plan.askedUnprepared;
  const unprepared = { value: plan.unprepared };
  const commands = { value: plan.commands };
  // The spec-intake decision was already applied by `planLeanVerb`, which is the
  // only place the flag is read — writing `process.env` twice would arm the
  // same override from two owners.
  const say = buildSay(ctx, issue);
  // Every host send goes through `buildSay`. `sendUserMessage` is a host seam, and
  // a host whose chat channel throws (a closed stream, a Pi mid-turn rejection)
  // must not turn a run that FINISHED into an escaped exception out of the
  // verb — the message is a courtesy, the document is the contract. A failure
  // is traced, never swallowed silently: the run's answer still lands, and
  // whoever reads stderr can see the channel was broken.
  say(`work-lean: #${issue} starting`);
  // ONE guarded region: everything from the call to the return of the document
  // sits here, so whatever the engine (or a malformed return from it) does, the
  // host gets exactly one document and one exit code rather than a rejection.
  // `fail` is the single shape both the refusal and the crash answer take —
  // they differ only in the code and the reason word, and were two copies of
  // the same body before.
  const fail = (err: unknown, refused: boolean): VerbOutcome => {
    // `oneLine` from `lean/text-fence.ts` before the message is printed
    // anywhere: it is untrusted text (a git tail, somebody's wrapped Error)
    // that goes into a JSON document AND a host message the NDJSON writer
    // turns into one record per physical newline — and every control character,
    // not just \n, has to go for the line to stay one line. The clip stays:
    // the fence clips at its own bound and a 20 KB message is what the clip
    // exists to stop.
    const fields = err instanceof Error ? errorFields(err) : undefined;
    // The trace and the document's reason come from ONE read of the Error, so
    // the `err instanceof Error` test is not written twice: `traceFields` is
    // this crash's fields or nothing, which is both the "is it an Error" and the
    // "is it a crash" test the trace needs.
    const traceFields = refused ? undefined : fields;
    // ONE derivation for both outputs: the message, or the stack when the
    // message says nothing, or nothing at all. The document prints that and the
    // trace carries it, so the reason the host parses and the reason a developer
    // reads on stderr cannot disagree about what the crash said.
    const reason = fields ? (blank(fields.message) ? fields.stack : fields.message) : safeText(err);
    // The stand-in is the crash path's alone (`UNKNOWN_CRASH`), applied here and
    // nowhere else in this module. `oneLine` escapes (control chars, `|`) BEFORE
    // it cuts, so the cut lands on the text a host reads — every `|` in a reason
    // becomes TWO characters there, and its cut appends one "…", hence
    // `MESSAGE_MAX - 1`: `oneLine(x, n)` returns at most n+1 characters, so this
    // is the argument that keeps `doc.error.message` within MESSAGE_MAX.
    // A host may post this line; the trace below keeps the paths as they are.
    const shown = publicWords(reason.slice(0, 2 * TRACE_MAX), ctx.repoRoot);
    const message = oneLine(clip(shown) || UNKNOWN_CRASH, MESSAGE_MAX - 1);
    const exitCode = refused ? EXIT.refused : EXIT.crash;
    // The full error goes to the trace, not just the clipped line the document
    // carries: a crash whose stack is 20 KB is still diagnosable by whoever
    // reads the runner's stderr, and a clipped document is what the host parses.
    // Written as ONE line (newlines escaped): the headless stderr writer turns
    // every physical line into its own NDJSON record, so a raw stack would
    // arrive as a frame dump with the error name detached from it.
    if (err instanceof Error && traceFields !== undefined) {
      // Same fields as the document's reason, never a second derivation: a
      // trace whose reason disagrees with the host's is worse than no trace.
      const body = blank(traceFields.stack) ? reason : traceFields.stack;
      // Cut before the escape so it never walks a multi-MB stack, then again
      // after it (an escape is longer than its character) to keep the bound exact.
      const trace = oneline(body.slice(0, TRACE_MAX + 16)).slice(0, TRACE_MAX);
      // Its OWN guarded frame. The trace is a diagnostic; the document this
      // function returns is the contract, and `fail()` is the LAST net the verb
      // has — so a stderr writer that throws (a closed fd, a host that replaced
      // the stream, a trace seam that itself fails) must not cost the host its
      // one document and its exit code 30. Swallowed on purpose: there is no
      // second channel to report a broken first channel to from inside the
      // handler for it.
      try {
        traceWarn(`work-lean: #${issue} crashed — ${traceLabel(traceFields.name)}: ${trace}`);
      } catch {
        /* the document is the contract */
      }
    }
    say(`work-lean: #${issue} ${refused ? "refused" : "crashed"} (exit ${exitCode}) — ${message}`);
    // ONE writer for this document: the export below is what builds it, so the
    // facade cannot drift from the shape #1924 hardened (key order included —
    // `JSON.stringify` follows insertion order, and a host that string-compares
    // the refusal would see a reordering as a changed contract).
    return { exitCode, doc: leanFailureDocument(issue, refused, message) };
  };
  let label: { labelCleared?: boolean; labelClearedReason?: string } = {};
  // The engine refuses this start too, but its answer is a run that handed back, not the verb's refusal.
  const legacy = refuseLegacyWorkState(ctx.repoRoot, issue);
  if (legacy !== undefined) return fail(new Error(legacy.reason), true);
  try {
    if (plan.restart === true) {
      const prepared = await prepareLeanRestart(ctx.repoRoot, issue, forge);
      label = prepared.label;
    }
    // #1883 — this run's children carry the /work-cycle trust stamp, or the
    // headless permission path hard-denies their tool calls. Passed per run
    // rather than marked on the process: an interactive `/work-lean` in the
    // same host stays unstamped, and so does a second headless run that does
    // not ask for it.
    // The run's record must not show in the `git status` of a repository that ignores nothing of lean's.
    if (unprepared.value !== undefined || commands.value !== undefined)
      await ensureGitExclude(ctx.repoRoot, [".pi/lean-state/"]);
    const raw = await asLeanRun(() =>
      run(ctx.repoRoot, issue, {
        headless: true,
        timeoutMs,
        ...(merge.value === undefined ? {} : { callerMerge: merge.value }),
        ...(unprepared.value === undefined ? {} : { unprepared: unprepared.value }),
        ...(commands.value === undefined ? {} : { callerVerify: commands.value }),
        ...(plan.restart === true ? { restart: true } : {}),
        // #2929 — the caller's rev travels verbatim to the entry check, which resolves it and
        // refuses the adoption (40) BEFORE the record exists; the run only ever sees the oid.
        ...(plan.adopt === undefined ? {} : { adopt: plan.adopt }),
        ...(plan.base === undefined ? {} : { base: plan.base }),
      }),
    );
    if (!wellFormed(raw)) throw new Error("the run returned a malformed outcome");
    const kept = raw.result.run.callerMerge;
    // `never` is kept by every run that takes a step, so only a finished one can answer with another word.
    if (merge.value !== undefined && kept !== merge.value)
      say(
        merge.value === "never"
          ? `work-lean: #${issue} had already ended, so --merge never changed nothing (the run had: ${kept ?? "not stated"})`
          : `work-lean: #${issue} keeps its stored --merge (${kept ?? "not stated"})`,
      );
    const created = raw.result.run.unprepared ?? "refuse";
    if (asked !== undefined && asked !== created)
      say(`work-lean: #${issue} keeps the --unprepared it was created with (${created})`);
    // A live run refused other commands before a step; a finished one only replays, and is not their answer.
    assertSameCaller(raw.result.run, commands.value);
    const given = await callerCommandsOf(ctx.repoRoot, raw.result.run);
    const ignored = given.callerCommands?.ignored ?? [];
    for (const flag of commands.value === undefined ? [] : ignored)
      say(`work-lean: #${issue} ${flag} is ignored: the base commit states its own`);
    // A host may post the summary too. A report that had to be withheld takes the run's words out of both.
    const withheld = newestDecided(raw.result.run.steps, "handback")?.outcome?.withheld;
    const said =
      withheld === undefined
        ? raw.summary
        : `work-lean #${issue}: ${raw.result.state} (exit ${raw.result.code}) — ${withheld}`;
    const summary = oneLine(clip(publicWords(said, ctx.repoRoot)), MESSAGE_MAX);
    say(`work-lean: ${summary}`);
    // #2837 decision (d) — the document a lean run ANSWERS with carries exactly
    // the classic builder's top-level keys: `schemaVersion`, `buildCommit`,
    // `buildVersion`, `exitCode`, `issues[]` (+ `resources`). `subcommand` is
    // gone, `state` and `summary` moved into `issues[0]`, and the step COUNT is
    // no longer printed (the per-step timings stay in `issues[0].steps`, the
    // full log in `.pi/lean-state/<issue>.json`). The two build fields are
    // filled by the builder rather than by `runSubcommand`'s spread because the
    // verb prints its own bytes through the composition's single writer — on the
    // supervised path `runSubcommand` prints nothing at all, so both arms of one
    // verb must build the same bytes themselves.
    // The crash and refusal documents are untouched — #1924 hardened them.
    const { doc } = leanResultDocument(raw.result.run, raw.result.code, ctx.repoRoot);
    if (label.labelCleared !== undefined) Object.assign((doc.issues as object[])[0] ?? {}, label);
    Object.assign((doc.issues as object[])[0] ?? {}, given);
    return {
      exitCode: raw.result.code,
      doc: leanAnswerDocument({
        exitCode: raw.result.code,
        issues: doc.issues as unknown[],
        state: raw.result.state,
        summary,
      }),
    };
  } catch (err) {
    if (callerDiffers(err)) {
      const refused = fail(err, true);
      return {
        ...refused,
        doc: { ...refused.doc, callerCommands: err.callerCommands },
      };
    }
    const held = lockHeld(err);
    // A `--restart` against a run that has not finished is refused (40), not a crash: it is an answer
    // about the request. It is NOT a held lock, so the `--merge never` wording below stays gated on
    // `held` alone and does not fire on a run that is merely unfinished.
    // #2929 — an adoption the entry check refused is the same class: an argument judged before any
    // record, answered at 40 with the check's own words, never a crash over a run that never was.
    const refused = held || err instanceof LeanRestartRefusal || err instanceof LeanAdoptRefusal;
    // The process that holds the run has its own copy of the record; this word is not on it.
    return held && merge.value === "never"
      ? fail(
          new Error(
            `--merge never did not reach the run in progress, which may still merge: stop that run, then resume it with --merge never — ${(err as Error).message}`,
          ),
          held,
        )
      : fail(err, refused);
  }
}
