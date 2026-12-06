/**
 * lean/command-work-registration — the `/work` and `/work-lean` slash registrations.
 *
 * Split from `command.ts` along the seam those two registrations already had: every other
 * module under `lean/` answers a run's step or an entry into the engine, while this file
 * owns only what a slash command does before the engine is reached — what each verb is
 * named, what its argument string may contain, and what it answers when it does not.
 *
 * `command.ts` keeps the engine entry (`runWorkLean`) and the handler wiring; this file
 * reaches it by import, so `/work` and `/work-lean` stay ONE entry point and not two.
 * `work-classic` is not registered here — `commands.ts` owns that bridge and its parser.
 */
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { runWorkLean } from "./command.ts";

/** The arguments `/work` refuses because only the classic driver implements them. */
const CLASSIC_ONLY = ["--restart", "--merge", "--allow-protected"] as const;

/**
 * What one `/work` argument string is: a classic flag, an unknown token, or a run.
 *
 * `/work` publishes one flag (`--timeout <minutes>`) and one positional (an
 * issue number), so the judgement is done on the WHOLE token — `--restart-foo`
 * is unknown, not the classic `--restart`, and a substring match here would
 * refuse a token the lean parser would simply not recognise, with prose that
 * sends the operator to a verb which refuses it as well. `known` is unused by
 * the caller and is not part of this contract, so only what is read is returned.
 */
export function classifyWorkArgs(args: string): { classic?: string; unknown?: string } {
  const tokens = args
    .trim()
    .split(/\s+/)
    .filter((t) => t !== "");
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i] as string;
    const classic = CLASSIC_ONLY.find((flag) => tok === flag);
    if (classic !== undefined) return { classic };
    if (/^\d+$/.test(tok)) continue;
    if (tok === "--timeout") {
      // The minutes are the flag's value, not a token of its own — judging it
      // here would call `5` an unknown argument for a flag that takes it.
      i++;
      continue;
    }
    return { unknown: tok };
  }
  return {};
}

/**
 * Register the lean work commands: `/work`, `/work-lean` (the same entry, #2837)
 * and the classic bridge `/work-classic`.
 *
 * `/work` accepts exactly what `/work-lean` accepts — one issue number and the
 * `--timeout <minutes>` the headless verb takes. The three classic-only arguments
 * (`--restart`, `--merge`, `--allow-protected <path>`) are refused with a message
 * naming `/work-classic`, because the lean engine has no such switch; all three
 * belong to the bridge verb, whose parser is unchanged.
 */
export function registerWorkLeanCommand(pi: ExtensionAPI): void {
  pi.registerCommand("work-lean", {
    description: "<issue> [--timeout <minutes>] — run the lean /work engine (pi-spec v1 contract).",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      await runLeanCommand(args, ctx, "/work-lean");
    },
  });
  // #2837 — `work` means lean at every entry point. A second command on the same
  // entry, not a second engine: same arguments, same `runWorkLean` call.
  pi.registerCommand("work", {
    description:
      "<issue> [--timeout <minutes>] — run the lean /work engine. Classic flags (--restart, --merge, --allow-protected) → /work-classic.",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      // Each TOKEN is judged, never a substring of the argument string: a token
      // that merely contains a classic word (`--restart-foo`) is not the classic
      // flag, and refusing it as one would send an operator to a verb that
      // refuses it too. Exact match on the split, and nothing else.
      const classic = classifyWorkArgs(args);
      if (classic.classic !== undefined) {
        ctx.ui.notify(
          `${classic.classic} belongs to the classic driver — run /work-classic ${args.trim()} (the lean /work takes one issue number)`,
          "warning",
        );
        return;
      }
      if (classic.unknown !== undefined) {
        ctx.ui.notify(
          `${classic.unknown} is not a /work argument (the lean /work takes one issue number and --timeout <minutes>)`,
          "warning",
        );
        return;
      }
      await runLeanCommand(args, ctx, "/work");
    },
  });
}

/** One interactive lean run, driven from a slash command's argument string. */
async function runLeanCommand(
  args: string,
  ctx: ExtensionCommandContext,
  label: string,
): Promise<void> {
  const tokens = args
    .trim()
    .split(/\s+/)
    .filter((t) => t !== "");
  const arg = tokens[0] ?? "";
  if (!/^\d+$/.test(arg)) {
    ctx.ui.notify(`usage: ${label} <issue> [--timeout <minutes>]`, "warning");
    return;
  }
  const issue = Number.parseInt(arg, 10);
  // `--timeout <minutes>`, the same word the headless verb publishes and the same
  // meaning: minutes, resolved once into this run's deadline (`runWorkLean`).
  let timeoutMs: number | undefined;
  const at = tokens.indexOf("--timeout");
  if (at !== -1) {
    const minutes = Number(tokens[at + 1]);
    if (!Number.isFinite(minutes) || minutes <= 0) {
      ctx.ui.notify("--timeout needs minutes > 0", "warning");
      return;
    }
    timeoutMs = minutes * 60_000;
  }
  const { resolveRepoRoot } = await import("../work-entry.ts");
  const repoRoot = await resolveRepoRoot(ctx.cwd);
  try {
    const { summary } = await runWorkLean(repoRoot, issue, { timeoutMs });
    ctx.ui.notify(summary, "info");
  } catch (err) {
    ctx.ui.notify(`work-lean #${issue} failed: ${(err as Error).message}`, "error");
  }
}
