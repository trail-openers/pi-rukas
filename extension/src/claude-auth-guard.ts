/**
 * claude-auth-guard — the mode-independent child hook for Claude Code auth
 * changes. Registration lives only in the shared child guard block; the parent
 * PM session and the operator's own terminal are deliberately untouched.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { claudeAuthVerdictOf } from "./bash-claude-auth.ts";
import { bashCommandOf } from "./memory-write-guard.ts";
import { traceWarn } from "./trace.ts";

/** Static remedy: never repeat the child's command text. */
export const CLAUDE_AUTH_REASON =
  "Refused: a subagent must not sign the operator's Claude Code session in or out. Ask the operator to re-authenticate or restore the session themselves in their own terminal. Use the read-only status command to check the current session.";

/** Operator-only opt-out, read once at registration. Only exact `1` disables it. */
export function registerClaudeAuthGuard(pi: ExtensionAPI): void {
  if (process.env.PI_ENSEMBLE_ALLOW_CLAUDE_AUTH === "1") return;
  pi.on("tool_call", async (event, _ctx) => {
    if (event.toolName !== "bash") return;
    let verdict: ReturnType<typeof claudeAuthVerdictOf>;
    try {
      verdict = claudeAuthVerdictOf(bashCommandOf(event.input));
    } catch {
      traceWarn("claude-auth-guard: BLOCKED an unreadable bash command (unreadable input)");
      return { block: true, reason: CLAUDE_AUTH_REASON };
    }
    if (verdict === undefined) return;
    const label = verdict.kind === "verb" ? verdict.verb : "unresolved verb";
    // The label only: command text is untrusted and may contain secrets.
    traceWarn(`claude-auth-guard: BLOCKED Claude Code authentication change (${label})`);
    return { block: true, reason: CLAUDE_AUTH_REASON };
  });
}
