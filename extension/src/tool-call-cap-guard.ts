/** Child-side enforcement for a caller's per-child tool-call ceiling. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { toolCallCapFromEnv, toolCallCapText } from "./tool-call-cap-contract.ts";

/** Allow exactly `cap` calls and refuse the next one with an instruction to
 * report. Registration is inert when the spawn supplied no cap. */
export function registerToolCallCapGuard(pi: ExtensionAPI): void {
  if (process.env.PI_ENSEMBLE_DISPATCH_CAPS === "0" || process.env.PI_ENSEMBLE_ROLE === "ops")
    return;
  const cap = toolCallCapFromEnv();
  if (cap === undefined) return;
  let calls = 0;
  pi.on("tool_call", () => {
    calls += 1;
    if (calls <= cap) return undefined;
    return {
      block: true,
      reason: `Tool-call cap of ${cap} reached. ${toolCallCapText(cap)} The refused call did not run.`,
    };
  });
}
