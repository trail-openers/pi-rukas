/**
 * smoke-tests/lib/lean-supervision-fixture.ts — the drive rig for
 * `test-headless-lean-supervision.ts` (#2837 decision (c), #2836 AC1).
 *
 * Split out so the suite reads as its assertions: this file only builds a run
 * and reports what the host's stream got. `leanRun`'s `supervise` / `guarantee`
 * / `run` seams are the injection points — the same role `classicRun`'s
 * `command` / `write` / `wedgeMs` play for the classic tier.
 *
 * Which tiers are real, and why. `childDies` drives the REAL `superviseWork`
 * against a child that prints nothing and kills itself with a signal, because
 * the crash projection this fixture exists to observe is only the supervisor's
 * own (#2836): a stand-in document written here would assert the fixture's bytes
 * rather than the shipped projection's. `killedAt` is the other real-composition
 * drive — the run's own engine, the guarantee, and a record the engine wrote
 * before it died — and neither spawns a `cli.ts` child. The remaining arms keep
 * injected tiers, so a case can ask what the composition handed a tier without
 * the tier running.
 */

import { existsSync } from "node:fs";
import { withResultGuarantee } from "../../src/headless/ensure-result.ts";
import { EXIT } from "../../src/headless/exit-code.ts";
import { projectIssuesFromRecords } from "../../src/headless/lean-crash-projection.ts";
import { RESULT_SCHEMA_VERSION } from "../../src/headless/result.ts";
import type { GuaranteeInvocation, SuperviseInvocation } from "../../src/headless/lean-run.ts";
import { leanRun } from "../../src/headless/lean-run.ts";
import type { VerbContext } from "../../src/headless/verb.ts";
import type { LeanRunOutcome } from "../../src/headless/work-lean.ts";
import { INITIAL_COUNTERS, type LeanState } from "../../src/lean/state.ts";
import { leanLockFile } from "../../src/lean/state-store.ts";
import { dyingChild } from "./dying-child.ts";
import { driveUntilKilled } from "./lean-real-log-fixture.ts";

/** A `RunLeanOutcome` shaped the way the verb's `wellFormed` demands. */
function fakeOutcome(state: LeanState, code: number): LeanRunOutcome {
  return {
    summary: `work-lean #7: ${state} (exit ${code})`,
    result: {
      code,
      state,
      run: {
        schema: 1,
        issue: 7,
        version: "0.0.0-test",
        models: {},
        baseSha: "feedbeef1234567890feedbeef1234567890abcd",
        branch: "feature/issue-7-thing",
        state,
        counters: { ...INITIAL_COUNTERS, buildAttempts: 1, reviewDone: false, draft: false },
        steps: [],
        result: { code, reason: "because" },
      },
    },
  };
}

/** The document a run that landed answers with — what a real child would print. */
export const CHILD_DOC = JSON.stringify({
  schemaVersion: RESULT_SCHEMA_VERSION,
  buildCommit: null,
  buildVersion: "0.0.0-test",
  exitCode: 0,
  issues: [
    {
      issue: 7,
      status: "merged",
      stateFile: ".pi/lean-state/7.json",
      durationMs: 1,
      steps: [],
      exitCode: 0,
      resumable: false,
      driver: "lean",
      state: "landed",
      summary: "work-lean #7: landed (exit 0)",
    },
  ],
});

export interface DriveOpts {
  argv?: string[];
  verb?: string;
  supervised?: boolean;
  wedgeMs?: number;
  /** The engine throws this. */
  throws?: unknown;
  /**
   * The engine never settles (the wedge shape). The injected tier keeps its own
   * wedge stand-in here, because case 4 of the suite asserts THAT arm's bytes; the
   * `wedged` option below takes the same never-answering run through the shipped
   * guarantee and `wedgedRun` instead.
   */
  neverSettles?: true;
  /** A run whose engine wrote stray bytes as well as answering. */
  stray?: true;
  /**
   * The supervised child dies without printing (it kills itself with SIGKILL).
   * The REAL `superviseWork` runs against `lib/dying-child.ts`'s dying child, so
   * what the host reads is the shipped crash projection rather than a copy of it.
   * The child costs a few tens of milliseconds, so every drive on this arm spawns
   * its own and no death is shared between cases.
   */
  childDies?: true;
  /**
   * The run's own engine dies mid-step at `killedAt`: the REAL engine, the real
   * guarantee and the real `workPathStdout` writer, so the lean record on disk is
   * one the engine wrote and the projection is the one the shipped guarantee
   * falls back on. No `cli.ts` child is spawned either way.
   */
  killedAt?: LeanState;
  /**
   * The wedge arm, through the REAL `wedgedRun` rather than an injected tier: the
   * record(s) on disk decide the answer, and a case that injects the tier would
   * assert its own projection. The run never answers, as in a real wedge.
   */
  wedged?: true;
  /** The engine returns a malformed outcome. */
  malformed?: true;
}

export interface Drive {
  code: number;
  out: string;
  /** The JSON documents on the host's stream — the host's whole contract. */
  docs: string[];
  /** What the supervisor tier was asked to supervise (supervisor arm only). */
  supervise?: SuperviseInvocation;
  /** What the guarantee tier was asked to guarantee (in-process arm only). */
  guarantee?: GuaranteeInvocation;
  /** Whether the injected engine was called. */
  ranEngine: boolean;
  /** Bytes the run put on the process stdout rather than its own channel. */
  strayed: string;
  /**
   * How many times the engine's killed step ran. Non-zero means the real drive
   * reached that boundary and died there — the injected-engine arms never call it.
   */
  directCalls: number;
  /**
   * `killedAt` arm: whether the lock file the killed drive left was gone once
   * `releaseHeld` returned. `true` is a leftover lock, so the case that reads it
   * cannot have been driven by an honest cleanup. `undefined` on every arm that
   * does not run the real drive.
   */
  heldLock?: boolean;
  /**
   * The child's death as the rig observed it (`childDies` arm): whether a process
   * started, and the `close` signal and code this process saw. `undefined` on
   * every arm that spawns no child, so a case cannot read a death from a drive
   * that caused none.
   */
  spawned?: { started: boolean; signal: string | null; code: number | null };
  /**
   * `childDies` arm: the byte stream the shipped `superviseWork` wrote to its own
   * sink, which is what `out` is verified against inside the rig. Present means
   * the document the case reads is the tier's bytes, not the rig's.
   */
  supervisorWrote?: string;
}

/** The context a driven verb runs with: its `print` goes to the host's stream. */
function verbContext(repoRoot: string, write: (s: string) => void): VerbContext {
  return {
    repoRoot,
    host: { sendUserMessage: () => undefined, emit: () => undefined },
    print: (d) => {
      if (d !== undefined) write(`${JSON.stringify(d)}\n`);
    },
  };
}

/**
 * Drive `leanRun` with its seams injected.
 *
 * `supervise` decides from the BYTES, as `superviseWork` does: a child that died
 * natively printed nothing, one that answered has its own document forwarded.
 * `guarantee` reproduces the real guarantee's single-writer structure — ask the
 * lean arm for the run, write only when the stream is still empty, and on a
 * bound that fires project the wedge — so the composition is exercised while
 * `test-headless-supervise.ts` and `test-headless-runner-result-document.ts`
 * pin the tiers themselves. `run` keeps the real engine out of every case except
 * the `killedAt` drive, which asks for the real one precisely because the record
 * it writes is the fact under test.
 */
export async function driveLeanRun(repoRoot: string, opts: DriveOpts = {}): Promise<Drive> {
  const out: string[] = [];
  let supervise: SuperviseInvocation | undefined;
  let guarantee: GuaranteeInvocation | undefined;
  let ranEngine = false;
  let strayed = "";
  let directCalls = 0;
  /**
   * Whether the killed drive's lock file still existed after `releaseHeld` returned
   * (`killedAt` arm). `false` is the drop doing its job; `true` means the fixture's
   * cleanup was a no-op and the case passed on a record whose lock nobody released.
   */
  let heldLock: boolean | undefined;
  let spawned: Drive["spawned"];
  let supervisorWrote: string | undefined;
  const realWrite = process.stdout.write.bind(process.stdout);
  const write = (s: string) => out.push(s);
  const ctx = verbContext(repoRoot, write);
  const engine = async (): Promise<LeanRunOutcome> => {
    ranEngine = true;
    if (opts.stray === true) {
      // A run that puts bytes on the process stream rather than its own channel
      // is what `captureStrayOutput` reroutes; the host's document count must
      // not depend on it, so the stray bytes are captured, not forwarded.
      strayed += "warning: a library vomited on stdout\n";
    }
    if (opts.throws !== undefined) throw opts.throws;
    if (opts.malformed === true)
      return { summary: "x", result: { code: 3, state: "landed" } } as never;
    return fakeOutcome("landed", 0);
  };
  /**
   * The real engine, driven until it dies inside `killedAt`, then handed to the verb.
   *
   * The one drive is `driveUntilKilled` — the real loop, the real `saveRun`, a handler
   * that becomes unreachable inside the step — so the record on disk is the write-ahead
   * a kill leaves and nothing this file wrote. The verb's own engine call is the killed
   * process: it answers nothing, which is exactly what the guarantee's wedge arm waits
   * for and then projects. The killed drive's promise is dropped once the case has read
   * the record (`releaseHeld`), so no half-finished drive is left pending here.
   */
  const realEngine = async (killedAt: LeanState): Promise<RunLeanSeam> => {
    return async (_repoRoot, issue) => {
      ranEngine = true;
      const killed = await driveUntilKilled(repoRoot, issue, killedAt, (_saved, seen) => {
        directCalls = seen[killedAt] ?? 0;
      });
      // Provenance, not bookkeeping: the drop is `releaseHeld`'s own job, so this
      // rig verifies it happened rather than trusting it. A killed drive never runs
      // its `finally`, so the lock file is still there when the drive returns; if the
      // drop were a no-op it would stay there, later drives of the same issue would
      // be refused by it, and every case on the `killedAt` arm would still read the
      // record it wanted. `heldLock` is what makes that visible.
      killed.releaseHeld();
      heldLock = existsSync(leanLockFile(repoRoot, issue));
      // The dead process has no answer to give, and inventing one would let the
      // guarantee take the run's own document instead of projecting the crash.
      return new Promise<LeanRunOutcome>(() => undefined);
    };
  };
  // Anything this process writes to the real stdout is a leak from the run, not
  // a document the host reads: capture it and let the caller assert against it.
  process.stdout.write = ((chunk: unknown) => {
    strayed += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  let code: number;
  try {
    code = await leanRun({
      verb: opts.verb ?? "work",
      argv: opts.argv ?? ["7", "--json"],
      repoRoot,
      ctx,
      write,
      run:
        opts.killedAt !== undefined
          ? await realEngine(opts.killedAt)
          : opts.wedged === true
            ? // The wedge arm's run never answers, so the guarantee is the only
              // thing that can put a document on the stream.
              async () => new Promise<LeanRunOutcome>(() => undefined)
            : engine,
      ...(opts.supervised === undefined ? {} : { supervised: opts.supervised }),
      ...(opts.wedgeMs === undefined ? {} : { wedgeMs: opts.wedgeMs }),
      supervise:
        opts.childDies === true
          ? // The shipped tier, with a child that kills itself with SIGKILL and
            // prints nothing: no byte on stdout. Everything the host reads here is
            // `superviseWork`'s own projection of the records on disk. The child is
            // this drive's own — `lib/dying-child.ts` spawns one per call — so the
            // death behind the document is the death this case caused.
            (o) => {
              supervise = o;
              // The rig hands the shipped tier the INVOCATION it was given, so a
              // case can check the supervisor read its own repo, issues and engine.
              // `expected` is the projection the shipped projection computes for
              // THIS invocation: `dyingChild` throws unless the document on the
              // stream carries exactly that `issues[]`, so this arm cannot be
              // satisfied by a canned, synthesized or stale answer.
              return projectIssuesFromRecords(o.repoRoot, o.issues)
                .then((expected) =>
                  dyingChild({
                    repoRoot: o.repoRoot,
                    issues: o.issues,
                    json: o.json,
                    write,
                    expected,
                  }),
                )
                .then((seen) => {
                  spawned = seen.spawned;
                  supervisorWrote = seen.supervisorWrote;
                  return seen.code;
                });
            }
          : (o) => {
              supervise = o;
              write(`${CHILD_DOC}\n`);
              return EXIT.merged;
            },
      guarantee: async (o) => {
        guarantee = o;
        if (opts.neverSettles === true) {
          // The injected tier's own wedge stand-in, which the suite's wedge case
          // asserts the bytes of. The shipped guarantee is exercised on this arm by
          // `wedged` / `killedAt` below, not by a stand-in.
          void o.work();
          if (out.join("").trim() === "")
            write(
              `${JSON.stringify({
                schemaVersion: RESULT_SCHEMA_VERSION,
                exitCode: EXIT.crash,
                issues: [{ issue: 7, status: "not-started", exitCode: EXIT.crash }],
                error: { code: "driver-wedged", message: "the run produced no result" },
              })}\n`,
            );
          return EXIT.crash;
        }
        if (opts.killedAt !== undefined || opts.wedged === true) {
          // The REAL guarantee, not a stand-in, on the arms where the run never
          // answers: "exactly one document on the host's stream" (AC1) is this
          // tier's own property, so a copy of its structure here would assert the
          // copy. The killed process's promise never settles, and the race inside
          // `withResultGuarantee` is what stops waiting and projects the crash from
          // the record the engine left — which is the shipped `wedgedRun` arm, so
          // the document's issues[] are the shipped projection's own bytes.
          return withResultGuarantee({ ...o });
        }
        const run = await o.work();
        // The guarantee's own rule: bytes already on the stream win. A lean run
        // that answered owns its document and leaves `results` empty, so this
        // writes nothing for it — the verb already printed the one document.
        if (out.join("").trim() === "")
          write(
            `${JSON.stringify({
              schemaVersion: RESULT_SCHEMA_VERSION,
              exitCode: run.exitCode,
              issues: run.results,
              ...(run.error === undefined ? {} : { error: run.error }),
            })}\n`,
          );
        return run.exitCode;
      },
    });
  } finally {
    process.stdout.write = realWrite;
  }
  const docs = out
    .join("")
    .split("\n")
    .filter((l) => l.trim().startsWith("{"));
  return {
    code,
    out: out.join(""),
    docs,
    supervise,
    guarantee,
    ranEngine,
    strayed,
    directCalls,
    ...(heldLock === undefined ? {} : { heldLock }),
    ...(spawned === undefined ? {} : { spawned }),
    ...(supervisorWrote === undefined ? {} : { supervisorWrote }),
  };
}

/** The verb's engine seam, in the shape `leanRun`'s `run` option takes. */
type RunLeanSeam = (
  repoRoot: string,
  issue: number,
  opts?: { headless?: boolean; timeoutMs?: number },
) => Promise<LeanRunOutcome>;
