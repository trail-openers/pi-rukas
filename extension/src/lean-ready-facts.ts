/**
 * lean-ready-facts — what the direct gate and the `review` step record for the ready verdict
 * (`lean-ready-verdict.ts`). A fact that could not be read is left out, which withholds a `yes`.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import type { ProofFacts } from "./lean-direct-certificate-read.ts";
import type { CommandLeg } from "./lean-direct-command.ts";
import { isDocument } from "./lean-direct-fold.ts";
import type { GateReady, ReviewReady } from "./lean-ready-verdict.ts";
import { globMatches, testLocationOf } from "./lean/config-test-location.ts";
import { type WorkConfig, protectedPathsOf } from "./lean/config.ts";
import { protectedGlobMatches } from "./lean/protected-globs.ts";
import { specFor } from "./lean/spec-for.ts";
import type { Criterion } from "./lean/spec.ts";
import { gitQuiet } from "./lean/specify-reset.ts";
import type { ContractSource } from "./lean/state-derived-spec.ts";
import type { VerifyExec } from "./lean/verify-types.ts";
import { isDoctrineProsePath, isProtectedPath } from "./work-driver-doctrine.ts";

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
 * A detected pytest ran nothing for a source file of another language.
 */
function decidesTests(file: string, verify: WorkConfig["verify"], detected: boolean): boolean {
  const loc = testLocationOf(verify);
  const name = path.basename(file);
  return (
    loc === undefined ||
    (detected && SOURCE.test(name) && !name.endsWith(".py")) ||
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
  at: {
    wt: string;
    baseSha: string;
    head: string;
    config: Pick<WorkConfig, "verify" | "lean">;
    detected: boolean;
  },
  legs: readonly { doubts?: string[]; idle?: string[] }[],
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
  // A test that runs on neither side protects nothing, unless the change touched its file (or, for a
  // package that cannot be collected, a file in it).
  const changed = files.map((f) => `${f.replace(/\.py$/, "").replaceAll("/", ".")}.`);
  const isTouched = (test: string): boolean => {
    const at = `${test.split("::", 1)[0] ?? ""}.`;
    return changed.some((f) => at.startsWith(f) || f.startsWith(at));
  };
  const idle = legs.flatMap((l) => l.idle ?? []);
  const touched = idle.filter(isTouched);
  return {
    idle: idle.length - touched.length,
    doubts: legs
      .flatMap((l) => l.doubts ?? [])
      .concat(touched)
      .concat(files.filter((f) => decidesTests(f, at.config.verify, at.detected))),
    heldPaths: files.filter((f) => isHeld(f, protectedPathsOf(at.config) ?? [])),
    failed: failed.map((c) => c.id),
    unproven: criteria.length === 0 ? ["no criteria"] : open.map((c) => `${c.id} (${c.verify})`),
    ...(leg?.criteria === undefined ? {} : { ticket: ticketOf(criteria) }),
  };
}

export function reviewReady(run: ContractSource, facts: ProofFacts): ReviewReady | undefined {
  const { head, issueBody, judged = [], complete, refMoved, holds } = facts;
  const spec = specFor(issueBody ?? "", run);
  if (head === undefined || !spec.ok) return undefined;
  const regressions = judged.filter((j) => j.verdict.proven && j.verdict.regression === true);
  // Only a check that is green at the head settles one: a red at the base too may be a missing feature.
  const settled = judged.filter(
    (j) => j.verdict.greenAtHead && !["CRITICAL", "HIGH"].includes(j.finding.severity),
  );
  return {
    head,
    complete: complete === true && refMoved !== true,
    regressions: regressions.length,
    unsettled: judged.length - regressions.length - settled.length,
    ...(holds ?? { held: [], unjudged: judged.length, cut: false }),
    ticket: ticketOf(spec.spec.criteria),
    noCommand: !spec.spec.criteria.some((c) => c.verify === "command"),
  };
}
