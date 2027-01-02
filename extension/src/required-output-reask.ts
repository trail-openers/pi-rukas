import path from "node:path";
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
}

/** The one same-session continuation seam for the developer role. */
export function requiredOutputReask(
  spec: DispatchSpec,
  opts: RequiredOutputReaskOptions = {},
): RequiredOutputReask | undefined {
  if (spec.role !== "developer") return undefined;
  const cwd = path.resolve(spec.cwd ?? process.cwd());
  return async (result, declaration) => {
    if (!result.transcriptPath) return { ok: false, reason: "no-session" };
    const { checkRequiredOutputs } = await import("./required-outputs.ts");
    const check = checkRequiredOutputs(result, declaration);
    const names = [...new Set([...check.missing, ...check.empty, ...check.failed])];
    const { spawnDeveloperContinuationChild } = await import("./developer-session-continuation.ts");
    const outcome = await spawnDeveloperContinuationChild({
      transcriptPath: result.transcriptPath,
      role: spec.role,
      cwd,
      ...(opts.writeFence === undefined ? {} : { writeFence: opts.writeFence }),
      boundMs: opts.childBoundMs ?? opts.timeoutMs ?? 60_000,
      prompt: [
        "Your previous final report did not satisfy the required-output contract.",
        `Add the missing or empty top-level sections exactly as declared: ${names.join(", ") || "all declared sections"}.`,
        "Return the complete final report with every declared section, including sections already present.",
        "Use only the `## <name>` heading form and non-empty content. Do not repeat the underlying work.",
        "Finish with `Task complete: required outputs delivered.`",
      ].join("\n"),
      ...(opts.workCycleTrust === undefined ? {} : { workCycleTrust: opts.workCycleTrust }),
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
    });
    if (!outcome.ok) return { ok: false, reason: outcome.reason };
    return {
      ok: true,
      text: outcome.text,
      ...(outcome.usage === undefined ? {} : { usage: outcome.usage }),
      ...(outcome.ms === undefined ? {} : { ms: outcome.ms }),
      ...(outcome.stopReason === undefined ? {} : { stopReason: outcome.stopReason }),
      ...(outcome.transcriptPath === undefined ? {} : { transcriptPath: outcome.transcriptPath }),
      exitCode: 0,
    };
  };
}
