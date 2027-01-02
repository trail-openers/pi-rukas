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
  return async (result, declaration) => {
    if (!result.transcriptPath) return { ok: false, reason: "no-session", ran: false };
    if (opts.writeFence === undefined) return { ok: false, reason: "no-write-fence", ran: false };
    const { checkRequiredOutputs } = await import("./required-outputs.ts");
    const check = checkRequiredOutputs(result, declaration);
    const names = [...new Set([...check.missing, ...check.empty, ...check.failed])];
    const { spawnDeveloperContinuationChild } = await import("./developer-session-continuation.ts");
    const continueSession = opts.continueSession ?? spawnDeveloperContinuationChild;
    const outcome = await continueSession({
      transcriptPath: result.transcriptPath,
      role: spec.role,
      cwd,
      writeFence: opts.writeFence,
      boundMs: opts.childBoundMs ?? opts.timeoutMs ?? 60_000,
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
      const unspawned = ["no-session", "unverified-role", "spawn-failed"].includes(outcome.reason);
      return { ok: false, reason: outcome.reason, ran: !unspawned };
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
