/** Child-side enforcement of the optional per-child tool-call cap. */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { toolCallCapFromEnv, toolCallCapText } from "./tool-call-cap-contract.ts";

/**
 * Allow exactly `cap` calls and refuse the next one with an instruction to
 * report. Registration is inert when the spawn did not supply a cap, so the
 * ordinary child-guard hook set is unchanged for unbounded dispatches.
 */
export function registerToolCallCapGuard(pi: ExtensionAPI): void {
  const cap = toolCallCapFromEnv();
  if (cap === undefined) return;
  let calls = 0;
  pi.on("tool_call", () => {
    calls += 1;
    if (calls <= cap) return;
    return {
      block: true,
      reason: `${toolCallCapText(cap)} The refused call did not run.`,
    };
  });
}
