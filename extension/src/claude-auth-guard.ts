/**
 * claude-auth-guard — the mode-independent child hook that refuses Claude Code
 * session changes. The predicate is Pi-free and lives in bash-claude-auth.ts;
 * this module only binds it to `tool_call` and keeps command text out of logs.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { claudeAuthVerdictOf } from "./bash-claude-auth.ts";
import { bashCommandOf } from "./memory-write-guard.ts";
import { traceWarn } from "./trace.ts";

/** The remedy is deliberately static: never repeat the child's command text. */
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
      // Agent-authored input can have a throwing accessor. Refuse with a static
      // message rather than letting the generic wrapper echo the error text.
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
