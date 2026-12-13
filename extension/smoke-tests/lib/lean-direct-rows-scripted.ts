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
  /** Answer the project's tier commands GREEN in the base probe's own throwaway checkout, so a red tier at
   *  head is the run's judgement rather than an excuse the mainline authored. This is `runDirectCase`'s
   *  `baseTierGreen`: it wraps the gate's executor in `gateExec`, the harness's one answer to "was the
   *  tier green where the base was checked out". A row that buys a round on a tier always asks for it. */
  tierGreenAtBase?: boolean;
  /** The base probe's own answer, read off `baseTierGreen`. */
  /** The fix round's re-gate answers the tier's confirmation run green, so the round's head reads as
   *  repaired — without it the scripted row's tier stays red through the re-gate and floods the reason. */
  repairedTier?: boolean;
  /** Rounds already billed. */
  buildAttempts?: number;
}): Promise<ScriptedGateRun> {
  scripted = o.roster as unknown as ProjectRosterOutcome;
  // The rows that bring their own scripted roster own what the base saw through the roster's `baseFailed`
  // list; a row that buys a round on a tier asks for the tier's own base probe to answer green.
  const baseGreen = o.tierGreenAtBase === true;
  // The rig answers the project's commands the way the driver's own stub does: a leg is red by REJECTING
  // with a numeric `code` (what `execp` does for a non-zero exit) and green by RESOLVING with one
  // (`code: 0`). Resolving without a code is not green — it is the shape of a kill or an overflow, which
  // the gate reads as "nobody observed the work" and records as a refusal, not a verdict.
  //
  // The tier's asks come in a fixed order, so the count says which one this is. The gate runs TWICE per
  // round (the attempt's gate, then the re-gate after the fold), and each pass asks a red tier twice —
  // its run, then the confirmation that decides whether the red repeats:
  //   1, 3  the tier at head, and its flake confirmation → red. A clean confirmation excuses the tier as
  //         a flake, the gate never reaches its base probe, and the red is never attributed.
  //   2, 4  the base probe's ask → green, which is what makes the head's red the RUN'S (`gateExec` answers
  //         this one and this executor never sees it; counted here because it is the tier's third ask).
  //   5     the re-gate's run at the head the round left → clean, which is the round's repair.
  // Counting the tier's own asks (not the tree) is what separates them: the fixture's git cannot provision
  // the probe's checkout, so the probe never reaches this executor.
  let tierAsks = 0;
  const exec = async (cmd: string, opts: Record<string, unknown> = {}): Promise<unknown> => {
    if (cmd === "git") return gitExec(cmd, opts);
    await new Promise((r) => setTimeout(r, 10));
    // Only the command the row named reds — the tier whose tail the brief must carry. Every other leg
    // (the `full` tier, the roster's runner) answers green, so the tier is the ONLY red the gate sees.
    if (o.tierOut === undefined || cmd !== o.verify?.fast)
      return { code: 0, stdout: "", stderr: "" };
    // The fifth ask of the tier is the re-gate's, at the head the fix round left: clean, because the
    // round's child repaired the tier. Everything before it is the attempt's gate judging the same red.
    if (++tierAsks === 5) return { code: 0, stdout: "repaired\n", stderr: "" };
    // A red tier prints what it died of: the gate's tail is built from the stream, so a red whose
    // output is empty is a red the gate cannot say anything about.
    return throwTier(o.tierOut);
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
          verify: o.verify ?? {
            fast: "true",
            full: "true",
            test: "pytest -q {file}",
            testGlob: "*_test.ts",
          },
          testDir: "tests",
        },
        telemetry: {
          exec,
          loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base),
          fetchIssueBody: async () => ON_SPEC_BODY,
        },
        // The harness's one answer to "was this tier green where the base was checked out": `runDirectCase`
        // wraps the gate's executor in `gateExec`, which answers the probe's own checkout green and lets
        // every other ask through to `exec` above. Without it a tier's red has no base reading, and the
        // gate can neither excuse it nor charge it to the run.
        ...(baseGreen ? { baseTierGreen: true } : {}),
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
    tierRed: oc?.directVerify?.tierRed,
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
