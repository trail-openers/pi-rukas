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

import { genericCategoryOf, publicDenylistPath, publicTextProblem } from "./public-denylist.ts";
import type { DenylistRead, GenericCategory } from "./public-denylist.ts";
import { pushRemedy } from "./public-hygiene-push-source.ts";
import type { ScanProblem } from "./public-hygiene-types.ts";
import type { Decision } from "./public-hygiene-verdict.ts";
import type { RepoTarget, VisibilityState } from "./public-hygiene-visibility.ts";

/** The escape hatch, quoted verbatim in every refusal so it is discoverable. */
export const HYGIENE_ESCAPE_HATCH = "PI_ENSEMBLE_PUBLIC_HYGIENE";

/** A denylist entry matched in a piece of public text. */
export interface DenylistHitLocation {
  /** Where in the publish the text sat: "body", "commit message (a1b2c3d)". */
  location: string;
  /** The line number in the denylist. */
  line: number;
}

/** The visibility answer and resolved target supplied to every refusal arm. */
export interface RefusalContext {
  visibility: VisibilityState;
  target?: RepoTarget | string;
  /** Set when the target name itself matched the private check. */
  targetWithheld?: boolean;
  /** Keep a safe host while withholding a slug the unreadable list cannot judge. */
  targetSlugWithheld?: boolean;
  /** A safe, fixed reason when no repository slug could be resolved. */
  resolution?: string;
}

/** The fail-closed context used by callers that have no target information. */
export const UNKNOWN_REFUSAL_CONTEXT: RefusalContext = { visibility: "could-not-check" };

/** Resolver details are not safe to interpolate into a transcript. */
export const SAFE_TARGET_RESOLUTION = "target resolution failed; repository name withheld";

/** Standalone constructors retain their original wording when no state is supplied. */
const LEGACY_REFUSAL_CONTEXT: RefusalContext = { visibility: "confirmed-public" };

/** Name the resolved repository without ever adding its text to the refusal. */
export function refusalTargetName(context: RefusalContext): string {
  if (context.targetWithheld === true) {
    return "resolved target name withheld because it matched the private check";
  }
  const target = context.target;
  if (context.targetSlugWithheld === true && target !== undefined && typeof target !== "string") {
    const host = (target.host ?? "unknown host").replace(/[\r\n\t]/g, " ");
    return `repository name withheld because the private denylist could not be read; host: ${host}`;
  }
  if (typeof target === "string") return target;
  if (target === undefined) {
    return context.resolution === undefined
      ? "unresolved; the forge host could not be determined"
      : `unresolved (${SAFE_TARGET_RESOLUTION})`;
  }
  const slug = `${target.owner}/${target.repo}`.replace(/[\r\n\t]/g, " ");
  const host = (target.host ?? "unknown host").replace(/[\r\n\t]/g, " ");
  const source =
    target.source === "flag"
      ? "repository from the -R/--repo flag"
      : target.source === "endpoint"
        ? "repository from the API endpoint"
        : target.source === "origin"
          ? "repository and host from the clone's origin"
          : target.source === "remote"
            ? "repository and host from the push remote"
            : target.source === "forge"
              ? "repository and host from the forge adapter"
              : "resolved target";
  const hostSource =
    (target.hostSource === "origin" || target.hostSource === "origin-same-target") &&
    target.source !== "origin"
      ? "; host taken from the clone's origin"
      : target.hostSource === "unknown"
        ? "; host could not be determined"
        : "";
  return `${slug} on ${host} (${source}${hostSource})`;
}

const UNCHECKED_PUBLISH_HEADER =
  "Refused: this publish could not be checked, and an unchecked publish is not a clean one.";

function visibilityHeader(context: RefusalContext): string {
  return context.visibility === "confirmed-public"
    ? "Refused: this publish would put private text in a public repository."
    : "Refused: this publish could not be checked because the target's visibility could not be checked.";
}

function contextLines(context: RefusalContext): string[] {
  return context.visibility === "confirmed-public"
    ? []
    : [`Target: ${refusalTargetName(context)}.`];
}

/** Judge a name even when the operator's denylist itself cannot be read. */
function privateName(text: string, deny: DenylistRead): boolean {
  if (deny.state === "unreadable") return genericCategoryOf(text) !== undefined;
  return publicTextProblem(text, deny, true) !== undefined;
}

/** Withhold a target name if naming it would disclose the matched private text. */
export function sanitizeRefusalContext(
  context: RefusalContext,
  deny: DenylistRead,
): RefusalContext {
  if (context.resolution !== undefined && privateName(context.resolution, deny)) {
    return { ...context, resolution: SAFE_TARGET_RESOLUTION };
  }
  const target = context.target;
  if (
    target === undefined ||
    context.targetWithheld === true ||
    context.targetSlugWithheld === true
  ) {
    return context;
  }
  if (deny.state === "unreadable") {
    if (typeof target === "string") {
      return { ...context, target: undefined, targetWithheld: true };
    }
    const host =
      target.host !== undefined && !privateName(target.host, deny)
        ? target.host.replace(/[\r\n\t]/g, " ")
        : undefined;
    return host === undefined
      ? { ...context, target: undefined, targetWithheld: true }
      : { ...context, targetSlugWithheld: true };
  }
  const names =
    typeof target === "string"
      ? [target, ...target.split(/\s+/).flatMap((part) => part.split("/"))]
      : [
          target.host ?? "",
          target.owner,
          target.repo,
          ...(target.host ?? "").split("."),
          ...target.owner.split("/"),
          ...target.repo.split("/"),
          `${target.host ?? ""}/${target.owner}/${target.repo}`,
          `${target.owner}/${target.repo}`,
          `${target.owner}/${target.repo} on ${target.host ?? "unknown host"}`,
        ];
  // Judge the exact host/owner/repo spelling as well as the refusal spelling:
  // an anchored denylist entry can name one path segment without matching the
  // space-separated form used by an older sanitizer.
  if ([...names, refusalTargetName(context)].some((name) => privateName(name, deny))) {
    return { ...context, target: undefined, targetWithheld: true };
  }
  return context;
}

/** The shared prefix for refusal arms that own a different header. */
export function refusalPrefix(context: RefusalContext): string {
  return context.visibility === "confirmed-public"
    ? ""
    : [visibilityHeader(context), ...contextLines(context)].join("\n");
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
  pushVerb = "",
  context: RefusalContext = LEGACY_REFUSAL_CONTEXT,
): string {
  const knownPublic = context.visibility === "confirmed-public";
  return [
    knownPublic ? UNCHECKED_PUBLISH_HEADER : visibilityHeader(context),
    ...contextLines(context),
    `The ${what} ${reason}.`,
    ...(knownPublic ? [] : [`The text was held because the ${what} could not be read.`]),
    `Fix why it could not be read and run the command again — ${remedyFor(what, pushVerb)}. If this publish is genuinely fine, an operator can set ${HYGIENE_ESCAPE_HATCH}=0.`,
  ].join("\n");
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
export function denylistRefusal(
  hit: DenylistHitLocation,
  context: RefusalContext = LEGACY_REFUSAL_CONTEXT,
): string {
  const knownPublic = context.visibility === "confirmed-public";
  return [
    visibilityHeader(context),
    ...contextLines(context),
    `A private-denylist entry matched the ${hit.location} (denylist line ${hit.line}).`,
    ...(knownPublic ? [] : ["The text was held because a private-denylist entry matched."]),
    remedy(hit.line),
  ].join("\n");
}

/** The operator-facing name of a built-in private-data category. */
export function genericCategoryLabel(category: GenericCategory): string {
  return category === "private-ipv4" ? "private network address" : "personal home directory path";
}

/** The generic set matched in a piece of public text (no file, no line). */
export function genericRefusal(
  location: string,
  category: GenericCategory,
  context: RefusalContext = LEGACY_REFUSAL_CONTEXT,
): string {
  const what =
    category === "private-ipv4"
      ? `a ${genericCategoryLabel(category)} (10/8, 172.16/12, 192.168/16 or 100.64/10)`
      : `a ${genericCategoryLabel(category)}`;
  const knownPublic = context.visibility === "confirmed-public";
  return [
    visibilityHeader(context),
    ...contextLines(context),
    `The ${location} contains ${what}. This check is built in — it applies whether or not a denylist file exists, so there is no line to look up.`,
    ...(knownPublic ? [] : ["The text was held because the built-in private-data check matched."]),
    `Rewrite the ${location} to name the thing instead of the address or the path (an example address from RFC 5737 such as 192.0.2.10, or a placeholder like /home/dev/). If this publish is genuinely fine, an operator can set ${HYGIENE_ESCAPE_HATCH}=0.`,
  ].join("\n");
}

/** A degenerate body that looks like a capability probe, not a real publish. */
export function probeWriteRefusal(location: string): string {
  return [
    "Refused: this publish looks like a capability probe, not a real body.",
    `The ${location} is one character repeated at least 8 times after trimming.`,
    "stage the real body and retry, or stop and report.",
    "If this is a real body, an operator can set PI_ENSEMBLE_PROBE_WRITE_GUARD=0; PI_ENSEMBLE_PUBLIC_HYGIENE=0 disables the whole hygiene guard.",
  ].join("\n");
}

/** The decision for a degenerate probe body, before repository visibility is consulted. */
export function probeWriteDecision(scan: { problems: ScanProblem[] }): Decision | undefined {
  const problem = scan.problems.find((problem) => problem.probeWrite === true);
  if (problem === undefined) return undefined;
  return {
    reason: probeWriteRefusal(problem.location),
    verdict: {
      kind: "probe-write",
      location: problem.location,
      length: problem.textLength ?? 0,
    },
  };
}

/** A publish whose text this guard could not read. */

/** The denylist file is configured but unreadable, so the private check cannot run. */
export function denylistUnreadableRefusal(
  reason: string,
  context: RefusalContext = LEGACY_REFUSAL_CONTEXT,
): string {
  const knownPublic = context.visibility === "confirmed-public";
  return [
    knownPublic
      ? "Refused: the private denylist could not be checked, and a publish without that check is not a checked one."
      : visibilityHeader(context),
    ...contextLines(context),
    ...(knownPublic ? [] : ["The private denylist could not be checked."]),
    `Reason: ${reason}.`,
    `Fix the file (its path is ${publicDenylistPath()}), or remove it to fall back to the built-in generic set. If this publish is genuinely fine, an operator can set ${HYGIENE_ESCAPE_HATCH}=0.`,
  ].join("\n");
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
  pushVerb = "",
  context?: RefusalContext,
): string | undefined {
  const refusalContext: RefusalContext = context ?? LEGACY_REFUSAL_CONTEXT;
  // A problem that owns its refusal says so, and its own words are printed:
  // wrapping it would restore the subject it deliberately carries once and append
  // the remedy for a body file to a sentence about a git read.
  if (problem?.probeWrite === true) return probeWriteRefusal(problem.location);
  if (problem?.selfRefusal === true) {
    if (context === undefined || context.visibility === "confirmed-public") return problem.reason;
    const prefix = refusalPrefix(refusalContext);
    // Keep the caller's reason, replacing only a legacy generic header when
    // there is one. Self-owned listing refusals name the git read, so add the
    // publish surface explicitly instead of dropping it with the old header.
    const oldHeader = `${UNCHECKED_PUBLISH_HEADER}\n`;
    const body = problem.reason.startsWith(oldHeader)
      ? problem.reason.slice(oldHeader.length)
      : problem.reason;
    return [prefix, `Publish surface: ${problem.location}.`, body]
      .filter((line) => line !== "")
      .join("\n");
  }
  if (problem) return unreadableRefusal(problem.location, problem.reason, pushVerb, refusalContext);
  if (hit) return denylistRefusal(hit, refusalContext);
  if (generic) return genericRefusal(generic.location, generic.category, refusalContext);
  return undefined;
}
