/**
 * headless/classic-run — the classic driver's supervised composition, in one
 * place (#2837).
 *
 * `main` in `cli.ts` carried this body while `work` meant the classic driver. It
 * now belongs to `work-classic`, and `main` keeps one dispatch rule — everything
 * in `SUBCOMMANDS` goes through `runSubcommand`. One owner for the composition
 * means the two tiers cannot disagree about which stdout sink is the host's (the
 * property #1863 was filed for), and the wedge harness
 * (`smoke-tests/lib/headless-wedge-entry.ts`) injects its bound around the SAME
 * function rather than around a copy of it.
 *
 * The three things a classic run cannot do without:
 *
 *   - the supervise tier (#1591): a runner that dies natively writes nothing, so
 *     the supervisor re-spawns the entry and projects each issue from its
 *     `.pi/work-state/` file;
 *   - the result guarantee (#1863): exactly one document on every path, wedged
 *     driver included, the wedge projected from the same state files;
 *   - the one work-path stdout writer: the document goes to the real stdout and
 *     stray `console`/`trace` bytes are rerouted as NDJSON `log` lines (#1370).
 *
 * Exit 20 (`aborted`) and 21 (`interrupted`) are reachable only through this
 * composition — the signal contract and multi-issue grouping live in
 * `runHeadless`, which the lean verbs do not call. The guarantee's `work` arm is
 * where the two engines differ: this composition calls `runHeadless`, the lean
 * one (`lean-run.ts`) calls the lean verb entry whose engine is `runWorkLean`.
 */

import { withoutCallerMerge } from "../lean-caller-merge.ts";
import type { ParsedArgs } from "./cli.ts";
import { withResultGuarantee } from "./ensure-result.ts";
import { EXIT } from "./exit-code.ts";
import type { GuaranteeInvocation } from "./lean-run.ts";
import { runHeadless } from "./run.ts";
import { type StderrCapture, captureStrayOutput } from "./stderr.ts";
import { SUPERVISED_ENV, type SuperviseOptions, superviseWork } from "./supervise.ts";
import { workPathStdout } from "./work-path-stdout.ts";

/** The argv `runHeadless` needs, plus the repo root this run works in. */
export interface ClassicRunArgs extends ParsedArgs {
  repoRoot: string;
}

export interface ClassicRunOptions {
  /** The classic verb's parsed argv (multi-issue, restart, continuePr, timeout). */
  args: ClassicRunArgs;
  /** Where this tier's NDJSON progress lines go (stderr through the capture). */
  writeNdjson: (line: string) => void;
  /** Injected by a test so it observes its own stream; the host's stdout otherwise. */
  write?: (s: string) => void;
  /**
   * Run the driver in this process instead of a supervised child. `undefined`
   * reads `SUPERVISED_ENV`, which is how the shipped CLI decides; a caller that
   * owns the stream (the wedge harness, whose child is itself) says so.
   */
  supervised?: boolean;
  /** @internal Test-only wedge bound; see `ResultGuaranteeOpts.wedgeMs`. */
  wedgeMs?: number;
  /** The supervised child's argv; defaults to re-running this CLI as `work-classic`. */
  command?: (args: ClassicRunArgs) => string[];
  /**
   * @internal The supervisor tier — injectable so a test never spawns a child.
   *
   * The mirror of `leanRun`'s `supervise` option, for the same reason: the
   * shipped CLI decides between the two tiers from `SUPERVISED_ENV` alone, and a
   * tier that could not be observed could be silently the wrong one. A case
   * injects this, drives one argv with the env set and one with it unset, and
   * sees which arm ran without a process being spawned.
   */
  supervise?: (opts: SuperviseInvocation) => Promise<number> | number;
  /**
   * @internal The guarantee tier — injectable so a test drives the classic arm
   * itself instead of running the driver. The mirror of `leanRun`'s `guarantee`:
   * with it, a case sees the tier the env chose without a cycle starting.
   */
  guarantee?: (opts: GuaranteeInvocation) => Promise<number>;
}

/** What the supervisor tier is asked to supervise — the same shape the lean tier is. */
export type SuperviseInvocation = Pick<
  SuperviseOptions,
  "repoRoot" | "issues" | "json" | "command" | "engine"
>;

/**
 * Run one classic cycle: supervise (unless already supervised), then the
 * guarantee, and return the process exit code.
 *
 * `runHeadless` is unchanged and stays the body of the guarantee's `work` arm:
 * its signal handling and grouping are the classic verb's contract, so the
 * supervisor's crash projection and the wedge projection both keep reading
 * `.pi/work-state/` exactly as they did when `work` was the classic verb.
 */
export async function classicRun(opts: ClassicRunOptions): Promise<number> {
  const { args } = opts;
  const supervised = opts.supervised ?? process.env[SUPERVISED_ENV] === "1";
  if (!supervised) {
    // The child re-spawns THIS entry (or the caller's, for the harness), so no
    // tier has to know which one started the run.
    const supervise = opts.supervise ?? ((o: SuperviseInvocation) => superviseWork({ ...o }));
    return supervise({
      repoRoot: args.repoRoot,
      issues: args.issues,
      json: args.json,
      command:
        opts.command === undefined
          ? [process.execPath, process.argv[1] as string, "work-classic", ...classicArgv(args)]
          : opts.command(args),
    });
  }
  // A caller that owns the stream (a test) owns the NDJSON channel too; the
  // shipped path captures stray bytes so stderr stays NDJSON-only (#1370).
  const cap: StderrCapture =
    opts.write === undefined ? captureStrayOutput() : inertCapture(opts.writeNdjson);
  // A run of the classic driver inherits no lean caller's merge word: the classic
  // verb has no `--merge` and its children get no such grant.
  withoutCallerMerge(process.env);
  const guarantee = opts.guarantee ?? ((o: GuaranteeInvocation) => withResultGuarantee({ ...o }));
  return guarantee({
    json: args.json,
    repoRoot: args.repoRoot,
    issues: args.issues,
    write: opts.write ?? ((s: string) => workPathStdout(s)),
    wedgeMs: opts.wedgeMs,
    // The host budget report rides the document the guarantee writes
    // (`ensure-result.ts`'s machine line), exactly as it did when `main` owned
    // this body — so it is NOT read here, and `RunOutcome` stays the three
    // fields it declares.
    work: () =>
      runHeadless({
        repoRoot: args.repoRoot,
        issues: args.issues,
        restart: args.restart,
        continuePr: args.continuePr,
        timeoutMs: args.timeoutMs,
        write: (line) => {
          cap.write(line);
          opts.writeNdjson(line);
        },
      }),
  });
}

/** A capture that adds nothing: for the caller that owns both streams already. */
function inertCapture(write: (line: string) => void): StderrCapture {
  return { write, flush: () => {}, restore: () => {} };
}

/** The classic verb's argv for a re-spawn: the inverse of `parseHeadlessArgs`. */
export function classicArgv(args: ParsedArgs): string[] {
  const out: string[] = [...args.issues.map(String)];
  if (args.restart) out.push("--restart");
  if (args.continuePr) out.push("--continue-pr");
  if (args.timeoutMs !== undefined) out.push("--timeout", String(args.timeoutMs / 60_000));
  if (args.json) out.push("--json");
  return out;
}
