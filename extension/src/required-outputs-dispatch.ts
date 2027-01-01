/** Dispatch-completion enforcement and the single same-session re-ask for missing labels. */
import type { SpawnOptions } from "./pi-event-shapes.ts";
import {
  type RequiredOutputVerifyDeps,
  captureRequiredOutputBase,
  verifyRequiredOutputs,
} from "./required-outputs-verify.ts";
import {
  type RequiredOutputReport,
  checkRequiredOutputs,
  normaliseRequiredOutputs,
  withRequiredOutputs,
} from "./required-outputs.ts";
import type { DispatchResult, DispatchSpec } from "./types.ts";
import type { WriteFence } from "./write-fence-contract.ts";

/** Arm the report contract and capture its git base before the child can commit. */
export async function withOutputBase(
  spec: DispatchSpec,
  opts: SpawnOptions,
): Promise<{ spec: DispatchSpec; opts: SpawnOptions }> {
  const armed = withRequiredOutputs(spec);
  const base = await captureRequiredOutputBase(armed);
  return {
    spec: armed,
    opts: base === undefined ? opts : { ...opts, requiredOutputBase: base },
  };
}

export interface RequiredOutputReaskArgs {
  result: DispatchResult;
  spec: DispatchSpec;
  missing: string[];
  signal?: AbortSignal;
}

export type RequiredOutputReask = (
  args: RequiredOutputReaskArgs,
) => Promise<DispatchResult | undefined>;

export interface RequiredOutputEnforceOpts {
  reask?: RequiredOutputReask;
  writeFence?: WriteFence;
  childBoundMs?: number;
  timeoutMs?: number;
  workCycleTrust?: boolean;
  cwd?: string;
  /** The dispatch's original HEAD, captured before the child starts. */
  base?: string | null;
  signal?: AbortSignal;
  verify?: RequiredOutputVerifyDeps;
}

function mergeContinuation(original: DispatchResult, continued: DispatchResult): DispatchResult {
  return {
    ...original,
    ...continued,
    // The continuation is the same session and role; a result must not switch roles.
    role: original.role,
    text: continued.text ?? original.text,
    usage: continued.usage ?? original.usage,
    ms: original.ms + (continued.ms ?? 0),
    transcriptPath: continued.transcriptPath ?? original.transcriptPath,
    // The continuation's own process outcome replaces the original cut-off;
    // an absent stop reason is not the original length stop carried forward.
    stopReason: continued.stopReason,
    killCause: continued.killCause,
    errorStop: continued.errorStop,
  };
}

async function defaultReask(
  args: RequiredOutputReaskArgs,
  opts: RequiredOutputEnforceOpts,
): Promise<DispatchResult | undefined> {
  const transcriptPath = args.result.transcriptPath;
  if (transcriptPath === undefined) return undefined;
  const { spawnDeveloperContinuationChild } = await import("./developer-session-continuation.ts");
  const missing =
    args.missing.length === 0 ? "a required labelled section" : args.missing.join(", ");
  const outcome = await spawnDeveloperContinuationChild({
    transcriptPath,
    role: args.spec.role,
    cwd: args.spec.cwd ?? opts.cwd ?? process.cwd(),
    writeFence: opts.writeFence,
    boundMs: opts.childBoundMs ?? opts.timeoutMs ?? 300_000,
    workCycleTrust: opts.workCycleTrust,
    signal: opts.signal,
    prompt: [
      "Your previous final report did not satisfy the harness's required-output contract.",
      `Add the missing labelled section(s): ${missing}. Use the exact ## heading and non-empty content.`,
      "Return the complete final report with every declared section, including sections already present; do not repeat the underlying work.",
      "Finish with `Task complete: required outputs delivered.`",
    ].join("\n"),
  });
  if (!outcome.ok) throw new Error(outcome.reason);
  return {
    ...args.result,
    ok: outcome.ok,
    text: outcome.text,
    ...(outcome.usage === undefined ? {} : { usage: outcome.usage }),
    ms: outcome.ms ?? 0,
    stopReason: outcome.stopReason,
    killCause: undefined,
    errorStop: undefined,
    ...(outcome.transcriptPath === undefined ? {} : { transcriptPath: outcome.transcriptPath }),
  };
}

function canReask(result: DispatchResult, report: RequiredOutputReport): boolean {
  return (
    result.role === "developer" &&
    result.ok === true &&
    result.killCause === undefined &&
    result.errorStop === undefined &&
    result.transcriptPath !== undefined &&
    result.transcriptPath !== "" &&
    (report.status === "missing" ||
      (report.status === "truncated" && report.missing.length > 0))
  );
}

/** Enforce after any spawn wrapper, including reviewer isolation and test doubles. */
export function withRequiredOutputCompletion(
  completion: Promise<DispatchResult>,
  spec: DispatchSpec,
  opts: SpawnOptions,
): Promise<DispatchResult> {
  return completion.then((result) =>
    enforceRequiredOutputs(result, spec, {
      cwd: spec.cwd ?? process.cwd(),
      writeFence: opts.writeFence,
      childBoundMs: opts.childBoundMs,
      timeoutMs: opts.timeoutMs,
      workCycleTrust: opts.workCycleTrust,
      signal: opts.signal,
      base: opts.requiredOutputBase,
      reask: opts.requiredOutputReask,
    }),
  );
}

/** The synthetic result used when an aborted dispatch never spawns a child. */
export function abortedDispatch(spec: DispatchSpec): Promise<DispatchResult> {
  return enforceRequiredOutputs(
    {
      role: spec.role,
      ok: false,
      text: "",
      toolUses: [],
      ms: 0,
      exitCode: 137,
      killCause: "abort",
    },
    spec,
  );
}

/**
 * Attach the three-state report outcome to a completed dispatch. No declaration
 * returns the original object untouched; a non-complete declared report is never
 * allowed to remain `ok`.
 */
export async function enforceRequiredOutputs(
  original: DispatchResult,
  spec: DispatchSpec,
  opts: RequiredOutputEnforceOpts = {},
): Promise<DispatchResult> {
  if (spec.requiredOutputs === undefined) return original;
  normaliseRequiredOutputs(spec.requiredOutputs);
  if (original.requiredOutputs !== undefined) {
    const previous = original.requiredOutputs;
    const current = checkRequiredOutputs(original, spec.requiredOutputs);
    const retryCutOff =
      current !== undefined &&
      current.status === "truncated" &&
      current.missing.length > 0 &&
      previous.reasked !== true;
    const refresh =
      (current?.status === "truncated" &&
        (current.missing.length === 0 || previous.reasked === true)) ||
      (current?.status === "missing" &&
        previous.status === "complete" &&
        previous.failed.length === 0);
    if (current !== undefined && refresh) {
      return {
        ...original,
        ok: false,
        requiredOutputs: {
          ...current,
          ...(previous.reasked === undefined ? {} : { reasked: previous.reasked }),
          ...(previous.reaskFailure === undefined ? {} : { reaskFailure: previous.reaskFailure }),
        },
      };
    }
    if (!retryCutOff) {
      if (previous.status === "complete" && previous.failed.length === 0) {
        if (!previous.checks.some((check) => check.verification === "not-verified")) return original;
        // A complete presence report may still owe its harness-derived checks.
      } else {
        return {
          ...original,
          ok: false,
          requiredOutputs:
            previous.status === "complete" ? { ...previous, status: "missing" } : previous,
        };
      }
    }
  }
  let result = original;
  let report = checkRequiredOutputs(result, spec.requiredOutputs);
  if (report === undefined) return result;

  if (canReask(result, report)) {
    const reask = opts.reask ?? ((args) => defaultReask(args, opts));
    report = { ...report, reasked: true };
    try {
      const continued = await reask({
        result,
        spec,
        missing: [...report.missing, ...report.failed],
        ...(opts.signal === undefined ? {} : { signal: opts.signal }),
      });
      if (continued === undefined) {
        report = {
          ...report,
          reaskFailure: "the continuation returned no result",
        };
      } else {
        result = mergeContinuation(result, continued);
        const next = checkRequiredOutputs(result, spec.requiredOutputs);
        if (next !== undefined) report = { ...next, reasked: true };
      }
    } catch (err) {
      report = {
        ...report,
        reaskFailure: err instanceof Error ? err.message : String(err),
      };
    }
  }

  if (
    report.status !== "truncated" &&
    spec.requiredOutputs.some((item) => typeof item !== "string" && item.verify !== undefined)
  ) {
    try {
      report = await verifyRequiredOutputs(
        report,
        spec.requiredOutputs,
        opts.cwd ?? spec.cwd ?? process.cwd(),
        {
          ...opts.verify,
          ...(opts.base === undefined ? {} : { base: opts.base }),
        },
      );
    } catch (err) {
      const failed = report.checks
        .filter((check) => check.verification === "not-verified")
        .map((check) => check.name);
      report = {
        ...report,
        failed,
        reaskFailure: report.reaskFailure ?? (err instanceof Error ? err.message : String(err)),
      };
    }
  }

  if (report.failed.length > 0 && report.status === "complete")
    report = { ...report, status: "missing" };
  if (report.status !== "complete" || report.failed.length > 0) result = { ...result, ok: false };
  result.requiredOutputs = report;
  return result;
}
