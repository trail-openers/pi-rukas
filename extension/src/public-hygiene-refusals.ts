/**
 * public-hygiene-refusals — the text of a public-hygiene refusal (#1788).
 *
 * A refusal has one job the agent can still act on: say WHERE the problem is
 * and WHAT KIND it is, and tell the agent what to do. It must never say WHAT
 * the term was — that is the entire point of the guard, and a refusal that
 * quoted the match would put the private name in the transcript, the run log
 * and the PM's context, which is a wider audience than the repository would
 * have had.
 *
 * This is the `merge-refusals.ts` shape (one module owning every refusal
 * string, so the tests pin them in one place) applied to a guard whose
 * refusals are privacy-critical rather than merely explanatory.
 *
 * ## What each refusal names
 *
 * - a denylist hit: the denylist FILE PATH, the LINE NUMBER, the location
 *   (title / body / comment / release notes / commit message / diff path plus
 *   commit short sha), and the remedy;
 * - a generic-set hit: the CATEGORY (`private-ipv4`, `home-path`) and the
 *   remedy, with no path — there is no file to open;
 * - an unreadable input: why it could not be read, which is the actionable
 *   half ("the file is gone", "it is outside the tree", "git timed out").
 */

import {
  type DenylistRead,
  genericCategoryOf,
  matchDenylist,
  publicDenylistPath,
  readPublicDenylist,
} from "./public-denylist.ts";
import type { GenericCategory } from "./public-denylist.ts";
import { pushRemedy } from "./public-hygiene-push-source.ts";
import type { ScanProblem } from "./public-hygiene-types.ts";
import type { RefusalContext, RepoTarget } from "./public-hygiene-visibility.ts";

/** The escape hatch, quoted verbatim in every refusal so it is discoverable. */
export const HYGIENE_ESCAPE_HATCH = "PI_ENSEMBLE_PUBLIC_HYGIENE";

const PUBLIC_REPOSITORY_HEADER =
  "Refused: this publish would put private text in a public repository.";

function unknownVisibility(context: RefusalContext | undefined): boolean {
  return context?.visibility === "could-not-check" || context?.visibility === "private";
}

function sourceName(source: RepoTarget["resolvedFrom"]): string | undefined {
  if (source === "repository-flag") return "repository flag";
  if (source === "api-endpoint") return "API endpoint";
  if (source === "clone-origin") return "the clone's origin";
  if (source === "push-url") return "the push URL";
  if (source === "forge") return "the forge target";
  return source === "remote" ? "the named remote" : undefined;
}

/** Does this complete value match either private-text rule? */
function privateValue(value: string, deny: DenylistRead): boolean {
  if (deny.state === "ok" && matchDenylist(deny.entries, value) !== undefined) return true;
  return genericCategoryOf(value) !== undefined;
}

/** Keep a denylist term out of the target metadata as well as the published text. */
function safeTarget(target: RepoTarget, deny: DenylistRead): RepoTarget {
  const slugPrivate = privateValue(`${target.owner}/${target.repo}`, deny);
  const privatePart = (value: string | undefined): string | undefined => {
    if (value === undefined) return undefined;
    return slugPrivate || privateValue(value, deny) ? "withheld" : value;
  };
  return {
    ...target,
    owner: privatePart(target.owner) ?? "withheld",
    repo: privatePart(target.repo) ?? "withheld",
    ...(target.host === undefined ? {} : { host: privatePart(target.host) }),
  };
}

/** Name the resolved target without hiding how an origin supplied its host. */
function targetDescription(context: RefusalContext | undefined): string {
  if (context?.target === undefined)
    return "unresolved repository (forge host could not be resolved)";
  const deny = context.deny ?? readPublicDenylist();
  const original = context.target;
  const source = sourceName(original.resolvedFrom);
  const hostSource =
    original.hostSource === "clone-origin"
      ? "host taken from the clone's origin"
      : original.hostSource === "remote-url"
        ? "host taken from the remote URL"
        : original.hostSource === "endpoint"
          ? "host named by the endpoint"
          : original.hostSource === "push-url"
            ? "host named by the push URL"
            : original.hostSource === "forge"
              ? "host supplied by the forge"
              : original.hostSource === "repository-flag"
                ? "host named by the repository flag"
                : original.hostSource === "environment"
                  ? "host supplied by the CLI environment"
                  : undefined;
  const detail = [source, hostSource].filter(Boolean).join("; ");
  const suffix = detail === "" ? "" : ` (${detail})`;
  const originalDescription = `${original.owner}/${original.repo} on ${original.host || "unknown host"}${suffix}`;
  // Judge the complete rendered value too: a literal or regex can span the
  // owner/repo boundary or include the host even when no component matches.
  if (privateValue(originalDescription, deny)) return "withheld target";
  const target = safeTarget(original, deny);
  const description = `${target.owner}/${target.repo} on ${target.host || "unknown host"}${suffix}`;
  return privateValue(description, deny) ? "withheld target" : description;
}

function surfaceName(context: RefusalContext | undefined, fallback: string): string {
  const prefix = context?.surface;
  if (prefix === undefined || fallback === prefix || fallback.startsWith(`${prefix} `))
    return fallback;
  // The scan retains `body` as the operand location for compatibility, while
  // the context names the verb that makes it a comment.
  if ((fallback === "body" || fallback === "body file") && /comment$/.test(prefix)) return prefix;
  return `${prefix} ${fallback}`;
}

/** The target, surface and category lines shared by every refusal arm. */
function contextLines(
  context: RefusalContext | undefined,
  surface: string,
  category?: string,
): string[] {
  if (context?.visibility === "private") return [];
  if (!unknownVisibility(context)) {
    // A flag or endpoint can name a different slug from the clone's origin.
    // Name it even when the lookup answered public; ordinary origin targets
    // keep the historical refusal byte-for-byte.
    if (
      context?.target?.resolvedFrom === "repository-flag" ||
      context?.target?.resolvedFrom === "api-endpoint"
    ) {
      return [`Target: ${targetDescription(context)}; visibility confirmed public.`];
    }
    return [];
  }
  return [
    `Target: ${targetDescription(context)}; visibility could not be checked.`,
    `Publish surface: ${surfaceName(context, surface)}.`,
    ...(category === undefined ? [] : [`Match category: ${category}.`]),
  ];
}

/** Add target-aware lines before the remedy, leaving the escape hatch last. */
export function withRefusalContext(
  refusal: string,
  context: RefusalContext | undefined,
  surface: string,
  category?: string,
): string {
  const extra = contextLines(context, surface, category);
  if (extra.length === 0) return refusal;
  const lines = refusal.split("\n");
  // Most remedies are one line. The unseen-publish remedy starts with `Run`
  // and wraps before the escape hatch, so insert before that whole remedy rather
  // than between its final words and PI_ENSEMBLE_PUBLIC_HYGIENE=0.
  const remedy = lines.findIndex((line) => /^(?:Rewrite|Fix|Run `gh`)/.test(line));
  const escapeAt = lines.findIndex((line) => line.includes(HYGIENE_ESCAPE_HATCH));
  const at = remedy >= 0 ? remedy : escapeAt;
  if (at < 0) return [...lines, ...extra].join("\n");
  return [...lines.slice(0, at), ...extra, ...lines.slice(at)].join("\n");
}

function header(context: RefusalContext | undefined, kind: "denylist" | "generic"): string {
  if (!unknownVisibility(context)) return PUBLIC_REPOSITORY_HEADER;
  return kind === "denylist"
    ? "Refused: this publish was held because the private denylist matched; the target repository's visibility could not be checked."
    : "Refused: this publish was held because the built-in private-text check matched; the target repository's visibility could not be checked.";
}

/** A denylist entry matched in a piece of public text. */
export interface DenylistHitLocation {
  /** Where in the publish the text sat: "body", "commit message (a1b2c3d)". */
  location: string;
  /** The line number in the denylist. */
  line: number;
}

/**
 * The remedy, phrased once so the refusals cannot drift apart — except at its
 * last clause, which is the one that has to be true of the thing being refused.
 *
 * The path is the agent's only route to the term, and pointing at a line number
 * rather than quoting it is what makes that route a deliberate act by a human
 * operator rather than a copy-paste into the next public comment.
 */
function remedy(line: number): string {
  return `Rewrite the text without that term. The private denylist is at ${publicDenylistPath()} (the entry that fired is line ${line}); the term itself is deliberately not repeated here, because this message reaches the transcript and the run log. If this publish is genuinely fine, an operator can set ${HYGIENE_ESCAPE_HATCH}=0.`;
}

/**
 * The text of an unreadable surface: what could not be read, and the shape that
 * can be.
 *
 * The remedy names a publish TEXT, because an unreadable surface is almost always
 * a body or a comment the agent meant to hand over and the guard never got. Two
 * locations are the exception, and they are the two whose remedy the sentence got
 * wrong: a `git push` has no body file to put anything in (it reads its text from
 * history), and a `git commit`'s message is what the agent was already trying to
 * pass, so telling it to use `--body-file` named an option the verb does not have.
 * Those two name the thing that works instead, and the shared text-publish remedy
 * — the wording the body-file refusals are asserted on — is untouched.
 *
 * `pushVerb` is the push's own verb, as data from the caller (`PushScanDeps.pushVerb`),
 * and it is REQUIRED for the push arm to name a command at all: the dry run is
 * `git <verb> --dry-run`, and a sentence that omitted the verb printed
 * `git --dry-run`, which is not a command anyone can run. The push remedy is
 * `public-hygiene-push-source.ts`, and the one sentence it owns — `pushRemedy` —
 * is imported there rather than restated here. This module spells no publish verb:
 * it is not this module's business what the command's verb was, and a restatement is
 * how the push refusal came to print `git --dry-run`, a dry run with no verb, which
 * is not a command anyone can run.
 */
export function unreadableRefusal(
  what: string,
  reason: string,
  pushVerb: string | RefusalContext = "",
  context?: RefusalContext,
): string {
  const verb = typeof pushVerb === "string" ? pushVerb : "";
  const refusalContext = typeof pushVerb === "string" ? context : pushVerb;
  return withRefusalContext(
    [
      "Refused: this publish could not be checked, and an unchecked publish is not a clean one.",
      `The ${what} ${reason}.`,
      `Fix why it could not be read and run the command again — ${remedyFor(what, verb)}. If this publish is genuinely fine, an operator can set ${HYGIENE_ESCAPE_HATCH}=0.`,
    ].join("\n"),
    refusalContext,
    what,
  );
}

/**
 * The working alternative for the surface the refusal is about.
 *
 * The push arm delegates to the push-source module's `pushRemedy`, which owns the
 * dry-run-and-log sentence the push-source refusal prints. Lower-casing it here is
 * the one difference, because this sentence continues "run the command again — …".
 */
function remedyFor(what: string, pushVerb: string): string {
  const head = what.split(" ")[0] ?? "";
  if (head === "push") {
    // The verb arrives as data and must be a word the command itself carried, so the
    // advice reads as a command. `""` is the shape `PushScanDeps.pushVerb` has when the
    // verb position was unknowable; the sentence then names the verb-less dry run the
    // push-source refusal prints, which is that caller's honest answer and not this
    // module's invention.
    const sentence = pushRemedy(pushVerb);
    const advice = sentence.slice(0, sentence.indexOf(", then ")).replace("Check", "check");
    return `${advice}, and run it from the repository the push publishes from, or retry the git read`;
  }
  if (what === "commit message") {
    return "pass the message with -m on the command line or -F <message-file>, or retry the git read";
  }
  return "put the body in a file under the working directory or the system temp dir and pass it with --body-file (for gh api, -F field=@file), or retry the git read";
}

/** A denylist entry matched in a piece of public text. */
export function denylistRefusal(hit: DenylistHitLocation, context?: RefusalContext): string {
  return withRefusalContext(
    [
      header(context, "denylist"),
      `A private-denylist entry matched the ${hit.location} (denylist line ${hit.line}).`,
      remedy(hit.line),
    ].join("\n"),
    context,
    hit.location,
    "private denylist",
  );
}

/** The generic set matched in a piece of public text (no file, no line). */
export function genericRefusal(
  location: string,
  category: GenericCategory,
  context?: RefusalContext,
): string {
  const what =
    category === "private-ipv4"
      ? "a private network address (10/8, 172.16/12, 192.168/16 or 100.64/10)"
      : "a personal home directory path";
  return withRefusalContext(
    [
      header(context, "generic"),
      `The ${location} contains ${what}. This check is built in — it applies whether or not a denylist file exists, so there is no line to look up.`,
      `Rewrite the ${location} to name the thing instead of the address or the path (an example address from RFC 5737 such as 192.0.2.10, or a placeholder like /home/dev/). If this publish is genuinely fine, an operator can set ${HYGIENE_ESCAPE_HATCH}=0.`,
    ].join("\n"),
    context,
    location,
    category,
  );
}

/** A publish whose text this guard could not read. */

/** The denylist file is configured but unreadable, so the private check cannot run. */
export function denylistUnreadableRefusal(
  reason: string,
  context?: RefusalContext,
  surface = "publish",
): string {
  return withRefusalContext(
    [
      "Refused: the private denylist could not be checked, and a publish without that check is " +
        "not a checked one.",
      `Reason: ${reason}.`,
      `Fix the file (its path is ${publicDenylistPath()}), or remove it to fall back to the built-in generic set. If this publish is genuinely fine, an operator can set ${HYGIENE_ESCAPE_HATCH}=0.`,
    ].join("\n"),
    context,
    surface,
  );
}

/**
 * The refusal for the first problem in a scan: an unreadable surface wins over
 * a clean-looking text, because "I could not read it" is the more urgent thing
 * for the agent to fix.
 */
export function refusalFor(
  problem: ScanProblem | undefined,
  hit: DenylistHitLocation | undefined,
  generic: { location: string; category: GenericCategory } | undefined,
  pushVerb: string | RefusalContext = "",
  context?: RefusalContext,
): string | undefined {
  const verb = typeof pushVerb === "string" ? pushVerb : "";
  const refusalContext = typeof pushVerb === "string" ? context : pushVerb;
  // A problem that owns its refusal says so, and its own words are printed:
  // wrapping it would restore the subject it deliberately carries once and append
  // the remedy for a body file to a sentence about a git read.
  if (problem?.selfRefusal === true)
    return withRefusalContext(problem.reason, refusalContext, problem.location);
  if (problem) return unreadableRefusal(problem.location, problem.reason, verb, refusalContext);
  if (hit) return denylistRefusal(hit, refusalContext);
  if (generic) return genericRefusal(generic.location, generic.category, refusalContext);
  return undefined;
}
