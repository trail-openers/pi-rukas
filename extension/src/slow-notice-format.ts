/** Slow-run notice metrics formatting. */

import { formatElapsed, formatTokens } from "./progress.ts";

/** Format `150 turns` / `20.0M tokens` / `42.0m` for the notice + steer text. */
export function fmtSlow(
  elapsedMs: number,
  turns: number,
  tokens: number,
  excludedMs = 0,
  toolCalls?: number,
): string {
  const excluded = excludedMs > 0 ? ` (+${formatElapsed(excludedMs)} CI wait excluded)` : "";
  const calls = toolCalls === undefined ? "" : ` · ${toolCalls} tool calls`;
  return `${formatElapsed(elapsedMs)}${excluded} · ${turns} turns · ${formatTokens(tokens)} tokens${calls}`;
}
