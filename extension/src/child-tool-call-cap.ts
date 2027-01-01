/** Child-side backstop for a caller-supplied tool-call ceiling. The parent
 * spawn supervisor owns the report steer and the turn grace; this hook keeps
 * a child that races ahead of that steer from exceeding the ceiling. */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { traceWarn } from "./trace.ts";

export const CHILD_TOOL_CALL_CAP_ENV = "PI_ENSEMBLE_TOOL_CALL_CAP";

export function registerChildToolCallCap(pi: ExtensionAPI): void {
  if (process.env.PI_ENSEMBLE_DISPATCH_CAPS === "0") return;
  const raw = process.env.PI_ENSEMBLE_TOOL_CALL_CAP;
  if (raw === undefined || raw === "") return;
  const cap = Number(raw);
  if (!Number.isSafeInteger(cap) || cap < 1) {
    traceWarn(
      `${CHILD_TOOL_CALL_CAP_ENV}="${raw}" is not a positive whole number; no child-side cap`,
    );
    return;
  }
  let calls = 0;
  pi.on("tool_call", () => {
    calls += 1;
    if (calls <= cap) return undefined;
    return {
      block: true,
      reason: `tool-call cap of ${cap} reached; stop calling tools and send your partial report now`,
    };
  });
}
