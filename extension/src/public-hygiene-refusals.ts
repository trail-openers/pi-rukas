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
  type GenericCategory,
  genericCategoryOf,
  matchDenylist,
  publicDenylistPath,
} from "./public-denylist.ts";
import { pushRemedy } from "./public-hygiene-push-source.ts";
import type { ScanProblem } from "./public-hygiene-types.ts";
import type { Decision } from "./public-hygiene-verdict.ts";
import {
  type RepoTarget,
  type TargetName,
  type VisibilityState,
  targetName,
} from "./public-hygiene-visibility.ts";

/** The escape hatch, quoted verbatim in every refusal so it is discoverable. */
export const HYGIENE_ESCAPE_HATCH = "PI_ENSEMBLE_PUBLIC_HYGIENE";

/** A denylist entry matched in a piece of public text. */
export interface DenylistHitLocation {
  /** Where in the publish the text sat: "body", "commit message (a1b2c3d)". */
  location: string;
  /** The forge surface, when the command identifies one. */
  surface?: string;
  /** The line number in the denylist. */
  line: number;
}

/** The visibility answer and resolved target supplied to every refusal arm. */
export interface RefusalContext {
  state: VisibilityState;
  target?: TargetName;
}

function redactTargetPart(value: string, deny: DenylistRead | undefined): string {
  if (deny?.state === "unreadable") return "<redacted>";
  if (deny?.state === "ok" && matchDenylist(deny.entries, value) !== undefined) {
    return "<redacted>";
  }
  return genericCategoryOf(value) === undefined ? value : "<redacted>";
}

/** Keep target diagnostics from becoming a second copy of a matched term. */
export function safeRefusalContext(
  context: RefusalContext,
  deny: DenylistRead | undefined,
): RefusalContext {
  const target = context.target;
  if (target === undefined) return context;
  return {
    ...context,
    target: {
      ...target,
      slug: redactTargetPart(target.slug, deny),
      ...(target.host === undefined ? {} : { host: redactTargetPart(target.host, deny) }),
    },
  };
}

/** A pure text call has no target evidence, so it must not claim public visibility. */
export const UNKNOWN_REFUSAL_CONTEXT: RefusalContext = {
  state: "could-not-check",
  target: targetName(undefined),
};

/** Build the context shared by the tool-call and driver seams. */
export function refusalContext(
  state: VisibilityState,
  target: RepoTarget | TargetName | undefined,
  deny?: DenylistRead,
): RefusalContext {
  const context = { state, target: targetName(target) };
  return deny === undefined ? context : safeRefusalContext(context, deny);
}

/** A stable, term-free description of where the target and its host came from. */
export function describeTarget(target: TargetName | undefined): string {
  if (target === undefined || target.slug === "unknown") {
    return "target unknown (forge host unknown)";
  }
  const source =
    target.source === "flag"
      ? "repository flag"
      : target.source === "endpoint"
        ? "API endpoint"
        : target.source === "origin"
          ? "clone's origin"
          : target.source === "remote"
            ? "push URL"
            : "forge adapter";
  const hostOrigin =
    target.hostSource === "origin" && target.source !== "origin"
      ? "; host taken from the clone's origin"
      : target.hostSource === "unknown"
        ? "; host could not be resolved from the clone's origin"
        : "";
  return `target ${target.slug} on forge ${target.host ?? "unknown host"} (${source}${hostOrigin})`;
}

function header(context: RefusalContext, kind: "denylist" | "generic" | "unreadable"): string {
  if (context.state === "confirmed-public") {
    return "Refused: this publish would put private text in a public repository.";
  }
  const held =
    kind === "denylist"
      ? "the text was held because the private denylist matched"
      : kind === "generic"
        ? "the text was held because the built-in private-text check matched"
        : "the publish text could not be read";
  return `Refused: this publish could not be checked; ${held}; the target's visibility could not be checked (${describeTarget(context.target)}).`;
}

export function targetContextLine(context: RefusalContext): string {
  if (context.state === "could-not-check") {
    return `Target visibility could not be checked (${describeTarget(context.target)}).`;
  }
  const target = context.target;
  if (
    target !== undefined &&
    (target.source === "flag" || target.source === "endpoint" || target.hostSource === "origin")
  ) {
    return `Target: ${describeTarget(target)}.`;
  }
  return "";
}

function confirmedTargetLine(context: RefusalContext): string {
  return context.state === "confirmed-public" ? targetContextLine(context) : "";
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
  context: RefusalContext = UNKNOWN_REFUSAL_CONTEXT,
): string {
  const targetLine = confirmedTargetLine(context);
  return [
    context.state === "confirmed-public"
      ? "Refused: this publish could not be checked, and an unchecked publish is not a clean one."
      : header(context, "unreadable"),
    ...(targetLine === "" ? [] : [targetLine]),
    `The ${what} ${reason}.`,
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
  context: RefusalContext = UNKNOWN_REFUSAL_CONTEXT,
): string {
  const targetLine = confirmedTargetLine(context);
  return [
    header(context, "denylist"),
    ...(targetLine === "" ? [] : [targetLine]),
    `A private-denylist entry matched the ${hit.surface ?? hit.location} (denylist line ${hit.line}).`,
    remedy(hit.line),
  ].join("\n");
}

/** The generic set matched in a piece of public text (no file, no line). */
export function genericRefusal(
  location: string,
  category: GenericCategory,
  context: RefusalContext = UNKNOWN_REFUSAL_CONTEXT,
): string {
  const targetLine = confirmedTargetLine(context);
  const what =
    category === "private-ipv4"
      ? "a private network address (10/8, 172.16/12, 192.168/16 or 100.64/10)"
      : "a personal home directory path";
  return [
    header(context, "generic"),
    ...(targetLine === "" ? [] : [targetLine]),
    `The ${location} contains ${what}. This check is built in — it applies whether or not a denylist file exists, so there is no line to look up.`,
    [`Category: ${category}.`],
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
  context: RefusalContext = UNKNOWN_REFUSAL_CONTEXT,
): string {
  const targetLine = targetContextLine(context);
  return [
    "Refused: the private denylist could not be checked, and a publish without that check is " +
      "not a checked one.",
    ...(targetLine === "" ? [] : [targetLine]),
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
  generic: { location: string; surface?: string; category: GenericCategory } | undefined,
  pushVerb = "",
  context?: RefusalContext,
): string | undefined {
  const effectiveContext = context ?? UNKNOWN_REFUSAL_CONTEXT;
  // A problem that owns its refusal says so, and its own words are printed:
  // wrapping it would restore the subject it deliberately carries once and append
  // the remedy for a body file to a sentence about a git read.
  if (problem?.probeWrite === true) return probeWriteRefusal(problem.location);
  if (problem?.selfRefusal === true) {
    // With no target evidence the historical whole-refusal contract is verbatim,
    // except that the old public claim can never survive without context.
    if (context === undefined && !problem.reason.includes("public repository")) {
      return problem.reason;
    }
    let reason = problem.reason;
    if (effectiveContext.state === "could-not-check" && reason.includes("public repository")) {
      reason = reason.replace(
        "Refused: this publish would put private text in a public repository.",
        () => header(effectiveContext, "unreadable"),
      );
    }
    const targetLine = targetContextLine(effectiveContext);
    if (
      targetLine === "" ||
      reason.includes(targetLine) ||
      reason.includes(describeTarget(effectiveContext.target))
    ) {
      return reason;
    }
    const newline = reason.indexOf("\n");
    return newline < 0
      ? `${reason}\n${targetLine}`
      : `${reason.slice(0, newline + 1)}${targetLine}\n${reason.slice(newline + 1)}`;
  }
  if (problem)
    return unreadableRefusal(
      problem.surface ?? problem.location,
      problem.reason,
      pushVerb,
      effectiveContext,
    );
  if (hit) return denylistRefusal(hit, effectiveContext);
  if (generic)
    return genericRefusal(generic.surface ?? generic.location, generic.category, effectiveContext);
  return undefined;
}
