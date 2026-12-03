/**
 * lean-direct-proof-fix-prompt — the proof fixer's brief, and the one thing read from its reply: the
 * dispute valve (`lean-direct-proof-fix.ts`, #2751).
 *
 * A blocking check fails at the head and passes at the base: the change broke what it asserts. But it
 * is the REVIEWER's reading, which may be wrong: it may assert old behaviour the issue asked to change.
 * So the brief has the fixer weigh the issue first, and the fixer may answer a finding with
 * `DISPUTE: <check path> | <the issue sentence>`, and the driver honours it only when the check is a
 * blocking one and the sentence is quoted from the issue (whitespace aside). Everything else in the
 * reply is prose; the driver judges the round by re-running the checks, never by what the fixer says.
 */
import type { ProofFinding } from "./lean-direct-proof-review-checks.ts";
import { fenceText } from "./lean/text-fence.ts";

const ISSUE_MAX = 12_000;
/** The fewest words a quoted sentence must carry: a word or two is in every issue. */
const DISPUTE_MIN_WORDS = 4;

/** One honoured dispute: the check it removes from the blocking set, and the sentence it quotes. */
export interface Dispute {
  check: string;
  sentence: string;
}

const DISPUTE_LINE = /^DISPUTE: ([^|]+?) \| (.+)$/;
const words = (s: string): string => s.replace(/\s+/g, " ").trim();

/**
 * The disputes the driver honours: a `DISPUTE:` line naming a blocking finding's check and quoting a
 * sentence of at least four words that the issue body contains.
 */
export function readDisputes(
  reply: string,
  blocking: readonly ProofFinding[],
  issueBody: string,
): Dispute[] {
  const body = words(issueBody);
  const out: Dispute[] = [];
  for (const line of reply.split("\n")) {
    const m = DISPUTE_LINE.exec(line.trim());
    if (m === null) continue;
    const check = (m[1] as string).trim();
    const sentence = words(m[2] as string);
    if (!blocking.some((f) => f.check === check) || out.some((d) => d.check === check)) continue;
    if (sentence.split(" ").length < DISPUTE_MIN_WORDS || !body.includes(sentence)) continue;
    out.push({ check, sentence });
  }
  return out;
}

export function proofFixPrompt(o: {
  issue: number;
  issueBody: string;
  worktree: string;
  baseSha: string;
  blocking: readonly ProofFinding[];
}): string {
  const rows = o.blocking
    .map((f) => `- ${f.severity}: ${f.claim}\n  check: \`${f.check}\`\n  command: \`${f.command}\``)
    .join("\n");
  return [
    `You fix the implementation of issue #${String(o.issue)} in ${o.worktree}. A reviewer wrote checks that fail at this head; the driver ran each one three times and every run failed on an assertion, and each passes at the base commit ${o.baseSha}, so the change made for this issue broke what it asserts. Each check is the reviewer's reading, and it may be wrong: it may assert old behaviour the issue asked to change.`,
    `## Issue\n\n${fenceText(o.issueBody, ISSUE_MAX)}`,
    `## The failing checks\n\n${rows}\n\nThe check files are in the tree at those paths. Run a check's command from the tree's root to see it fail.`,
    [
      "## Your job",
      "",
      `Weigh the issue first, for each check: does the issue ask for the behaviour the check asserts to change? If it does, do not make the check pass; dispute it (below). If it does not, the change broke something the issue wanted kept: repair that while keeping everything the issue asked for. \`git diff ${o.baseSha}\` shows the change. Undoing the change is not a fix.`,
      "",
      "Do not edit the check files and do not edit or add tests: the driver re-runs its own copy of each check, and every check or test file you change is reverted before the head ships. Do not commit, push, rebase or reset; leave your edits in the tree.",
      "",
      "The driver keeps your round only if every file the change touched still differs from the base (a file put back to its base content, or an added file removed or moved, rejects the round), at least one of these checks now passes, no check you dispute now passes, every reviewer check that passed still passes, and the project's own gate is not red (unless it was already red for the same reason) and not worse than green when it was green. Otherwise your edits are thrown away.",
      "",
      "## Dispute",
      "",
      "A check may assert old behaviour that the issue asks to change, or otherwise contradict the issue. Do not make such a check pass. Reply with one line for it, quoting, word for word, the sentence of the issue that asks for the change or that the check contradicts:",
      "",
      "DISPUTE: <check path> | <the issue sentence>",
    ].join("\n"),
  ].join("\n\n");
}
