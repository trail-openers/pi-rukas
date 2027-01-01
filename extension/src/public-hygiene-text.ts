/**
 * public-hygiene-text — the TEXT surface of the #1788 guard that is not a git
 * read, split out of `public-hygiene-guard.ts` along the seam AGENTS.md §12
 * asks for (the guard decides; this decides what a command's own words say).
 *
 * The driver's own forge posts go through this module, and the tool_call guard
 * reaches for the same function so the two cannot disagree about what is
 * publishable.
 *
 * ## `publicTextRefusal` — the driver's seam
 *
 * The driver posts issue and PR bodies and merge subjects from process memory,
 * through no shell, so no `tool_call` hook ever sees them. This is the pure
 * check those call sites run before they exec anything (#1788, PM decision 1).
 * The generic set applies, as it does to every public text surface: only the
 * `git push` DIFF scan is private-denylist-only.
 *
 * It returns a refusal STRING rather than throwing. Every caller here already
 * has a failure shape of its own — `{ ok: false, reason }` for the merge, a
 * blocked `tool_call` for a comment — and a throw past a contract is a step that
 * dies instead of a cycle that parks with a reason. `undefined` means clean; the
 * string never carries the term, only what `public-hygiene-refusals.ts` renders.
 */

import { type DenylistRead, publicTextProblem, readPublicDenylist } from "./public-denylist.ts";
import { hygieneGuardDisabled } from "./public-hygiene-config.ts";
import { denylistUnreadableRefusal, refusalFor } from "./public-hygiene-refusals.ts";
import type { RefusalContext } from "./public-hygiene-visibility.ts";

/** The interactive scanner's operand and forge surface for a driver label. */
function refusalText(label: string): { location: string; surface?: string } {
  if (label === "issue title") return { location: "title", surface: "issue" };
  if (label === "pull request title") return { location: "title", surface: "pull request" };
  if (label === "issue body") return { location: "body", surface: "issue" };
  if (label === "pull request body") return { location: "body", surface: "pull request" };
  if (label === "issue comment") return { location: "body", surface: "issue comment" };
  if (label === "pull request comment")
    return { location: "body", surface: "pull request comment" };
  return { location: label };
}

/**
 * The pure text check the driver's own forge posts go through (#1788, PM
 * decision 1): issue and PR titles and bodies checked before the forge adapter
 * execs anything. The generic set applies to every public text surface,
 * including the driver's in-process writes; only the `git push` DIFF scan is
 * private-denylist-only.
 *
 * Returns a refusal string, or undefined when the text is clean. It never
 * contains the matched term.
 */
export function publicTextRefusal(
  label: string,
  text: string,
  denyOrContext: DenylistRead | RefusalContext | undefined,
  context?: RefusalContext,
): string | undefined {
  if (hygieneGuardDisabled()) return undefined;
  const contextArg =
    denyOrContext !== undefined && "visibility" in denyOrContext ? denyOrContext : context;
  const deny =
    denyOrContext !== undefined && "visibility" in denyOrContext
      ? (denyOrContext.deny ?? readPublicDenylist())
      : (denyOrContext ?? context?.deny ?? readPublicDenylist());
  const baseContext =
    contextArg === undefined ? undefined : { ...contextArg, deny: contextArg.deny ?? deny };
  const surface = refusalText(label);
  const refusalContext =
    baseContext?.visibility === "could-not-check"
      ? { ...baseContext, surface: baseContext.surface ?? surface.surface }
      : baseContext;
  const renderedLabel = refusalContext?.visibility === "could-not-check" ? surface.location : label;
  const hit = publicTextProblem(text, deny, true);
  if (!hit) return undefined;
  if (hit.kind === "unreadable")
    return denylistUnreadableRefusal(hit.reason, refusalContext, renderedLabel);
  if (hit.kind === "denylist") {
    return refusalFor(
      undefined,
      { location: renderedLabel, line: hit.line },
      undefined,
      "",
      refusalContext,
    );
  }
  return refusalFor(
    undefined,
    undefined,
    { location: renderedLabel, category: hit.category },
    "",
    refusalContext,
  );
}
