/**
 * lib/lean-direct-rows-scripted — the direct step driven with its PROJECT ROSTER scripted.
 *
 * `lean-direct-gate-harness.ts` answers the project's command leg by leg and writes the report a row
 * names, which is the right rig for a row about RUN COUNTS: the gate's roster is then built by the
 * production code from bytes the stub wrote. It is the wrong rig for a row about the ROSTER'S OWN NAME
 * CAPS, because a stub that reports what a row names can never report a base list at the cap and a
 * head list below it at once — and that pair is the only thing that decides whether the record may
 * claim its id list is complete (#2989 AC1's truncation marker, AC4's capped-base skip).
 *
 * So this drives the same `runDirectCase` with `buildProjectRoster` scripted: the roster's shape comes
 * from the row, and everything else — the step, the fold, git, the record's save and load — is the
 * production path. Same convention as `test-lean-direct-gate-no-pass.ts`, which scripts the roster to
 * reach verdicts the harness cannot stage.
 *
 * `mock.module` rewrites the module registry for the WHOLE process, so these rows run in their own test
 * file and nothing else in that process imports the roster builder afterwards.
 */
import { mock } from "bun:test";
import { execp } from "../../src/exec.ts";
import { loadWorkConfig } from "../../src/lean/config.ts";
import type { ProjectRosterOutcome } from "../../src/lean/verify-roster.ts";
import { withEnv } from "./env-scope.ts";
import { gitExec } from "./lean-direct-git.ts";
import { ON_SPEC_BODY, runDirectCase } from "./lean-direct-on-arm.ts";
import type { ChildTurn } from "./lean-direct-child-turn.ts";
import { SOURCE_WRITE, suiteFilesOf } from "./lean-direct-rows.ts";

const real = await import("../../src/lean/verify-roster.ts");
/** The roster the next drive answers with; `undefined` is the production read. */
let scripted: ProjectRosterOutcome | undefined;
mock.module(new URL("../../src/lean/verify-roster.ts", import.meta.url).href, () => ({
  ...real,
  buildProjectRoster: async (opts: Parameters<typeof real.buildProjectRoster>[0]) =>
    scripted === undefined ? real.buildProjectRoster(opts) : scripted,
}));

/** A roster record as the gate hands one over — the shape `ProjectRosterRecord` admits. */
export type ScriptedRoster =
  | { status: "red"; reason: string; record: ProjectRosterOutcome & { record?: never } }
  | { status: "roster"; record: Record<string, unknown> }
  | { status: "none"; reason: string };

/** The roster red the rows state, with its record. */
export interface RosterRed {
  status: "red";
  reason: string;
  record: Record<string, unknown>;
}

/** What one scripted drive read off the run. */
export interface ScriptedGateRun {
  kind?: string;
  dispatches: number;
  head?: string;
  verdict?: string;
  reason?: string;
  newlyFailing?: string[];
  newlyFailingTruncated?: boolean;
  /** The same record read back out of the state file. */
  reloaded: Record<string, unknown>;
  prompts: string[];
  /** How many times the gate paid for the roster's HEAD run — a re-gate is a second one. */
  headRuns: number;
}

/** The source the build attempt leaves; the fix round's answer is the row's. */
export const BROKEN = { "src/retry.ts": "export const retry = () => 2; // BROKEN\n" };
export const REPAIRED = { "src/retry.ts": "export const retry = () => 2;\n" };

/**
 * Drive one visit with the roster answered by the row.
 *
 * Only the roster's own numbers are scripted; the tiers, the tree checks and the command leg all run.
 * The roster's head-run count is still observed, because a row that asks whether the gate re-ran must
 * ask it of the legs, not of the scripted answer.
 */
export async function scriptedGate(o: {
  roster: RosterRed | { status: "roster"; record: Record<string, unknown> } | { status: "none"; reason: string };
  /** The fix round's child; absent is a row that buys no round by construction. */
  fixTurn?: ChildTurn;
  /** Rounds already billed. */
  buildAttempts?: number;
}): Promise<ScriptedGateRun> {
  scripted = o.roster as unknown as ProjectRosterOutcome;
  let headRuns = 0;
  const exec = async (cmd: string, opts: Record<string, unknown> = {}): Promise<unknown> => {
    if (cmd === "git") return gitExec(cmd, opts);
    if (opts.argv !== undefined) headRuns++;
    await new Promise((r) => setTimeout(r, 10));
    return { stdout: "", stderr: "" };
  };
  const ran = await withEnv(
    { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "1" },
    () =>
      runDirectCase({
        turns: [{ writes: BROKEN }, ...(o.fixTurn === undefined ? [] : [o.fixTurn])],
        directFirst: true,
        maxChildren: 3,
        ...(o.buildAttempts === undefined ? {} : { buildAttempts: o.buildAttempts }),
        telemetryGate: {
          verify: { fast: "true", full: "true", test: "pytest -q {file}", testGlob: "*_test.ts" },
          testDir: "tests",
        },
        telemetry: {
          exec,
          loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base),
          fetchIssueBody: async () => ON_SPEC_BODY,
        },
        suiteFiles: suiteFilesOf("tests/retry_test.ts"),
      }),
  );
  scripted = undefined;
  const steps = ran.result.run.steps;
  const oc = steps.find((s) => s.state === "direct")?.outcome;
  return {
    kind: oc?.kind,
    dispatches: (oc?.dispatches as unknown[] | undefined)?.length ?? 0,
    head: oc?.directHead,
    verdict: oc?.directVerify?.verdict,
    reason: oc?.directVerify?.reason,
    newlyFailing: oc?.directVerify?.newlyFailing,
    newlyFailingTruncated: oc?.directVerify?.newlyFailingTruncated,
    reloaded:
      ((ran.stateFile.steps as { state: string; outcome?: Record<string, unknown> }[]).find(
        (s) => s.state === "direct",
      )?.outcome?.directVerify ?? {}) as Record<string, unknown>,
    prompts: ran.prompts,
    headRuns,
  };
}

/** The suite the fixture seeds, so a row can name a test the run never had. */
export const SUITE = suiteFilesOf("tests/retry_test.ts");
/** The attempt's own source, for a row that needs the build seat's write to be the harness's own. */
export const ATTEMPT_SOURCE = SOURCE_WRITE;
