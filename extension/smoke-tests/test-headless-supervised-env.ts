#!/usr/bin/env bun
/**
 * #2837 (B3) — `PI_ENSEMBLE_HEADLESS_SUPERVISED` is read by BOTH supervised
 * compositions, and each of them reads it exactly once, at the tier choice.
 *
 * The env is the only thing that says whether this process is the supervisor or
 * the child that owns the run. Get it wrong in either direction and the failure
 * is silent in the field: always-supervise means the supervised child spawns a
 * second child and re-enters the tier forever, and ignore-the-env means the
 * child runs no guarantee at all — the empty-stdout shape #1863 was filed for.
 * Neither can be seen from prose, so both tiers are driven here with their
 * supervisor and guarantee tiers injected, once with the env set and once with it
 * unset, and the assertion is WHICH TIER RAN rather than what a comment claims.
 *
 * No process is ever spawned: the two tiers are the injection points
 * `classicRun` and `leanRun` publish (the classic pair is the mirror the lean
 * composition already had, added so the classic env read is observable the same
 * way).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { classicRun } from "../src/headless/classic-run.ts";
import type { ClassicRunArgs } from "../src/headless/classic-run.ts";
import { EXIT } from "../src/headless/exit-code.ts";
import { leanRun } from "../src/headless/lean-run.ts";
import type { GuaranteeInvocation, SuperviseInvocation } from "../src/headless/lean-run.ts";
import { SUPERVISED_ENV } from "../src/headless/supervise.ts";
import type { VerbContext } from "../src/headless/verb.ts";
import type { LeanRunOutcome } from "../src/headless/work-lean.ts";
import { INITIAL_COUNTERS } from "../src/lean/state.ts";

let exit = 0;
function assert(cond: boolean, msg: string, extra?: unknown) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}${extra === undefined ? "" : ` (got ${JSON.stringify(extra)})`}`);
    exit = 1;
  }
}

const repoRoot = await mkdtemp(path.join(tmpdir(), "supervised-env-"));

/** The classic tier's argv: one issue, JSON mode, nothing else. */
const classicArgs = (root: string): ClassicRunArgs => ({
  issues: [7],
  restart: false,
  continuePr: false,
  json: true,
  repoRoot: root,
});

/** What a run of one composition recorded about the tiers it was asked to use. */
interface Tiers {
  supervise?: SuperviseInvocation;
  guarantee?: GuaranteeInvocation;
  /** How many times the guarantee's `work` arm was asked to run the driver. */
  workCalls: number;
}

/** Drive `classicRun` with both tiers recorded and neither of them real. */
async function driveClassic(root: string): Promise<Tiers & { code: number }> {
  const tiers: Tiers = { workCalls: 0 };
  const code = await classicRun({
    args: classicArgs(root),
    writeNdjson: () => undefined,
    write: () => undefined,
    supervise: (o) => {
      tiers.supervise = o;
      return EXIT.merged;
    },
    guarantee: async (o) => {
      tiers.guarantee = o;
      tiers.workCalls++;
      // The tier is RECORDED, not reproduced: this case pins which arm the env
      // chose. What the guarantee does with the arm it has is
      // `test-headless-runner-result-document.ts`'s contract, and the real
      // guarantee is never asked to run the classic driver from here.
      void o;
      return EXIT.merged;
    },
  });
  return { ...tiers, code };
}

/** The engine answer the lean verb's guarantee arm would receive from a real run. */
const leanOutcome = (): LeanRunOutcome => ({
  summary: "work-lean #7: landed (exit 0)",
  result: {
    code: 0,
    state: "landed",
    run: {
      schema: 1,
      issue: 7,
      version: "0.0.0-test",
      models: {},
      baseSha: "feedbeef1234567890feedbeef1234567890abcd",
      branch: "feature/issue-7-thing",
      state: "landed",
      counters: { ...INITIAL_COUNTERS, buildAttempts: 1, reviewDone: false, draft: false },
      steps: [],
      result: { code: 0, reason: "because" },
    },
  },
});

/** Drive `leanRun` with both tiers recorded and neither of them real. */
async function driveLean(root: string): Promise<Tiers & { code: number }> {
  const tiers: Tiers = { workCalls: 0 };
  const ctx: VerbContext = {
    repoRoot: root,
    host: { sendUserMessage: () => undefined, emit: () => undefined },
    print: () => undefined,
  };
  const code = await leanRun({
    verb: "work",
    argv: ["7", "--json"],
    repoRoot: root,
    ctx,
    write: () => undefined,
    run: async () => leanOutcome(),
    supervise: (o) => {
      tiers.supervise = o;
      return EXIT.merged;
    },
    guarantee: async (o) => {
      tiers.guarantee = o;
      tiers.workCalls++;
      await o.work();
      return EXIT.merged;
    },
  });
  return { ...tiers, code };
}

try {
  for (const [name, drive] of [
    ["classic", driveClassic],
    ["lean", driveLean],
  ] as const) {
    // ── The shipped default: env unset, so this process is the SUPERVISOR and
    // the child owns the run. A tier that ignored the env would take the
    // in-process arm here and run a cycle the host never asked this process for.
    delete process.env[SUPERVISED_ENV];
    const parent = await drive(repoRoot);
    assert(
      parent.supervise !== undefined && parent.guarantee === undefined,
      `${name}: with ${SUPERVISED_ENV} unset the supervisor tier is taken and no guarantee runs in this process`,
      { supervise: parent.supervise !== undefined, guarantee: parent.guarantee !== undefined },
    );
    assert(
      parent.workCalls === 0 && parent.code === EXIT.merged,
      `${name}: the parent tier runs no driver of its own — the child does`,
      { workCalls: parent.workCalls, code: parent.code },
    );
    assert(
      parent.supervise?.json === true &&
        JSON.stringify(parent.supervise?.issues) === JSON.stringify([7]) &&
        parent.supervise?.repoRoot === repoRoot,
      `${name}: the supervisor is told this run's repo, issues and mode`,
      parent.supervise,
    );
    assert(
      Array.isArray(parent.supervise?.command) && parent.supervise.command.length > 2,
      `${name}: the re-spawn is a command, not an empty argv`,
      parent.supervise?.command,
    );

    // ── `=1` means "this process IS the supervised child": the guarantee tier,
    // and no re-spawn. A tier that ignored the env would spawn a child here —
    // unbounded re-entry, and the run would never be owned by anyone.
    process.env[SUPERVISED_ENV] = "1";
    const child = await drive(repoRoot);
    assert(
      child.guarantee !== undefined && child.supervise === undefined,
      `${name}: with ${SUPERVISED_ENV}=1 the guarantee tier runs and no child is re-spawned`,
      { supervise: child.supervise !== undefined, guarantee: child.guarantee !== undefined },
    );
    assert(
      child.code === EXIT.merged,
      `${name}: the in-process arm returns the code the guarantee answered with`,
      child.code,
    );
    if (name === "lean") {
      // The lean tier's guarantee arm is the one the composition owns (it calls
      // the lean verb, whose engine is injected), so the drive can prove the arm
      // was actually asked to run the engine rather than merely configured.
      assert(
        child.workCalls === 1,
        `${name}: the guarantee's work arm was asked to run the engine once`,
        child.workCalls,
      );
    }
    delete process.env[SUPERVISED_ENV];

    // ── A value that is not `1` is not "already supervised": the env is read as
    // the exact flag it documents, and any other spelling leaves the operator's
    // runs supervised.
    process.env[SUPERVISED_ENV] = "true";
    const odd = await drive(repoRoot);
    assert(
      odd.supervise !== undefined && odd.guarantee === undefined,
      `${name}: ${SUPERVISED_ENV}=true is not the flag — the supervisor tier still runs`,
      { supervise: odd.supervise !== undefined, guarantee: odd.guarantee !== undefined },
    );
    delete process.env[SUPERVISED_ENV];

    // ── The caller that owns the stream says which arm it is, and the env does
    // not overrule it: the wedge harness's child is itself, and an env write from
    // an unrelated host process must not make it spawn a grandchild.
    process.env[SUPERVISED_ENV] = "1";
    const forced = name === "classic" ? await driveClassicForced(repoRoot, false) : undefined;
    if (forced !== undefined) {
      assert(
        forced.supervise !== undefined && forced.guarantee === undefined,
        `classic: an explicit supervised: false runs the supervisor tier even with ${SUPERVISED_ENV}=1`,
        { supervise: forced.supervise !== undefined, guarantee: forced.guarantee !== undefined },
      );
    }
    delete process.env[SUPERVISED_ENV];
  }
} finally {
  delete process.env[SUPERVISED_ENV];
  await rm(repoRoot, { recursive: true, force: true });
}

/** The classic tier driven with its `supervised` switch set by the caller. */
async function driveClassicForced(
  root: string,
  supervised: boolean,
): Promise<Tiers & { code: number }> {
  const tiers: Tiers = { workCalls: 0 };
  const code = await classicRun({
    args: classicArgs(root),
    writeNdjson: () => undefined,
    write: () => undefined,
    supervised,
    supervise: (o) => {
      tiers.supervise = o;
      return EXIT.merged;
    },
    guarantee: async (o) => {
      tiers.guarantee = o;
      tiers.workCalls++;
      void o;
      return EXIT.merged;
    },
  });
  return { ...tiers, code };
}

process.exit(exit);
