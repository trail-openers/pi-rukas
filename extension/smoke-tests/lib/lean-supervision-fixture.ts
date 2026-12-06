/**
 * smoke-tests/lib/lean-supervision-fixture.ts — the drive rig for
 * `test-headless-lean-supervision.ts` (#2837 decision (c)).
 *
 * Split out so the suite reads as its assertions: this file only builds a run
 * and reports what the host's stream got. `leanRun`'s `supervise` / `guarantee`
 * / `run` seams are the injection points — the same role `classicRun`'s
 * `command` / `write` / `wedgeMs` play for the classic tier — so nothing here
 * spawns a process or reaches the real lean engine.
 */

import { EXIT } from "../../src/headless/exit-code.ts";
import type { GuaranteeInvocation, SuperviseInvocation } from "../../src/headless/lean-run.ts";
import { leanRun } from "../../src/headless/lean-run.ts";
import type { VerbContext } from "../../src/headless/verb.ts";
import type { LeanRunOutcome } from "../../src/headless/work-lean.ts";
import { INITIAL_COUNTERS, type LeanState } from "../../src/lean/state.ts";

/** A `RunLeanOutcome` shaped the way the verb's `wellFormed` demands. */
export function fakeOutcome(state: LeanState, code: number): LeanRunOutcome {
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
  schemaVersion: 5,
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
  /** The engine never settles (the wedge shape). */
  neverSettles?: true;
  /** A run whose engine wrote stray bytes as well as answering. */
  stray?: true;
  /** The supervised child dies without printing (a native abort). */
  childDies?: true;
  /** The engine returns a malformed outcome. */
  malformed?: true;
  /** The engine's verdict, when the case is not the landed/0 default. */
  state?: LeanState;
  code?: number;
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
 * pin the tiers themselves. `run` keeps the real engine out of every case.
 */
export async function driveLeanRun(repoRoot: string, opts: DriveOpts = {}): Promise<Drive> {
  const out: string[] = [];
  let supervise: SuperviseInvocation | undefined;
  let guarantee: GuaranteeInvocation | undefined;
  let ranEngine = false;
  let strayed = "";
  const realWrite = process.stdout.write.bind(process.stdout);
  const write = (s: string) => out.push(s);
  const ctx: VerbContext = {
    repoRoot,
    host: { sendUserMessage: () => undefined, emit: () => undefined },
    print: (d) => {
      if (d !== undefined) write(`${JSON.stringify(d)}\n`);
    },
  };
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
    return fakeOutcome(opts.state ?? "landed", opts.code ?? 0);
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
      run: engine,
      ...(opts.supervised === undefined ? {} : { supervised: opts.supervised }),
      ...(opts.wedgeMs === undefined ? {} : { wedgeMs: opts.wedgeMs }),
      supervise: (o) => {
        supervise = o;
        if (opts.childDies === true) {
          // The real supervisor's arm: a child that died with no result gets the
          // crash projection — one document, exit 30, each issue projected from
          // its state file (the not-started answer when there is none). That
          // projection is `test-headless-supervise.ts`'s contract; this fixture
          // reports the same shape so the composition's arm is what is asserted.
          write(
            `${JSON.stringify({
              schemaVersion: 5,
              buildCommit: null,
              buildVersion: "0.0.0-test",
              exitCode: EXIT.crash,
              issues: [
                {
                  issue: 7,
                  status: "not-started",
                  stateFile: ".pi/work-state/7.json",
                  durationMs: 0,
                  steps: [],
                  exitCode: EXIT.crash,
                  resumable: false,
                },
              ],
              error: {
                code: "crash",
                message:
                  "the runner process exited 0 without a result; each issue is projected from its state file",
              },
            })}\n`,
          );
          return EXIT.crash;
        }
        write(`${CHILD_DOC}\n`);
        return EXIT.merged;
      },
      guarantee: async (o) => {
        guarantee = o;
        if (opts.neverSettles === true) {
          // The real guarantee races its own bound and projects the wedge from
          // the state files; the lean arm never answers, so nothing else does.
          void o.work();
          if (out.join("").trim() === "")
            write(
              `${JSON.stringify({
                schemaVersion: 5,
                exitCode: EXIT.crash,
                issues: [{ issue: 7, status: "not-started", exitCode: EXIT.crash }],
                error: { code: "driver-wedged", message: "the run produced no result" },
              })}\n`,
            );
          return EXIT.crash;
        }
        const run = await o.work();
        // The guarantee's own rule: bytes already on the stream win. A lean run
        // that answered owns its document and leaves `results` empty, so this
        // writes nothing for it — the verb already printed the one document.
        if (out.join("").trim() === "")
          write(
            `${JSON.stringify({
              schemaVersion: 5,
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
  return { code, out: out.join(""), docs, supervise, guarantee, ranEngine, strayed };
}
