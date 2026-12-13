/**
 * lib/lean-direct-gate-driver — the direct step driven over a project whose suite grades the child's own
 * bytes, for the rows whose red must be a fact about the work rather than about a stub.
 *
 * `gate()` in `lean-direct-gate-harness.ts` answers the project's command leg by leg, which is the right
 * rig for a row about RUN COUNTS. It is the wrong rig for a row about the gate's WALL or about a roster
 * switched off: a stubbed leg never notices a clock (`lean-direct-gate-wall.ts` reads the run's `now`),
 * and a row whose red came from an answer could state a verdict the tree contradicts. So these rows give
 * the project a suite that reads the source the child writes — green while the marker is absent, red
 * while it stands — and ask nothing of the stub at all. The suite is the harness's own
 * `lib/lean-direct-suite.ts` runner plus the seeded test scripts, run by the real executor.
 *
 * The seams are the ones `gate()` wires: the production config loader, the harness's isolated git, and the
 * on-arm recording forge.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../../src/exec.ts";
import { loadWorkConfig } from "../../src/lean/config.ts";
import { withEnv } from "./env-scope.ts";
import { gitExec } from "./lean-direct-git.ts";
import { BROKEN, GREPED_BASE_EXECUTABLE, GREPED_BASE_FILES, GREPED_SUITE, SOURCE } from "./lean-direct-greped-suite.ts";
import type { Answer, Leg } from "./lean-direct-gate-harness.ts";
import { FULL } from "./lean-direct-gate-harness.ts";
import { ON_SPEC_BODY, runDirectCase } from "./lean-direct-on-arm.ts";
import type { ChildTurn } from "./lean-direct-child-turn.ts";
import { suiteFile } from "./lean-direct-suite.ts";
import { PROJECT_SUITE, SOURCE_WRITE, suiteFilesOf } from "./lean-direct-rows.ts";

/** What the build attempt leaves on the tree, and what a repair leaves. Exported for the rows. */
export { BROKEN, REPAIRED } from "./lean-direct-greped-suite.ts";

/** What one drive read. */
export interface DrivenGate {
  kind?: string;
  dispatches: number;
  head?: string;
  verdict?: string;
  reason?: string;
  newlyFailing?: string[];
  wallCut?: boolean;
  prompts: string[];
  /** The worktree the run owns, so a row can read what the delivered head holds. */
  wt: string;
  /** Every project leg the gate paid for, in order — `roster@head`, `tier@head`, … */
  runs: string;
}

/**
 * The same drive, for a mutated COPY of the step run in a child process (`lib/lean-direct-fix-mutants.ts`).
 *
 * The copy reads its own state file and writes its own temp repo, so no ambient ensemble variable may
 * reach it: the role, the review ledger path, the forge socket and the child tmp redirect all come from
 * the parent's environment, and a copied harness that obeyed them would drive the wrong session's
 * records. The scrub is the census's list, applied here rather than in the parent, so a copy launched by
 * any route gets it.
 */
export async function driveMutant(o: {
  turns?: ChildTurn[];
  /** Drive the project's command leg through the shared stub, red on the tier and clean on the per-test
   *  roster — the tier-only red the shipped row (4a) stages. The mutant that removes the skip rule must
   *  be shown the SAME red the shipped row says buys nobody. */
  tierOnly?: boolean;
}): Promise<{
  kind?: string;
  dispatches: number;
  verdict?: string;
  newlyFailing?: string[];
  prompts: string[];
  head?: string;
  recordVerdict?: string;
  recordNewlyFailing?: string[];
}> {
  const ran = await runDirectCaseMutant(o);
  const oc = ran.result.run.steps.find((s) => s.state === "direct")?.outcome;
  const saved = (ran.stateFile.steps as { state: string; outcome?: Record<string, unknown> }[]).find(
    (s) => s.state === "direct",
  )?.outcome?.directVerify as Record<string, unknown> | undefined;
  return {
    kind: oc?.kind,
    dispatches: (oc?.dispatches as unknown[] | undefined)?.length ?? 0,
    head: oc?.directHead,
    verdict: oc?.directVerify?.verdict,
    newlyFailing: oc?.directVerify?.newlyFailing,
    prompts: ran.prompts,
    recordVerdict: saved?.verdict as string | undefined,
    recordNewlyFailing: saved?.newlyFailing as string[] | undefined,
  };
}

/**
 * The gate's leg stub as a telemetry bundle, for a drive that stages a tier-only red — the rig row
 * (4a) of `test-lean-direct-own-gate-fix-round.ts` uses, exported so the mutant that removes the skip
 * rule is shown the SAME red the shipped row says buys nobody. Same rig, opposite verdict: the pair is
 * the evidence that the rule does the refusing.
 */
export function gateStub(
  answers: Partial<Record<Leg, Answer>>,
  opts: { verify?: Record<string, string>; fixTurn?: ChildTurn; buildAttempts?: number } = {},
): unknown {
  const seen: string[] = [];
  const gateNamed = (n: string): string => (n.includes("::") ? n : `t::${n}`);
  const exec = async (cmd: string, o: Record<string, unknown> = {}): Promise<unknown> => {
    if (cmd === "git") return gitExec(cmd, o);
    const argv = o.argv as string[] | undefined;
    const cwd = String(o.cwd);
    const kind = argv !== undefined ? "roster" : cmd === "lint" ? "fast" : "full";
    const leg = `${kind}@${cwd.endsWith("-base") ? "base" : "head"}` as Leg;
    seen.push(leg);
    const a = answers[leg] ?? {};
    const report = argv?.find((w) => w.endsWith(".xml"));
    if (report !== undefined && a.failing !== null) {
      const failing = (a.failing ?? []).map(gateNamed);
      const names = [...new Set(["a", "b", ...(a.failing ?? [])])];
      const xml = `<testsuite>${names
        .map((n) => {
          const cut = n.lastIndexOf("::");
          const [classname, name] = cut <= 0 ? ["t", n] : [n.slice(0, cut), n.slice(cut + 2)];
          return failing.includes(gateNamed(n))
            ? `<testcase classname="${classname}" name="${name}"><failure/></testcase>`
            : `<testcase classname="${classname}" name="${name}"/>`;
        })
        .join("")}</testsuite>`;
      writeFileSync(path.resolve(cwd, report.replace(/^--junitxml=/, "")), xml);
    }
    await new Promise((r) => setTimeout(r, 30));
    if ((a.code ?? 0) !== 0)
      throw Object.assign(new Error("red"), {
        code: a.code,
        stdout: a.out ?? "",
        stderr: "",
      });
    return { stdout: a.out ?? "", stderr: "" };
  };
  void seen;
  return {
    exec,
    loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base),
    fetchIssueBody: async () => ON_SPEC_BODY,
  };
}

/** The on-arm drive under the mutant child's scrubbed environment. */
async function runDirectCaseMutant(o: { turns?: ChildTurn[]; tierOnly?: boolean }) {
  const tierOnly = o.tierOnly === true;
  return runDirectCase({
    turns: [
      // The tier-only rig's build attempt writes the harness's own source, as row (4a)'s does; the
      // greped rig's attempt leaves the marker standing, which is what makes the tree's own tests red.
      { writes: tierOnly ? (SOURCE_WRITE as never) : BROKEN },
      ...(o.turns ?? []),
    ] as never[],
    directFirst: true,
    maxChildren: 3,
    telemetryGate: {
      verify: tierOnly
        ? {
            // Row (4a)'s own commands: the fast tier is the leg that reds, the roster still runs the
            // project's suite, which holds the bytes the attempt wrote and stays green.
            fast: "lint",
            full: FULL,
            test: "pytest -q {file}",
            testGlob: "*_test.ts",
          }
        : GREPED_SUITE,
      testDir: "tests",
    },
    telemetry: tierOnly
      ? gateStub({
          "fast@head": { code: 1, failing: null, out: "E501 line too long" },
          "fast@base": { code: 0, failing: [] },
        })
      : {
          exec: async (cmd: string, opts: Record<string, unknown> = {}): Promise<unknown> => {
            if (cmd === "git") return gitExec(cmd, opts);
            return execp(cmd, {
              cwd: String(opts.cwd),
              timeout: 60_000,
              maxBuffer: 4 * 1024 * 1024,
              ...(opts.argv === undefined ? {} : { argv: opts.argv as string[] }),
              ...(opts.killGroup === true ? { killGroup: true } : {}),
              ...(opts.env === undefined ? {} : { env: opts.env as NodeJS.ProcessEnv }),
            });
          },
          loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base),
          fetchIssueBody: async () => ON_SPEC_BODY,
        },
    suiteFiles: suiteFilesOf("tests/retry_test.ts"),
    baseFiles: {
      ...GREPED_BASE_FILES,
      ...Object.fromEntries([suiteFile("run-all.sh")]),
    },
    baseExecutable: [...GREPED_BASE_EXECUTABLE, "run-all.sh"],
  });
}

/**
 * Drive one visit: the build attempt writes BROKEN, and any further turn writes what the row says.
 *
 * The row states the wall, the roster switch and the rounds already billed — never the verdict, which is
 * what the tree's own tests say about the bytes the child left.
 */
export async function driveGate(o: {
  /** Every child after the build attempt; `[]` is a run that buys no round by construction. */
  turns?: ChildTurn[];
  /** The gate's wall, in ms — the env knob `lean-direct-gate-wall.ts` reads at call time. */
  wallMs?: string;
  /** The project roster switch (`PI_ENSEMBLE_LEAN_PROJECT_ROSTER`); rows leave it on, and the row
   *  about a run with no roster at all names it off. */
  roster?: boolean;
  /** Rounds the table had already billed when the visit started. */
  buildAttempts?: number;
  /** The project's own verify config, as its `.pi/work.json` would carry it. The default is the
   *  greped suite: tiers and roster all ask the tree's own runner. */
  verify?: Record<string, string>;
  /** Files the base commit carries besides the harness's own suite. */
  suiteFiles?: string[];
  /** The row whose BASE commit already carries the marker the project's test greps for: the run's own
   *  write changes no test's colour, so the roster has no own-change set and the gate's red is one the
   *  base authored. */
  brokenBase?: boolean;
  /** Bytes the build attempt leaves in a file of its own, so a broken-base row has something to fold
   *  beyond the marker the base commit already held. */
  extra?: string;
}): Promise<DrivenGate> {
  const seen: string[] = [];
  const greped = o.suiteFiles === undefined && o.verify === undefined;
  const exec = async (cmd: string, opts: Record<string, unknown> = {}): Promise<unknown> => {
    if (cmd === "git") return gitExec(cmd, opts);
    // An `argv` ask is the roster's per-test report run; a bare command is a tier.
    seen.push(
      `${opts.argv !== undefined ? "roster" : "tier"}@${String(opts.cwd).endsWith("-base") ? "base" : "head"}`,
    );
    // The project's own command, run for real: the tier's exit and the roster's report are what the
    // suite's scripts say, so the gate's verdict follows the child's bytes. The legs pass `killGroup`
    // and a scrubbed `env` (the roster's and the base probe's own); a shim that drops them turns a
    // killed roster into a hang, so the call forwards what it was given.
    return execp(cmd, {
      cwd: String(opts.cwd),
      timeout: 60_000,
      maxBuffer: 4 * 1024 * 1024,
      ...(opts.argv === undefined ? {} : { argv: opts.argv as string[] }),
      ...(opts.killGroup === true ? { killGroup: true } : {}),
      ...(opts.env === undefined ? {} : { env: opts.env as NodeJS.ProcessEnv }),
    });
  };
  const ran = await withEnv(
    {
      PI_ENSEMBLE_LEAN_DIRECT_FIRST: "1",
      PI_ENSEMBLE_LEAN_PROJECT_ROSTER: o.roster === false ? "0" : "1",
      ...(o.wallMs === undefined ? {} : { PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: o.wallMs }),
    },
    () =>
      runDirectCase({
        turns: [
          {
            writes: {
              ...BROKEN,
              ...(o.extra === undefined ? {} : { "src/own.ts": o.extra }),
            },
          },
          ...(o.turns ?? []),
        ] as never[],
        directFirst: true,
        maxChildren: 3,
        ...(o.buildAttempts === undefined ? {} : { buildAttempts: o.buildAttempts }),
        telemetryGate: {
          verify: o.verify ?? (greped ? GREPED_SUITE : PROJECT_SUITE),
          testDir: "tests",
        },
        telemetry: {
          exec,
          loadConfig: (root: string, base: string) => loadWorkConfig(execp, root, base),
          fetchIssueBody: async () => ON_SPEC_BODY,
        },
        ...(o.suiteFiles === undefined
          ? { suiteFiles: suiteFilesOf("tests/retry_test.ts") }
          : { suiteFiles: o.suiteFiles }),
        ...(greped
          ? {
              // The base checkout is the one the base probe checks out, and a bare worktree carries
              // tracked files only — so the runner both legs call has to be COMMITTED there, not just
              // mode-set. A row that passes its own `suiteFiles` supplies its own runner.
              baseFiles: {
                ...GREPED_BASE_FILES,
                // The row whose base already carried the failing marker: the source at the base commit
                // is the BROKEN one, so the base run failed what the head run fails and the roster
                // cannot charge any of it to this run.
                ...(o.brokenBase === true
                  ? {
                      // The BROKEN write is a {rel, contents} map; the base commit is a file map.
                      [SOURCE]: Object.values(BROKEN)[0] ?? "",
                    }
                  : {}),
                ...Object.fromEntries([suiteFile("run-all.sh")]),
              },
              baseExecutable: [...GREPED_BASE_EXECUTABLE, "run-all.sh"],
            }
          : {}),
      }),
  );
  const oc = ran.result.run.steps.find((s) => s.state === "direct")?.outcome;
  return {
    kind: oc?.kind,
    dispatches: (oc?.dispatches as unknown[] | undefined)?.length ?? 0,
    head: oc?.directHead,
    verdict: oc?.directVerify?.verdict,
    reason: oc?.directVerify?.reason,
    newlyFailing: oc?.directVerify?.newlyFailing,
    wallCut: oc?.directVerify?.wallCut === true,
    prompts: ran.prompts,
    wt: ran.wt,
    runs: seen.join(" "),
  };
}
