/**
 * lean/report-handlers — the two steps that REPORT how a run ended.
 *
 * Split from `command.ts` along the seam those steps already had: every other entry of the handler table
 * answers a state by DOING work and returning a verdict, while `handback` and `decline` decide who hears about
 * the verdict. They are the only two handlers that read the host channel, the only two that may claim
 * `posted`, and the only two whose text leaves the process.
 *
 * ONE seam stamps the pair `posted: false` / `channel: "host"` for both steps: the pair is one fact — "who owns
 * this report" and "nothing was sent" — and the projection reads it off the step's record.
 *
 * The channel is read AT REPORT TIME, inside each handler, not when the handlers are built: the reporting steps
 * are the LAST thing a run does, and a host can move `PI_ENSEMBLE_HANDOFF_CHANNEL` between the two.
 * What each report says, and how it is delivered, is `lean-report.ts`.
 */
import { execp } from "../exec.ts";
import { forgeDecline, forgeHandback, hostDecline, hostHandback } from "../lean-report.ts";
import { handoffChannel } from "../work-driver-handoff-channel.ts";
import type { HandlerCtx, LeanHandlers } from "./engine.ts";
import { rewindToVerified } from "./handback-rewind.ts";
import type { Rewind } from "./handback-rewind.ts";
import type { Outcome } from "./state.ts";

/** The one place a reporting step's channel and delivery claim are written. */
function stampHost(outcome: Outcome): Outcome {
  return { ...outcome, posted: false, channel: "host" };
}

/**
 * The rewind seam one run's handback is driven with: the real executor against the run's own clone, from the
 * repo root.
 */
function rewindFor(ctx: HandlerCtx): (verifiedHead: string) => Promise<Rewind> {
  return (verifiedHead: string) => rewindToVerified(execp, ctx, verifiedHead, { net: true });
}

/**
 * The two reporting handlers, wired to the outside world the command owns.
 */
export function reportHandlers(repoRoot: string, issue: number): LeanHandlers {
  return {
    handback: async (ctx: HandlerCtx) =>
      handoffChannel() === "host"
        ? stampHost(await hostHandback(repoRoot, issue, ctx, rewindFor(ctx)))
        : forgeHandback(repoRoot, issue, ctx, rewindFor(ctx)),
    decline: async (ctx: HandlerCtx) =>
      handoffChannel() === "host"
        ? stampHost(hostDecline(issue, ctx.steps))
        : forgeDecline(repoRoot, issue, ctx.steps),
  };
}
