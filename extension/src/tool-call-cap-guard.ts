/** Child-side enforcement for a caller's per-child tool-call ceiling. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const CHILD_TOOL_CALL_CAP_ENV = "PI_ENSEMBLE_CHILD_TOOL_CALL_CAP";

function capFromEnv(): number | undefined {
  const raw = process.env[CHILD_TOOL_CALL_CAP_ENV];
  if (raw === undefined || raw.trim() === "") return undefined;
  const cap = Number(raw);
  return Number.isSafeInteger(cap) && cap > 0 ? cap : undefined;
}

/** Allow the first `cap` calls, then refuse further calls with a report
 * instruction. Registration is inert when the spawn stamped no ceiling, so
 * children without a caller-supplied cap keep their existing hook roster. */
export function registerToolCallCapGuard(pi: ExtensionAPI): void {
  const cap = capFromEnv();
  if (cap === undefined || process.env.PI_ENSEMBLE_DISPATCH_CAPS === "0") return;
  let calls = 0;
  pi.on("tool_call", () => {
    calls += 1;
    if (calls <= cap) return;
    return {
      block: true,
      reason: `Tool-call cap of ${cap} reached. Stop making tool calls and send your partial report now.`,
    };
  });
}
