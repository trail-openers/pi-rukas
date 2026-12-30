/**
 * lean/classic-flags — the one argument rule of the lean `/work`.
 *
 * Both entries into the lean engine state it from here: the `/work` slash
 * handler (`command-work-registration.ts`) and the agent-callable start tool
 * (`../lean-tool.ts`). Two entries, two hand-written token lists, is how one
 * starts accepting what the other still refuses — and an argument the tool
 * quietly dropped is worse than a refusal, because the caller believes it ran.
 */

/** The arguments no verb implements any more; each refusal says the flag no longer
 * exists and names only the lean call. `--continue-pr` is not listed: the lean verb
 * takes it (`work-lean --continue-pr`), and the tool refuses it by name. */
export const CLASSIC_ONLY = ["--restart", "--merge", "--allow-protected"] as const;

/**
 * What one `/work` argument string is: a classic flag, an unknown token, or a run.
 *
 * `/work` publishes one flag (`--timeout <minutes>`) and one positional (an
 * issue number), so the judgement is done on the WHOLE token — `--restart-foo`
 * is unknown, not the classic `--restart`, and a substring match here would
 * refuse a token the lean parser would simply not recognise, with prose that
 * sends the operator to a verb which refuses it as well.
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

/** The answer both entries give an argument no driver implements. It names only
 * the lean call form, built from the arguments that form takes. */
export const classicFlagRefusal = (flag: string, args: string): string => {
  const timeout = /(?:^|\s)--timeout\s+\d+(?!\S)/.exec(args)?.[0] ?? "";
  const issue = /(?:^|\s)(\d+)(?!\S)/.exec(args.replace(timeout, " "))?.[1] ?? "<issue>";
  const call = `/work ${issue}${timeout === "" ? "" : ` ${timeout.trim()}`}`;
  return `${flag} no longer exists — run ${call} (the lean /work takes one issue number and --timeout <minutes>)`;
};
