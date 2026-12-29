/** Headless merge-audit verb: audit merged commits and optionally report faults. */
import { execp } from "../exec.ts";
import { DEFAULT_MERGE_PAUSE_AT, loadWorkConfig } from "../lean/config.ts";
import {
  type AuditDeps,
  type AuditForge,
  AuditReadError,
  type AuditResult,
  auditMainline,
  readAudit,
  reportMergeFaults,
} from "../merge-check/audit.ts";
import { provenReview } from "../merge-check/review.ts";
import { realRun } from "../merge-check/run.ts";
import type { MergeCheckInput } from "../merge-check/types.ts";
import { resolveCycleForge } from "../work-driver-forge-ctx.ts";
import { EXIT } from "./exit-code.ts";
import { type VerbContext, type VerbOutcome, badArguments, parseFlags } from "./verb.ts";

export const MERGE_AUDIT_FLAGS = ["--branch", "--limit", "--report", "--from", "--json"] as const;

export interface MergeAuditSeams extends Partial<AuditDeps> {
  resolveForge?: () => Promise<AuditForge | undefined>;
  loadConfig?: typeof loadWorkConfig;
  now?: () => number;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function crash(err: unknown): VerbOutcome {
  return {
    exitCode: EXIT.crash,
    doc: {
      subcommand: "merge-audit",
      exitCode: EXIT.crash,
      error: { code: "crash", message: message(err) },
    },
  };
}

/** Parse arguments, run the audit, and only then perform an explicitly requested report. */
export async function runMergeAuditVerb(
  argv: readonly string[],
  ctx: VerbContext,
  seams: MergeAuditSeams = {},
): Promise<VerbOutcome> {
  const parsed = parseFlags(argv, {
    bool: ["--report", "--json"],
    value: ["--branch", "--limit", "--from"],
  });
  if ("error" in parsed) return badArguments(parsed.error);
  if (parsed.positional.length > 0)
    return badArguments(`unexpected argument "${parsed.positional[0]}"`);
  const branch = parsed.value.get("--branch");
  const limitText = parsed.value.get("--limit");
  const limit = limitText === undefined ? Number.NaN : Number(limitText);
  const from = parsed.value.get("--from");
  if (branch === undefined || branch === "" || (limitText === undefined) !== (from !== undefined))
    return badArguments("merge-audit needs --branch and one of --limit and --from");
  if (from !== undefined && !parsed.bool.has("--report"))
    return badArguments("--from only reports an earlier result: it needs --report");
  if (from === undefined && (!Number.isInteger(limit) || limit <= 0))
    return badArguments("--limit must be a positive integer");

  const deps: AuditDeps = {
    run: seams.run ?? ((input: MergeCheckInput, tree) => realRun(input, tree, ctx)),
    review: seams.review ?? ((input: MergeCheckInput, tree) => provenReview(input, tree, ctx)),
    makeMergedTree: seams.makeMergedTree,
    openScratchTree: seams.openScratchTree,
    fullFact: seams.fullFact,
  };
  let result: AuditResult;
  try {
    result =
      from === undefined
        ? await auditMainline({ repoRoot: ctx.repoRoot, branch, limit }, deps)
        : await readAudit(ctx.repoRoot, branch, from);
  } catch (err) {
    if (err instanceof AuditReadError) {
      return {
        exitCode: 20,
        doc: {
          subcommand: "merge-audit",
          exitCode: 20,
          error: { code: "unchecked", message: message(err) },
        },
      };
    }
    return crash(err);
  }

  if (parsed.bool.has("--report")) {
    try {
      // A config nobody can read must not keep a fault from being filed, and gets the strictest threshold.
      const config =
        result.tip === undefined
          ? undefined
          : await (seams.loadConfig ?? loadWorkConfig)(execp, ctx.repoRoot, result.tip).catch(
              () => ({ mergePauseAt: 1 }),
            );
      const mergePauseAt = config?.mergePauseAt ?? DEFAULT_MERGE_PAUSE_AT;
      const forge = await (
        seams.resolveForge ?? (() => resolveCycleForge(ctx.repoRoot, { traceLabel: "merge-audit" }))
      )();
      result.report = await reportMergeFaults(
        forge,
        result,
        mergePauseAt,
        seams.now?.() ?? Date.now(),
      );
    } catch (err) {
      result.report = { created: [], duplicates: [], error: message(err) };
    }
  }

  const exitCode =
    result.unchecked.length > 0 || result.report?.error !== undefined
      ? 20
      : result.faults.length > 0
        ? EXIT.handoff
        : EXIT.merged;
  const doc = { subcommand: "merge-audit", exitCode, ...result };
  try {
    ctx.host.sendUserMessage(`merge-audit: exit ${exitCode}`, { deliverAs: "steer" });
  } catch (err) {
    return crash(err);
  }
  return { exitCode, doc };
}
