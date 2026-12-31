#!/usr/bin/env bun
/**
 * pi-rukas-headless — run /work cycles without an interactive Pi session
 * (headless S4, #1024). Entry point for `bin/pi-rukas-headless` and for
 * `pi-rukas run`, which execs it.
 *
 *   pi-rukas-headless work-lean <issue> [--json] [--timeout <minutes>] [--merge <allowed|never>]
 *                          [--spec-intake <require|derive>] [--unprepared <draft|refuse>]
 *                          [--verify-full <cmd>] [--verify-test <cmd>]
 *                          [--verify-roster <cmd>] [--test-dir <dir> --test-glob <glob>]
 *
 * `work` runs the lean engine through the supervised composition below (#2837).
 *
 *   pi-rukas-headless plan | research | agents-md | lens-review | wiki …
 *
 * `--continue-pr` (#1468) continues the issue's open pull request instead of
 * stopping on it, so it takes exactly one issue.
 *   pi-rukas-headless plan | research | agents-md | lens-review | work-lean | wiki …
 *
 * `work-lean <issue>` (#1883) runs the lean engine's phase-1 pipeline once and
 * exits with the code its own step log stamped.
 *
 * The S6 subcommands run their pipelines on a headless DriverHost: their
 * flags and exit codes are documented in their own modules (plan.ts,
 * research.ts, agents-md.ts, lens-review.ts, wiki.ts), and each always prints one JSON
 * document on stdout.
 *
 * stderr: NDJSON v1 progress lines (ndjson.ts), and nothing else: the driver's
 * own plain-text diagnostics are rerouted as `log` lines (stderr.ts, #1370).
 * stdout: one summary line, or with --json exactly one JSON document. The exit code is derived from the
 * state file (exit-code.ts).
 *
 * Ctrl-C (SIGINT) and SIGTERM interrupt a run: every child the driver started is
 * killed with its process group. Interactive /work is unchanged: its
 * children stay in the terminal's group, so Ctrl-C reaches them as before.
 *
 * Both lean verbs run the SAME two tiers — the supervisor (`superviseWork`,
 * #1591) and the result guarantee (#1863) behind the one work-path stdout writer
 * — because both are runners that must answer even when they die without writing
 * their result. The guarantee's `work` callback is `runWorkLeanVerb` and the
 * tiers are owned by `lean-run.ts`. The crash projection (#2836) reads the issue's
 * `.pi/lean-state/` record, so a lean run that died reports the crash its own
 * record describes rather than the `not-started` answer only a genuine absence
 * earns.
 *
 * `work` has no `--merge`: its merge authority comes only from the project's
 * AGENTS.md (judged by the policy judge), as it does for start_work_driver.
 * `work-lean` has one of its own (lean-caller-merge.ts).
 */

import { scrubGitLocation } from "../git-env.ts";
import { repoRootFromFilesystem } from "../git-filesystem.ts";
import { withoutCallerMerge } from "../lean-caller-merge.ts";
import { resolveRepoRoot } from "../repo-root.ts";
import { killLiveProcessGroups } from "../spawn-kill.ts";
import { trace } from "../trace.ts";
import { releaseHeldIntegrationLocks } from "../work-driver-lock.ts";
import { runAgentsMdHeadless } from "./agents-md.ts";
import { readBuildCommit, readBuildVersion } from "./build.ts";
import { buildCapabilities } from "./capabilities.ts";
import { EXIT } from "./exit-code.ts";
import { createVerbHost } from "./host.ts";
import { leanRun } from "./lean-run.ts";
import { runLensReviewVerb } from "./lens-review.ts";
import { runMergeAuditVerb } from "./merge-audit.ts";
import { runMergeCheckVerb } from "./merge-check.ts";
import { runPlanVerb } from "./plan.ts";
import { runResearchVerb } from "./research.ts";
import { type StderrCapture, captureStrayOutput } from "./stderr.ts";
import type { VerbContext, VerbOutcome } from "./verb.ts";
import { runWikiVerb } from "./wiki.ts";
import { runWorkLeanVerb } from "./work-lean.ts";
import { workPathStdout } from "./work-path-stdout.ts";

/** The published verbs (#1021), keyed by verb. `work` and `work-lean` are the
 * same entry (#2837): a second key with identical behaviour, not a second verb.
 * Both are dispatched through `runLeanVerb` — the supervised composition, whose
 * guarantee's `work` arm is `runWorkLeanVerb` — and the entries here are that
 * arm, which is what the roster and `--capabilities` publish. */
const LEAN_VERBS = ["work", "work-lean"] as const;

export const SUBCOMMANDS: Record<string, Subcommand> = {
  // The keys are the published verb names, and the doctrine gate
  // (`tool-name-roster.ts`) reads them as part of the known-tool roster, so
  // the line stays `export const SUBCOMMANDS … = {` — a rewrite that drops
  // the declared type stops the gate's source scan seeing the entries.
  work: runWorkLeanVerb,
  "work-lean": runWorkLeanVerb,
  plan: runPlanVerb,
  research: runResearchVerb,
  "agents-md": runAgentsMdHeadless,
  "lens-review": runLensReviewVerb,
  "merge-audit": runMergeAuditVerb,
  "merge-check": runMergeCheckVerb,
  wiki: runWikiVerb,
};

type Subcommand = (argv: readonly string[], ctx: VerbContext) => Promise<VerbOutcome>;

/**
 * Run one S6 subcommand: NDJSON on stderr through `write`, the JSON document on
 * stdout. `run` defaults to the verb's entry in SUBCOMMANDS; tests pass one
 * that injects their seams.
 *
 * `print` is the ONE stdout writer a verb that owns its document may use. The
 * plain verbs never see it: they return a `doc` and this function prints it,
 * spread over the build fields. The supervised work verbs print their own bytes
 * — answered, refused or crashed — and leave `doc` out, so exactly one of the
 * two paths writes per run.
 */
export async function runSubcommand(
  verb: string,
  argv: readonly string[],
  repoRoot: string,
  write: (line: string) => void,
  run: Subcommand | undefined = Object.hasOwn(SUBCOMMANDS, verb) ? SUBCOMMANDS[verb] : undefined,
): Promise<number> {
  if (!run) throw new Error(`unknown subcommand "${verb}"`);
  const { exitCode, doc } = await run(argv, {
    repoRoot,
    host: createVerbHost(write),
    print: (d) => {
      if (d !== undefined) process.stdout.write(`${JSON.stringify(d)}\n`);
    },
  });
  // A verb that wrote its OWN document (the supervised composition in
  // `lean-run.ts`, whose one-document latch owns stdout) says so by leaving
  // `doc` out, and this prints nothing. `runHeadless` answers with results it
  // built and `withResultGuarantee` prints them; printing a second object here
  // would put two documents on the host's stream — the property #1863 exists to
  // keep. Every other verb returns a `doc` and stays on this path.
  if (doc === undefined) return exitCode;
  const failure = doc?.failure as { reason?: unknown } | undefined;
  const build = {
    buildCommit: readBuildCommit(undefined, {
      allowGit: verb !== "plan" || failure?.reason !== "public-hygiene-refused",
    }),
    buildVersion: readBuildVersion(),
  };
  process.stdout.write(`${JSON.stringify({ ...build, ...doc })}\n`);
  return exitCode;
}

/**
 * The two lean verbs: the supervised composition in `lean-run.ts` (#2837
 * decision (c)), whose guarantee's `work` arm is the lean verb's own entry.
 *
 * They are NOT `SUBCOMMANDS` entries. A plain verb returns a `doc` and
 * `runSubcommand` prints it; a supervised verb owns its document and prints it
 * through the composition's single writer, so it cannot sit on the same path
 * that would print a second copy. `runSubcommand` still drives the in-process
 * arm (the wedge and latch harnesses reach it through `main`), and it refuses
 * outright for a verb name the composition was not built for, so a roster that
 * drifts from this table is an error rather than a silently unsupervised run.
 */
async function runLeanVerb(
  verb: string,
  argv: readonly string[],
  repoRoot: string,
  write: (line: string) => void,
): Promise<number> {
  // The composition is the lean verbs' own; a roster that drifts from this table
  // is an error rather than a silently unsupervised run.
  if (!(LEAN_VERBS as readonly string[]).includes(verb))
    throw new Error(`headless: "${verb}" is not a lean verb`);
  if (!Object.hasOwn(SUBCOMMANDS, verb) || SUBCOMMANDS[verb] !== runWorkLeanVerb)
    throw new Error(`headless: "${verb}" is not the lean entry`);
  return leanRun({
    verb,
    argv,
    repoRoot,
    ctx: {
      repoRoot,
      host: createVerbHost(write),
      // The composition's ONE document writer, behind the process-scoped latch:
      // answered, refused or crashed, the first document is the document.
      print: (d) => {
        if (d !== undefined) workPathStdout(`${JSON.stringify(d)}\n`);
      },
    },
  });
}

export interface ParsedArgs {
  issues: number[];
  restart: boolean;
  continuePr: boolean;
  timeoutMs?: number;
  json: boolean;
}

/** Parse argv after the `work` verb. Returns an `error` rather than throwing. */
export function parseHeadlessArgs(argv: string[]): ParsedArgs | { error: string } {
  const issues: number[] = [];
  let restart = false;
  let continuePr = false;
  let json = false;
  let timeoutMs: number | undefined;
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i] as string;
    if (tok === "--restart") restart = true;
    else if (tok === "--continue-pr") continuePr = true;
    else if (tok === "--json") json = true;
    else if (tok === "--timeout") {
      const v = Number(argv[++i]);
      if (!Number.isFinite(v) || v <= 0) return { error: "--timeout needs minutes > 0" };
      timeoutMs = v * 60_000;
    } else if (/^\d+$/.test(tok)) {
      const n = Number(tok);
      if (n <= 0) return { error: `invalid issue number "${tok}"` };
      issues.push(n);
    } else {
      // S5 (#1025) — there is deliberately no `--merge` (nor `--sandboxed`), and
      // no `--wedge-ms`: a production flag that exists only so a test can trip
      // the wedge is still a test hook in the shipped CLI, and it lets any
      // caller mislabel a merely slow run as wedged. Tests reach the bound
      // through `ResultGuaranteeOpts.wedgeMs` (see
      // smoke-tests/lib/headless-wedge-entry.ts). A flag an agent could pass is
      // a flag an agent could pass, so the rejection is exact and names the
      // argument.
      return { error: `unknown argument "${tok}"` };
    }
  }
  if (issues.length === 0) return { error: "work needs at least one issue number" };
  if (continuePr && issues.length > 1) return { error: "--continue-pr takes one issue" };
  return { issues, restart, continuePr, timeoutMs, json };
}

/** Set once `work` starts; flushed before the process exits. */
let capture: StderrCapture | undefined;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export async function main(argv: readonly string[]): Promise<number> {
  const [verb, ...rest] = argv;
  // #1571 — this process runs the driver without the extension activating:
  // drop an inherited GIT_DIR & co. here too (git-env.ts).
  scrubGitLocation(process.env);
  // `work` and `work-lean` may read the caller's merge word (`--merge`); no
  // other verb's children may inherit it.
  if (verb !== "work" && verb !== "work-lean") {
    withoutCallerMerge(process.env);
  }
  // #1306 — `--capabilities` answers before any cycle, repo or network is
  // touched: the whole point is that a caller checks the build it is about
  // to run without paying for a run. It therefore dispatches before
  // resolveRepoRoot, which is the first place a repo is read.
  if (verb === "--capabilities") {
    process.stdout.write(`${JSON.stringify(buildCapabilities())}\n`);
    return EXIT.merged;
  }
  if (verb !== undefined && Object.hasOwn(SUBCOMMANDS, verb)) {
    capture = captureStrayOutput();
    // Plan hygiene is an entry-point guarantee: even repo-root discovery must
    // not execute git before it has checked the operator's text.
    const repoRoot =
      verb === "plan"
        ? await repoRootFromFilesystem(process.cwd())
        : await resolveRepoRoot(process.cwd());
    return runSubcommand(verb, rest, repoRoot, capture.write);
  }
  if (verb === "work" || verb === "work-lean") {
    capture = captureStrayOutput();
    return runLeanVerb(verb, rest, await resolveRepoRoot(process.cwd()), capture.write);
  }
  const usage = `usage: pi-rukas-headless work-lean <issue> [--json] [--timeout <min>] | ${Object.keys(SUBCOMMANDS).join(" | ")} … | --capabilities\n`;
  process.stderr.write(usage);
  return EXIT.refused;
}

// Run only when executed directly (bun cli.ts ...), never when imported by a
// test. The argv test alone is the whole guard: the SUPERVISED child is NOT
// excluded here, because the supervisor re-spawns THIS file with
// SUPERVISED_ENV=1 as the process that owns the run, and skipping `main()` in
// that child leaves stdout empty — the supervisor can then only project
// `crash — the runner process exited 0 without a result` (#1866 regression).
// Excluding it is not what keeps a run to one document either way: `main()`'s
// supervise arm refuses to re-spawn a child when SUPERVISED_ENV=1, so this
// block calls `main()` exactly once per process, and the process-scoped latch
// in `work-path-stdout.ts` refuses any second document outright.
const invokedDirectly = process.argv[1]?.endsWith("cli.ts") === true;
if (invokedDirectly) {
  // The wedge bound is NOT a flag. It is a reporting backstop, and a caller
  // that could pass it could make a merely slow cycle report `driver-wedged`;
  // tests inject it through `ResultGuaranteeOpts.wedgeMs` instead. `main` is
  // exported for exactly that (see smoke-tests/lib/headless-wedge-entry.ts).
  main(process.argv.slice(2))
    .catch((err: unknown) => {
      process.stdout.write(
        `${JSON.stringify({ error: { code: "crash", message: errorMessage(err) } })}\n`,
      );
      return EXIT.crash;
    })
    .then(async (code) => {
      // process.exit skips every pending finally: release the locks first.
      releaseHeldIntegrationLocks();
      killLiveProcessGroups();
      capture?.flush();
      // #1863 — flush stdout before forcing the exit. `process.exit` truncates
      // anything still buffered: piped stdout — which is every host that runs
      // this — is asynchronous on POSIX, so a result document written moments
      // before was silently dropped and the host reported `exited 30 without a
      // result` for a run that HAD printed one. Measured with `| head`, which is
      // how a harness captures a document: the field symptom, reproduced by a
      // one-character change to how the output is read. When stdout is a TTY the
      // write is synchronous and the drain is a no-op.
      await new Promise<void>((drain) => {
        if (process.stdout.writableLength === 0) return drain();
        process.stdout.write("", () => drain());
      });
      process.exit(code);
    });
}
