import path from "node:path";
import type { spawnDeveloperContinuationChild } from "./developer-session-continuation.ts";
import type {
  DispatchResult,
  DispatchSpec,
  RequiredOutputItem,
  RequiredOutputReask,
} from "./types.ts";
import type { WriteFence } from "./write-fence-contract.ts";

export interface RequiredOutputReaskOptions {
  writeFence?: WriteFence;
  childBoundMs?: number;
  timeoutMs?: number;
  workCycleTrust?: boolean;
  signal?: AbortSignal;
  /** Preserve the original child's CLI isolation, including `--no-skills`. */
  extraArgs?: readonly string[];
  /** Test seam for the same-session child; production uses the developer continuation. */
  continueSession?: typeof spawnDeveloperContinuationChild;
}

/** The one same-session continuation seam for the developer role. */
export function requiredOutputReask(
  spec: DispatchSpec,
  opts: RequiredOutputReaskOptions = {},
): RequiredOutputReask | undefined {
  if (spec.role !== "developer") return undefined;
  const cwd = path.resolve(spec.cwd ?? process.cwd());
  return async (result, declaration, signal) => {
    if (!result.transcriptPath) return { ok: false, reason: "no-session", ran: false };
    if (opts.writeFence === undefined) return { ok: false, reason: "no-write-fence", ran: false };
    const activeSignal =
      opts.signal === undefined
        ? signal
        : signal === undefined
          ? opts.signal
          : AbortSignal.any([opts.signal, signal]);
    if (activeSignal?.aborted) return { ok: false, reason: "aborted", ran: false };
    const { checkRequiredOutputs } = await import("./required-outputs.ts");
    const check = checkRequiredOutputs(result, declaration);
    const names = [...new Set([...check.missing, ...check.empty, ...check.failed])];
    const { spawnDeveloperContinuationChild } = await import("./developer-session-continuation.ts");
    if (activeSignal?.aborted) return { ok: false, reason: "aborted", ran: false };
    const continueSession = opts.continueSession ?? spawnDeveloperContinuationChild;
    const outcome = await continueSession({
      transcriptPath: result.transcriptPath,
      role: spec.role,
      cwd,
      writeFence: opts.writeFence,
      boundMs: opts.childBoundMs ?? opts.timeoutMs ?? 60_000,
      ...(activeSignal === undefined ? {} : { signal: activeSignal }),
      ...(opts.extraArgs === undefined ? {} : { extraArgs: opts.extraArgs }),
      prompt: [
        "Your previous final report did not satisfy the required-output contract.",
        `Add the missing or empty top-level sections exactly as declared: ${names.join(", ") || "all declared sections"}.`,
        "Return the complete final report with every declared section, including sections already present.",
        "Use only the `## <name>` heading form and non-empty content. Do not repeat the underlying work.",
        "Finish with `Task complete: required outputs delivered.`",
      ].join("\n"),
      ...(opts.workCycleTrust === undefined ? {} : { workCycleTrust: opts.workCycleTrust }),
    });
    if (!outcome.ok) {
      const unspawned = [
        "no-session",
        "no-write-fence",
        "unverified-role",
        "spawn-failed",
        "aborted",
      ].includes(outcome.reason);
      return {
        ok: false,
        reason: outcome.reason,
        ran: !unspawned,
        ...(outcome.stderrTail === undefined ? {} : { stderrTail: outcome.stderrTail }),
        ...(outcome.exit === undefined ? {} : { exit: outcome.exit }),
        exitCode: outcome.exit?.exitCode ?? null,
        ...(outcome.reason === "timeout"
          ? { killCause: "timeout" as const }
          : outcome.reason === "aborted"
            ? { killCause: "abort" as const }
            : outcome.reason === "refusal-loop"
              ? { killCause: "refusal-loop" as const }
              : {}),
      };
    }
    return {
      ok: true,
      ran: true,
      text: outcome.text,
      ...(outcome.usage === undefined ? {} : { usage: outcome.usage }),
      ...(outcome.ms === undefined ? {} : { ms: outcome.ms }),
      ...(outcome.stopReason === undefined ? {} : { stopReason: outcome.stopReason }),
      ...(outcome.transcriptPath === undefined ? {} : { transcriptPath: outcome.transcriptPath }),
      exitCode: 0,
    };
  };
}

/** Build the continuation options shared by lean's direct dispatch seams. */
export function requiredOutputReaskForDispatch(
  spec: DispatchSpec,
  opts: {
    writeFence?: WriteFence;
    childBoundMs?: number;
    signal?: AbortSignal;
    extraArgs?: readonly string[];
  },
  workCycleTrust?: boolean,
): RequiredOutputReask | undefined {
  return requiredOutputReask(spec, {
    ...opts,
    ...(workCycleTrust === undefined ? {} : { workCycleTrust }),
  });
}
