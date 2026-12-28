/**
 * lean-direct-proof-review-repath — #2761: a HIGH or CRITICAL finding whose check the PATH rules
 * refused (tracked at the head or the base, missing, outside the tree) is re-asked once, on the
 * reviewer's own session, to be written as a new untracked file.
 *
 * bench c55: in 2 of 3 readable reviews every HIGH finding was lost to where its check sat
 * (an absolute path; an edited tracked test), not to what its runs showed. The re-ask is the #2757
 * seam (`askReviewerOnce`) and is held to the first reply the same way: what it may change is only
 * the refused findings' check path and command. Each answer line is matched to a refused finding by
 * POSITION; it must be at a severity no lower and name a path that is not the refused one and not
 * another finding's. The finding then keeps the first reply's severity and claim verbatim, so a
 * re-ask can neither re-word a claim nor touch the first reply's other findings. Whatever the new
 * path proves is then judged by the same rules as any check; nothing about "proven" changes.
 *
 * There is ONE re-ask per review in total: when #2757's unreadable-reply re-ask ran, a refused
 * finding is not re-asked and its record says so.
 */
import path from "node:path";
import {
  PROOF_MAX_FINDINGS,
  PROOF_SEVERITIES,
  type PathRefusal,
  type ProofFinding,
  type ProofReply,
  REVIEW_DONE,
  checkPathRule,
  parseProofReply,
  treeRelative,
} from "./lean-direct-proof-review-checks.ts";
import type { ProofNormalised } from "./lean-direct-proof-review-normalise.ts";
import { type ReaskOpts, askReviewerOnce } from "./lean-direct-proof-review-reask.ts";
import { trackedAt } from "./lean-direct-proof-review-tree.ts";
import { runnerNote } from "./lean-direct-proof-runner.ts";
import type { ReviewDeps } from "./lean/review-args.ts";

/** What the record says of a finding's path (#2758): the rule that refused its first check, whether
 *  a re-ask re-pathed it, and why not when it was refused and not re-pathed. */
export type PathNote = { rule: PathRefusal["rule"]; repathed: boolean; miss?: string };

export const TRACKED: PathRefusal = {
  rule: "tracked",
  why: "the check path is tracked at the head or the base, not a check",
};

/** Each finding the path rules refuse, read in `scratch` before it is reset: tracked first. */
export async function pathRefusals(
  deps: ReviewDeps,
  scratch: string,
  refs: readonly string[],
  findings: readonly ProofFinding[],
): Promise<Map<ProofFinding, PathRefusal>> {
  const out = new Map<ProofFinding, PathRefusal>();
  for (const f of findings) {
    const bad = (await trackedAt(deps, scratch, refs, f.check))
      ? TRACKED
      : checkPathRule(scratch, f.check);
    if (bad !== undefined) out.set(f, bad);
  }
  return out;
}

const rank = (f: ProofFinding): number => PROOF_SEVERITIES.indexOf(f.severity);
const norm = (check: string): string => path.posix.normalize(check);
const line = (f: ProofFinding): string =>
  `FINDING: ${f.severity} | ${f.check} | ${f.command} | ${f.claim}`;

/** The re-ask's prompt: the refused findings, each with its rule, and the one way to fix them. */
export function repathPrompt(
  refused: readonly (readonly [ProofFinding, PathRefusal])[],
  testRunner?: string,
): string {
  return [
    "These findings of yours could not be checked because of WHERE their check file is:",
    "",
    ...refused.map(([f, r], i) => `${String(i + 1)}. ${line(f)}\n   refused: ${r.why}`),
    "",
    `The rule: a check is a NEW file you create now, never an existing file edited, untracked at the head and the base, inside this tree, and named by its path relative to the tree root. Everything else is reset before the checks run.${runnerNote(testRunner, "<new check path>")}`,
    "For each finding above, write its check as such a new file (the same defect, the same claim). Then reply with ONLY one finding line per finding above, in the same order and at the same severity, then the done line as the very last line. No other finding, no heading, bullet, bold, backticks, prose or code fence:",
    "",
    "FINDING: <CRITICAL|HIGH|MEDIUM|LOW> | <new check path relative to the tree root> | <command that runs it from the tree root> | <the same claim>",
    REVIEW_DONE,
  ].join("\n");
}

/**
 * Read the answer against the refused findings: a replacement finding per position, or why that one
 * was not re-pathed. A wrong count or an unreadable answer re-paths none.
 */
export function readAnswer(
  reply: ProofReply,
  cwd: string,
  refused: readonly ProofFinding[],
  others: readonly ProofFinding[],
): (ProofFinding | string)[] {
  if (!reply.ok) return refused.map(() => `its answer was unreadable: ${reply.why}`);
  if (reply.findings.length !== refused.length)
    return refused.map(
      () =>
        `it answered ${String(reply.findings.length)} finding line(s) for ${String(refused.length)} refused`,
    );
  // Every path a finding already names — the other findings' and every refused original — spelled
  // one way, so `./x` cannot alias `x`.
  const taken = new Set([...others, ...refused].map((f) => norm(f.check)));
  return refused.map((f, i) => {
    const g = treeRelative(cwd, reply.findings[i] as ProofFinding);
    const check = norm(g.check);
    if (rank(g) > rank(f)) return `it downgraded ${f.severity} to ${g.severity}`;
    if (g.claim.trim() !== f.claim.trim()) return "it changed the claim";
    if (check === norm(f.check)) return "it kept the refused path";
    if (taken.has(check)) return `it named another finding's check ${check}`;
    taken.add(check);
    return { ...f, check, command: g.command };
  });
}

export type RepathOutcome = {
  /** The findings to judge, the re-pathed ones in their refused finding's place. */
  findings: ProofFinding[];
  notes: Map<ProofFinding, PathNote>;
  /** How many findings a re-ask child was asked about (0: no child ran), and whether one ran. */
  asked: number;
  ran: boolean;
  /** What reading the answer normalised, for the reason. */
  normalised?: ProofNormalised;
};

/**
 * Re-ask the refused HIGH/CRITICAL findings among the first `PROOF_MAX_FINDINGS`, once, unless
 * `spent` (the review's one re-ask is gone) or `late` (the step's clock stopped it) says no.
 */
export async function repathRefused(
  deps: ReviewDeps,
  o: {
    findings: readonly ProofFinding[];
    refusals: ReadonlyMap<ProofFinding, PathRefusal>;
    spent: boolean;
    late: () => string | undefined;
    reask: ReaskOpts;
    testRunner?: string | undefined;
  },
): Promise<RepathOutcome> {
  const notes = new Map<ProofFinding, PathNote>();
  for (const [f, r] of o.refusals) notes.set(f, { rule: r.rule, repathed: false });
  const blocking = o.findings
    .slice(0, PROOF_MAX_FINDINGS)
    .filter((f) => o.refusals.has(f) && (f.severity === "CRITICAL" || f.severity === "HIGH"));
  const none = { findings: [...o.findings], notes, asked: 0, ran: false };
  if (blocking.length === 0) return none;
  const miss = (why: string): RepathOutcome => {
    for (const f of blocking) notes.set(f, { ...(notes.get(f) as PathNote), miss: why });
    return none;
  };
  if (o.spent) return miss("no re-ask: the review's one re-ask was spent");
  const late = o.late();
  if (late !== undefined) return miss(`no re-ask: ${late}`);
  const refused = blocking.map((f) => [f, o.refusals.get(f) as PathRefusal] as const);
  const asked = await askReviewerOnce(deps, o.reask, repathPrompt(refused, o.testRunner));
  const out = { asked: asked.ran ? blocking.length : 0, ran: asked.ran };
  if (!asked.ok) return { ...miss(asked.ran ? asked.why : `no re-ask: ${asked.why}`), ...out };
  const others = o.findings.filter((f) => !blocking.includes(f));
  const reply = parseProofReply(asked.text);
  const answers = readAnswer(reply, o.reask.cwd, blocking, others);
  const swap = new Map<ProofFinding, ProofFinding>();
  blocking.forEach((f, i) => {
    const a = answers[i] as ProofFinding | string;
    const note = notes.get(f) as PathNote;
    if (typeof a === "string") notes.set(f, { ...note, miss: a });
    else {
      notes.delete(f);
      notes.set(a, { rule: note.rule, repathed: true });
      swap.set(f, a);
    }
  });
  const normalised = reply.ok && swap.size > 0 ? reply.normalised : undefined;
  return {
    ...out,
    findings: o.findings.map((f) => swap.get(f) ?? f),
    notes,
    ...(normalised === undefined ? {} : { normalised }),
  };
}
