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
 */
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { RunLean } from "../lean-tool.ts";
// The rule lives in a leaf so the agent-callable start (`../lean-tool.ts`) judges its own
// arguments by the same list and answers with the same sentence.
import { classicFlagRefusal, classifyWorkArgs } from "./classic-flags.ts";
import { runWorkLean } from "./command.ts";

export { classifyWorkArgs } from "./classic-flags.ts";

/**
 * Register the lean work commands: `/work` and `/work-lean` (the same entry, #2837).
 *
 * `/work` accepts exactly what `/work-lean` accepts — one issue number and the
 * `--timeout <minutes>` the headless verb takes. The three arguments the deleted
 * classic driver implemented (`--restart`, `--merge`, `--allow-protected <path>`)
 * stay refused: each refusal says the flag no longer exists and names only the
 * lean call form, because there is no other verb to point at.
 */
// #2932 — the slash arm's engine seam. `runLeanCommand` resolves `runWorkLean`
// through this module-level indirection so the two entries can be driven by ONE
// injected runner: a test installs a spy here and restores it when done. An
// unset binding is the real engine, so nothing but a test can change what runs.
let liveRunWorkLean: RunLean | undefined;
const engineForTests: RunLean = (repoRoot, issue, opts) =>
  (liveRunWorkLean ?? runWorkLean)(repoRoot, issue, opts);

/** Registers the `/work` and `/work-lean` handlers over the seam above. */
export function registerWorkLeanCommand(pi: ExtensionAPI): void {
  pi.registerCommand("work-lean", {
    description: "<issue> [--timeout <minutes>] — run the lean /work engine (pi-spec v1 contract).",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      const classic = classifyWorkArgs(args);
      if (classic.classic !== undefined) {
        ctx.ui.notify(classicFlagRefusal(classic.classic, args), "warning");
        return;
      }
      if (classic.unknown !== undefined) {
        ctx.ui.notify(
          `${classic.unknown} is not a /work-lean argument (the lean /work-lean takes one issue number and --timeout <minutes>)`,
          "warning",
        );
        return;
      }
      await runLeanCommand(args, ctx, "/work-lean");
    },
  });
  // #2837 — `work` means lean at every entry point. A second command on the same
  // entry, not a second engine: same arguments, same `runWorkLean` call.
  pi.registerCommand("work", {
    description: "<issue> [--timeout <minutes>] — run the lean /work engine.",
    handler: async (args: string, ctx: ExtensionCommandContext) => {
      // Each TOKEN is judged, never a substring of the argument string: a token
      // that merely contains a classic word (`--restart-foo`) is not the classic
      // flag, and refusing it as one would send an operator to a verb that
      // refuses it too. Exact match on the split, and nothing else.
      const classic = classifyWorkArgs(args);
      if (classic.classic !== undefined) {
        ctx.ui.notify(classicFlagRefusal(classic.classic, args), "warning");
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

/** Installs a spy as the slash arm's engine, so one runner can drive both entries. */
export function installSlashRunForTests(run: RunLean | undefined): void {
  liveRunWorkLean = run;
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
  const { resolveRepoRoot } = await import("../repo-root.ts");
  const repoRoot = await resolveRepoRoot(ctx.cwd);
  try {
    const { summary } = await engineForTests(repoRoot, issue, { timeoutMs });
    ctx.ui.notify(summary, "info");
  } catch (err) {
    ctx.ui.notify(`work-lean #${issue} failed: ${(err as Error).message}`, "error");
  }
}
