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
import type { ChildTurn } from "./lean-direct-child-turn.ts";
import { gitExec } from "./lean-direct-git.ts";
import { ON_SPEC_BODY, runDirectCase } from "./lean-direct-on-arm.ts";
import { gateExec } from "./lean-direct-forge.ts";
import { suiteFilesOf } from "./lean-direct-rows.ts";

const real = await import("../../src/lean/verify-roster.ts");
/** The roster the next drive answers with; `undefined` is the production read. */
let scripted: ProjectRosterOutcome | undefined;
/** Whether the mock's own arm answered the last drive — what tells a row its roster was read. */
let fired = false;
mock.module(new URL("../../src/lean/verify-roster.ts", import.meta.url).href, () => ({
  ...real,
  buildProjectRoster: async (opts: Parameters<typeof real.buildProjectRoster>[0]) => {
    if (scripted === undefined) return real.buildProjectRoster(opts);
    fired = true;
    return scripted;
  },
}));

/** Whether the scripted roster answered the last drive. */
export const mockFired = (): boolean => fired;

/** A project command that ran and failed, with the output the gate's tail is built from. */
function throwTier(out: string): never {
  throw Object.assign(new Error(out), { code: 1, stdout: out, stderr: "" });
}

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
  /** The first tier the gate judged red at head and green at base — what the fix round's brief leads with. */
  tierRed?: { name: string; reason: string };
  /** The gate's record, as the step's own return value holds it — before the record builder's rules. */
  gateRecord?: Record<string, unknown>;
  /** How many ids the ROSTER named, before the record's own cap cut them. */
  rosterFailedNamed?: number;
  /** The gate's `full` leg was skipped as covered by the roster, so only `fast` ran as a tier. */
  fullCovered?: boolean;
  /** What the gate's reason says about the tier leg, which is where a tier the run broke names itself. */
  reasonHasTier?: boolean;
  newlyFailingTruncated?: boolean;
  /** The same record read back out of the state file. */
  reloaded: Record<string, unknown>;
  prompts: string[];
}

/** The source the build attempt leaves; the fix round's answer is the row's. */
export const BROKEN = { "src/retry.ts": "export const retry = () => 2; // BROKEN\n" };
export const REPAIRED = { "src/retry.ts": "export const retry = () => 2;\n" };

/**
 * Drive one visit with the roster answered by the row.
 *
 * Only the roster's own numbers are scripted; the tiers, the tree checks and the command leg all run.
 * Whether the round's re-gate RAN is what the rows read off `dispatches` and the brief, not off a count
 * the scripted roster could invent.
 */
export async function scriptedGate(o: {
  roster:
    | RosterRed
    | { status: "roster"; record: Record<string, unknown> }
    | { status: "none"; reason: string };
  /** The fix round's child; absent is a row that buys no round by construction. */
  fixTurn?: ChildTurn;
  /** What the scripted tier prints when it fails — the tail the brief is expected to carry. */
  tierOut?: string;
  /** The project's own verify config, as the row's `.pi/work.json` would carry it. The default is the
   *  scripted-true pair every roster row here runs against. */
  verify?: Record<string, string>;
  /** Answer the project's tier commands GREEN in the base probe's own checkout, so a red tier at head
   *  is the run's judgement rather than an excuse the mainline authored. The gate's baseline probe asks
   *  its tier in a `<repo>/.worktrees/lean-<issue>-baseline-base` checkout, whose name is this module's
   *  to know and cannot be guessed from the row. */
  tierGreenAtBase?: boolean;
  /** The base probe's own answer, read off `baseTierGreen`. */
  /** The fix round's re-gate answers the tier's confirmation run green, so the round's head reads as
   *  repaired — without it the scripted row's tier stays red through the re-gate and floods the reason. */
  repairedTier?: boolean;
  /** Rounds already billed. */
  buildAttempts?: number;
}): Promise<ScriptedGateRun> {
  scripted = o.roster as unknown as ProjectRosterOutcome;
  // Rows that bring their own scripted roster own what the base saw, by stating the roster's `baseFailed`
  // list; they leave `baseTierGreen` off, and their base legs go where their rig sends them.
  const baseGreen = o.tierGreenAtBase === true;
  let gateRecordSeen: Record<string, unknown> | undefined;
  // The re-gate's own tier answer: the confirmation run of the round's head exits 0, which is what
  // tells the gate the round repaired the tier. A base arm never counts toward it.
  let asks = 0;
  const exec = async (cmd: string, opts: Record<string, unknown> = {}): Promise<unknown> => {
    if (cmd === "git") return gitExec(cmd, opts);
    await new Promise((r) => setTimeout(r, 10));
    if (o.repairedTier === true && ++asks > 2) return { stdout: "repaired\n", stderr: "" };
    // The rows that ask for a tier's red name the command themselves, so only THAT command reds: a
    // tier the row did not name stays green, which is what leaves a roster or command leg to judge.
    if (o.tierOut !== undefined && cmd !== o.verify?.fast) return { stdout: "", stderr: "" };
    // A red tier prints what it died of: the gate's tail is built from the stream, so a red whose
    // output is empty is a red the gate cannot say anything about.
    return throwTier(o.tierOut ?? `${cmd}: refused`);
  };
  // A tier's red is only the RUN's if the gate's own baseline probe passes it at the base, so a row that
  // buys a round on a tier asks for green there. `gateExec` is the harness's one answer to that question
  // — the probe's tree is a checkout the fixture's git cannot provision on request.
  const gateExecutor = baseGreen
    ? (gateExec({ exec: exec as never }) as unknown as (
        cmd: string,
        opts?: Record<string, unknown>,
      ) => Promise<unknown>)
    : exec;
  // The gate's own answer, read off the same object the step's return carries: what the record BUILDER
  // kept is a separate question from what the gate judged, and a row that asks about the tier needs the
  // two of them rather than one collapsed into the other.
  let gateRecord: Record<string, unknown> | undefined;
  const ran = await withEnv(
    { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1", PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "1" },
    () =>
      runDirectCase({
        turns: [{ writes: BROKEN }, ...(o.fixTurn === undefined ? [] : [o.fixTurn])],
        directFirst: true,
        maxChildren: 3,
        ...(o.buildAttempts === undefined ? {} : { buildAttempts: o.buildAttempts }),
        telemetryGate: {
          verify: o.verify ?? {
            fast: "true",
            full: "true",
            test: "pytest -q {file}",
            testGlob: "*_test.ts",
          },
          testDir: "tests",
        },
        telemetry: {
          exec: gateExecutor,
          loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base),
          fetchIssueBody: async () => ON_SPEC_BODY,
        },
        suiteFiles: suiteFilesOf("tests/retry_test.ts"),
      }),
  );
  scripted = undefined;
  gateRecord = gateRecordSeen;
  const steps = ran.result.run.steps;
  const oc = steps.find((s) => s.state === "direct")?.outcome;
  return {
    kind: oc?.kind,
    dispatches: (oc?.dispatches as unknown[] | undefined)?.length ?? 0,
    head: oc?.directHead,
    verdict: oc?.directVerify?.verdict,
    reason: oc?.directVerify?.reason,
    newlyFailing: oc?.directVerify?.newlyFailing,
    tierRed: oc?.directVerify?.tierRed,
    gateRecord,
    rosterFailedNamed: (oc?.projectRoster as { failed?: unknown } | undefined)?.failed as
      | number
      | undefined,
    fullCovered:
      typeof oc?.directVerify?.reason === "string" &&
      oc.directVerify.reason.includes("verify.full was not run"),
    newlyFailingTruncated: oc?.directVerify?.newlyFailingTruncated,
    reloaded: ((ran.stateFile.steps as { state: string; outcome?: Record<string, unknown> }[]).find(
      (s) => s.state === "direct",
    )?.outcome?.directVerify ?? {}) as Record<string, unknown>,
    prompts: ran.prompts,
  };
}
