/**
 * lean-ready-facts — what the direct gate, the direct step, the `review` step and the handback record for
 * the ready verdict of a direct run. A fact that could not be read is left out, which withholds a `yes`.
 *
 * Only facts live here: counts, heads, lists and flags, each recorded by the step that saw it. What they
 * add up to is read from the step log later and never stored.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { isFullCommitSha } from "./commit-sha.ts";
import type { ProofFacts } from "./lean-direct-certificate-read.ts";
import type { CommandLeg } from "./lean-direct-command.ts";
import { isDocument } from "./lean-direct-fold.ts";
import { globMatches, testLocationOf } from "./lean/config-test-location.ts";
import { type WorkConfig, protectedPathsOf } from "./lean/config.ts";
import { protectedGlobMatches } from "./lean/protected-globs.ts";
import { specFor } from "./lean/spec-for.ts";
import type { Criterion } from "./lean/spec.ts";
import { gitQuiet } from "./lean/specify-reset.ts";
import type { ContractSource } from "./lean/state-derived-spec.ts";
import type { VerifyExec } from "./lean/verify-types.ts";
import type { DispatchResult } from "./types.ts";
import { isDoctrineProsePath, isProtectedPath } from "./work-driver-doctrine.ts";

/** What the direct gate saw beside its verdict. */
export interface GateReady {
  /** Why a green suite may not speak for every test the base has. */
  doubts: string[];
  /** The changed paths a person has to merge. */
  heldPaths: string[];
  /** The criteria whose command failed, and the others no command passed. */
  failed: string[];
  unproven: string[];
  /** The digest of the ticket's criteria; absent when their commands did not all run to an answer, and
   *  on an unprepared run, where no command ran. */
  ticket?: string;
}

/**
 * The review's findings, counted for the verdict. Every finding lands in one bucket:
 *  - `regressions`: proven at the head and green at the base, any severity;
 *  - `holding`: CRITICAL or HIGH, proven at the head, and red at the base too or never asked there,
 *    also when every reader weighing it lists it and the change ships (`lean-direct-proof-weigh.ts`);
 *  - `unjudged`: any severity, whose check never answered: refused, not run, stopped, or red at the head
 *    without proving anything (no assertion, an error before the tests, a flake);
 *  - `disclosed`: MEDIUM or LOW, proven at the head and not a regression;
 *  - the rest were refuted: the check passed at the head on every run a proof takes. Not counted.
 */
export interface ReviewReady {
  head: string;
  /** The review read every finding to its end, and no ref moved. */
  complete: boolean;
  regressions: number;
  holding: number;
  unjudged: number;
  disclosed: number;
  /** The run had no repair left when this review judged, so its word on the change is the last. */
  last: boolean;
  ticket: string;
  noCommand?: boolean;
}

/** The outcome fields recorded for the verdict: on `direct`, `review` and `handback`. */
export interface ReadyFields {
  /** The last developer child ended by itself, and its work is what shipped. */
  childEnded?: boolean;
  readyFacts?: ReviewReady;
  /** Origin's head of the run's branch, as the handback read it. */
  originHead?: string;
}

/** The paths that decide what a later run is checked by: the run's protected set, and these. */
export const isGateFile = (rel: string): boolean =>
  isProtectedPath(rel) || isDoctrineProsePath(rel) || /(^|\/)\.gitmodules$/i.test(rel);

/** One value for the whole criteria, so the gate and the review can be held to the same ticket. */
const ticketOf = (criteria: readonly Criterion[]): string =>
  createHash("sha256")
    .update(JSON.stringify(criteria.map((c) => [c.id, c.verify, c.text, c.command])))
    .digest("hex");

const SOURCE = /\.(?:[cm]?[jt]sx?|py|go|rs|rb|php|java|kt|swift|cs|c|cc|cpp|h|hpp|vue|svelte)$/;

/**
 * May a change to this file decide which tests run? Everything may, but a document or a source file, outside
 * the test tree, that no verify command names. Which tests are lost is not asked: that takes the base's whole suite.
 */
function decidesTests(file: string, verify: WorkConfig["verify"]): boolean {
  const loc = testLocationOf(verify);
  const name = path.basename(file);
  return (
    loc === undefined ||
    (!isDocument(file) &&
      (!SOURCE.test(name) || /test|spec|conf|setup|fixture|mock/i.test(file))) ||
    globMatches(loc.testGlob, name) ||
    loc.testDirs.some((dir) => dir !== "" && file.startsWith(`${dir}/`)) ||
    JSON.stringify(verify).includes(name)
  );
}

/** Does a person merge a change to this path? `x`: the file stands where a protected directory was. */
const isHeld = (file: string, globs: readonly string[]): boolean =>
  [file, `${file}/x`, file.toLowerCase()].some(isGateFile) ||
  globs.some((g) => protectedGlobMatches(g.toLowerCase(), file.toLowerCase()));

/** The direct gate's part. `leg` is what the ticket's commands answered. */
export async function gateReady(
  exec: VerifyExec,
  at: { wt: string; baseSha: string; head: string; config: WorkConfig },
  legs: readonly { doubts?: string[] | undefined }[],
  leg: CommandLeg | undefined,
): Promise<GateReady | undefined> {
  const argv = ["diff", "--name-only", "--no-renames", "-z", at.baseSha, at.head];
  const files = (await gitQuiet(exec, at.wt, argv))?.stdout.split("\0").filter((f) => f !== "");
  if (files === undefined) return undefined;
  const criteria = leg?.criteria ?? [];
  const open = criteria.filter((c) => leg?.executed[c.id] === undefined);
  // Of a leg that saw a failure, a command that neither passed nor was declined failed.
  const suspects = leg?.outcome.failed === undefined ? [] : open;
  const failed = suspects.filter((c) => c.verify === "command" && !leg?.notRunnable[c.id]);
  return {
    doubts: legs
      .flatMap((l) => l.doubts ?? [])
      .concat(files.filter((f) => decidesTests(f, at.config.verify))),
    heldPaths: files.filter((f) => isHeld(f, protectedPathsOf(at.config) ?? [])),
    failed: failed.map((c) => c.id),
    unproven: criteria.length === 0 ? ["no criteria"] : open.map((c) => `${c.id} (${c.verify})`),
    ...(leg?.criteria === undefined || leg.unprepared ? {} : { ticket: ticketOf(criteria) }),
  };
}

const SEVERE: readonly string[] = ["CRITICAL", "HIGH"];

/** The review's part, from what it judged. `last`: the run had no repair left. */
export function reviewReady(
  run: ContractSource,
  facts: ProofFacts,
  last: boolean,
): ReviewReady | undefined {
  const { head, issueBody, judged = [], complete, refMoved } = facts;
  const spec = specFor(issueBody ?? "", run);
  if (head === undefined || !spec.ok) return undefined;
  const count = { regressions: 0, holding: 0, unjudged: 0, disclosed: 0 };
  for (const { finding, verdict } of judged) {
    const severe = SEVERE.includes(finding.severity);
    if (verdict.proven && verdict.regression === true) count.regressions++;
    else if (verdict.greenAtHead === true && verdict.refused !== true) continue;
    else if (!verdict.proven) count.unjudged++;
    else count[severe ? "holding" : "disclosed"]++;
  }
  return {
    head,
    complete: complete === true && refMoved !== true,
    ...count,
    last,
    ticket: ticketOf(spec.spec.criteria),
    noCommand: !spec.spec.criteria.some((c) => c.verify === "command"),
  };
}

/**
 * How the developer children of one direct visit ended, for `childEnded`. The finisher's own end is the
 * answer, and a later child (a fix round, a review's fix) can only make it worse: it is briefed with red
 * tests or findings, not with what a cut finisher left undone. No finisher, or work put back, is `false`.
 */
export function childEndings() {
  let last = false;
  let now: boolean | undefined;
  return {
    /** A child is about to be bought. */
    start(): void {
      last = false;
    },
    /** A child answered; returns whether it answered in full, as the step reads it. */
    saw(result: DispatchResult, fired: unknown): boolean {
      const ok = result.ok && result.stopReason !== "length";
      last = ok && fired === undefined && result.boundedPartial === undefined;
      if (now !== undefined) now &&= last;
      return ok;
    },
    finisher(): void {
      now = last;
    },
    lost(): void {
      now = false;
    },
    ended: (): boolean => now === true,
  };
}

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isTexts = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === "string");
const isHead = (v: unknown): v is string => typeof v === "string" && isFullCommitSha(v);

/** {@link GateReady} from the gate or from a file. The verdict asks whether a list is empty, so a cap is safe. */
export function gateReadyField(v: unknown): { ready?: GateReady } {
  if (!isMap(v)) return {};
  const lists = [v.doubts, v.heldPaths, v.failed, v.unproven];
  if (!lists.every(isTexts)) return {};
  const [doubts = [], heldPaths = [], failed = [], unproven = []] = lists.map((list) =>
    list.slice(0, 25).map((x) => x.slice(0, 300)),
  );
  const ticket = typeof v.ticket === "string" ? { ticket: v.ticket } : {};
  return { ready: { doubts, heldPaths, failed, unproven, ...ticket } };
}

const isReview = (v: unknown): v is ReviewReady =>
  isMap(v) &&
  isHead(v.head) &&
  typeof v.complete === "boolean" &&
  typeof v.last === "boolean" &&
  [v.regressions, v.holding, v.unjudged, v.disclosed].every(
    (n) => Number.isSafeInteger(n) && (n as number) >= 0,
  ) &&
  typeof v.ticket === "string" &&
  (v.noCommand === undefined || typeof v.noCommand === "boolean");

/** The verdict's fields of a loaded outcome. A malformed one is dropped, which can only withhold a `yes`. */
export function readyFields(oc: Record<string, unknown>): ReadyFields {
  const { childEnded, readyFacts, originHead } = oc;
  return {
    ...(typeof childEnded === "boolean" ? { childEnded } : {}),
    ...(isReview(readyFacts) ? { readyFacts: reviewOf(readyFacts) } : {}),
    ...(isHead(originHead) ? { originHead } : {}),
  };
}

/** A checked record, rebuilt so no field the loader does not know rides into the log. */
function reviewOf(v: ReviewReady): ReviewReady {
  const { head, complete, regressions, holding, unjudged, disclosed, last, ticket, noCommand } = v;
  const counts = { regressions, holding, unjudged, disclosed };
  return {
    head,
    complete,
    ...counts,
    last,
    ticket,
    ...(noCommand === undefined ? {} : { noCommand }),
  };
}
