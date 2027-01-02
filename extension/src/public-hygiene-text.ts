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
import { type PublicHygieneDiagnostic, hygieneGuardDisabled } from "./public-hygiene-config.ts";
import {
  type RefusalContext,
  UNKNOWN_REFUSAL_CONTEXT,
  denylistUnreadableRefusal,
  genericCategoryLabel,
  refusalFor,
  refusalTargetName,
  sanitizeRefusalContext,
} from "./public-hygiene-refusals.ts";
import type { RepoTarget, VisibilityState } from "./public-hygiene-visibility.ts";

/** Safe, structured metadata for a refusal, without the matched text. */
export function publicTextDiagnostic(
  label: string,
  text: string,
  deny: DenylistRead = readPublicDenylist(),
  context: RefusalContext = UNKNOWN_REFUSAL_CONTEXT,
): PublicHygieneDiagnostic | undefined {
  const safeContext = sanitizeRefusalContext(context, deny);
  const hit = publicTextProblem(text, deny, true);
  if (!hit) return undefined;
  const targetName =
    safeContext.target === undefined && safeContext.targetWithheld !== true
      ? undefined
      : deny.state === "unreadable"
        ? "target name withheld because the private denylist could not be read"
        : refusalTargetName(safeContext);
  return {
    visibility: safeContext.visibility,
    surface: label,
    match:
      hit.kind === "denylist"
        ? `private denylist line ${hit.line}`
        : hit.kind === "generic"
          ? genericCategoryLabel(hit.category)
          : "unreadable private denylist",
    ...(targetName === undefined ? {} : { targetName }),
  };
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
  deny: DenylistRead = readPublicDenylist(),
  context: RefusalContext | VisibilityState = UNKNOWN_REFUSAL_CONTEXT,
  target?: RepoTarget | string,
): string | undefined {
  if (hygieneGuardDisabled()) return undefined;
  const resolvedContext = sanitizeRefusalContext(
    typeof context === "string" ? { visibility: context, target } : context,
    deny,
  );
  const hit = publicTextProblem(text, deny, true);
  if (!hit) return undefined;
  if (hit.kind === "unreadable") {
    return denylistUnreadableRefusal(hit.reason, resolvedContext);
  }
  if (hit.kind === "denylist") {
    return refusalFor(
      undefined,
      { location: label, line: hit.line },
      undefined,
      "",
      resolvedContext,
    );
  }
  return refusalFor(
    undefined,
    undefined,
    { location: label, category: hit.category },
    "",
    resolvedContext,
  );
}
