/**
 * claude-auth-guard — the mode-independent child hook for Claude Code auth changes.
 *
 * The operator's Claude Code session is shared host state. A subagent running
 * the login or logout command can sign that session out (or replace its login),
 * so the refusal lives in the shared child-guard block rather than in a
 * permission allowlist that trust and sandbox modes do not consult.
 *
 * The pure command predicate is in bash-claude-auth.ts. This module only binds
 * it to bash tool calls and keeps the refusal/trace free of the command text.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type ClaudeAuthVerdict, claudeAuthVerdictOf } from "./bash-claude-auth.ts";
import { bashCommandOf } from "./memory-write-guard.ts";
import { trace, traceWarn } from "./trace.ts";

const REFUSAL =
  "Refused: a child must not change Claude Code authentication. This can sign the operator's sessions out or replace their credentials. Ask the operator to re-authenticate or sign out themselves in their own terminal; the read-only status check remains available.";

/** Operator-only opt-out, read at registration; only the exact value `1` disables it. */
function claudeAuthAllowed(): boolean {
  return process.env.PI_ENSEMBLE_ALLOW_CLAUDE_AUTH === "1";
}

/** Refuse bash calls that change Claude Code authentication in a child. */
export function registerClaudeAuthGuard(pi: ExtensionAPI): void {
  if (claudeAuthAllowed()) {
    trace("claude-auth-guard: PI_ENSEMBLE_ALLOW_CLAUDE_AUTH=1 — auth changes permitted");
    return;
  }
  pi.on("tool_call", async (event, _ctx) => {
    if (event.toolName !== "bash") return;
    let verdict: ClaudeAuthVerdict | undefined;
    try {
      verdict = claudeAuthVerdictOf(bashCommandOf(event.input));
    } catch {
      traceWarn("claude-auth-guard: BLOCKED an unreadable bash command (unreadable input)");
      return { block: true, reason: REFUSAL };
    }
    if (verdict === undefined) return;
    const label = verdict.kind === "verb" ? verdict.verb : "unresolved auth verb";
    // The label only: never echo the command, which is untrusted and may hold secrets.
    traceWarn(`claude-auth-guard: BLOCKED Claude Code auth change (${label})`);
    return { block: true, reason: REFUSAL };
  });
}
