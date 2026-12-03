/**
 * lean-direct-proof-fix-prompt — the proof fixer's brief, and the one thing read from its reply: the
 * dispute valve (`lean-direct-proof-fix.ts`, #2751).
 *
 * A blocking check fails at the head and passed at the base, and that is all the runs prove: whether the
 * change broke what it asserts is the REVIEWER's reading, which may be wrong. It may assert old behaviour
 * the issue asked to change, or pass at the base for want of the code it is about. So the brief has the
 * fixer weigh the issue first, and the fixer may answer a finding with `DISPUTE: <check path> | <the issue
 * sentence>`. The driver honours it only when the check is a blocking one and the quote is ONE COMPLETE
 * sentence or list item of the issue (whitespace, outer quotes and the full stop aside). It cannot tell
 * whether that sentence bears on the check, so a disputed finding is always listed as disputed. Everything
 * else in the reply is prose; the driver judges the round by re-running the checks.
 */
import type { ProofFinding } from "./lean-direct-proof-review-checks.ts";
import { closesFenceLine, normalizeProse, parsePiSpec, stripPiSpecBlocks } from "./lean/spec.ts";
import { fenceText } from "./lean/text-fence.ts";

const ISSUE_MAX = 12_000;
const PREVIOUS_MAX = 4_000;
/** The fewest words a quoted sentence must carry: "Keep it." says nothing about a check. */
const DISPUTE_MIN_WORDS = 4;

/** One honoured dispute: the check it removes from the blocking set, and the sentence it quotes. */
export interface Dispute {
  check: string;
  sentence: string;
}

const DISPUTE_LINE = /^DISPUTE: ([^|]+?) \| (.+)$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;
/** A sentence ends at `.`, `!` or `?` (and what closes it) before a word that is not lower case; the
 *  full stop of "e.g." and its kin ends none. */
const SENTENCE_END = /(?<!\b(?:e\.g|i\.e|cf|vs)\.)(?<=[.!?]["'”)*_`]*)\s+(?!\p{Ll})/u;

/** A quote as it is compared: one line, without its outer quotes and its closing punctuation. */
const bare = (s: string): string => normalizeProse(s).replace(/^["'“*_`\s]+|["'”*_`\s.!?]+$/g, "");

/** The complete sentences and list items of the issue: its prose (no heading, no fenced code) and, from
 *  its spec block, the problem and each criterion. */
function issueSentences(issueBody: string): Set<string> {
  const out = new Set<string>();
  const add = (text: string, item: boolean): void => {
    if (item) out.add(bare(text));
    for (const s of normalizeProse(text).split(SENTENCE_END)) out.add(bare(s));
  };
  const prose = (body: string): void => {
    let block: string[] = [];
    let item = false;
    let quoted = false;
    let fence: string | undefined;
    const flush = (): void => {
      if (block.length > 0) add(block.join(" "), item);
      block = [];
      item = false;
    };
    for (const raw of body.split(/\r?\n/)) {
      if (fence !== undefined) {
        if (closesFenceLine(raw, fence[0] as string, fence.length)) fence = undefined;
        continue;
      }
      const line = raw.replace(/^\s*(?:>\s?)+/, "");
      fence = FENCE.exec(line)?.[1];
      const starts = LIST_ITEM.test(line) || quoted !== (line !== raw);
      quoted = line !== raw;
      if (fence !== undefined || starts || line.trim() === "" || /^\s*#{1,6}\s/.test(line)) flush();
      if (fence !== undefined || /^\s*#{1,6}\s/.test(line) || line.trim() === "") continue;
      item = item || LIST_ITEM.test(line);
      block.push(line.replace(LIST_ITEM, ""));
    }
    flush();
  };
  prose(stripPiSpecBlocks(issueBody));
  const spec = parsePiSpec(issueBody);
  if (spec.ok) {
    prose(spec.spec.problem);
    for (const c of spec.spec.criteria) add(c.text, true);
  }
  return out;
}

/**
 * The disputes the driver honours, and why it refused the others that name a blocking check: the next
 * fixer is told.
 */
export function readDisputes(
  reply: string,
  blocking: readonly ProofFinding[],
  issueBody: string,
): { honoured: Dispute[]; refused: string[] } {
  const sentences = issueSentences(issueBody);
  const honoured: Dispute[] = [];
  const refused: string[] = [];
  for (const line of reply.split("\n")) {
    const m = DISPUTE_LINE.exec(line.trim());
    if (m === null) continue;
    const check = (m[1] as string).trim();
    const sentence = normalizeProse(m[2] as string);
    const quote = bare(sentence);
    if (!blocking.some((f) => f.check === check) || honoured.some((d) => d.check === check))
      continue;
    if (quote.split(" ").length < DISPUTE_MIN_WORDS || !sentences.has(quote))
      refused.push(
        `the dispute of ${check} was refused: its quote is not one complete sentence or list item of the issue (four words or more)`,
      );
    else honoured.push({ check, sentence });
  }
  return { honoured, refused };
}

export function proofFixPrompt(o: {
  issue: number;
  issueBody: string;
  worktree: string;
  baseSha: string;
  blocking: readonly ProofFinding[];
  /** Why the round before this one did not count, when there was one. */
  previous?: string;
}): string {
  const rows = o.blocking
    .map((f) => `- ${f.severity}: ${f.claim}\n  check: \`${f.check}\`\n  command: \`${f.command}\``)
    .join("\n");
  return [
    `You work on the implementation of issue #${String(o.issue)} in ${o.worktree}. A reviewer wrote the checks below. The driver ran each one: all three runs at this head failed on an assertion, and the one run at the base commit ${o.baseSha} passed. That is all the runs prove. Why it passed there, and whether the change broke what the check asserts, is for you to find out: the reviewer may be wrong, and the check may assert old behaviour the issue asked to change.`,
    `## Issue\n\n${fenceText(o.issueBody, ISSUE_MAX)}`,
    `## The failing checks\n\n${rows}\n\nThe check files are in the tree at those paths. Run a check's command from the tree's root to see it fail.`,
    ...(o.previous === undefined
      ? []
      : [
          `## The round before this one\n\nIt brought the work no further, and its edits are not in the tree. Why:\n\n${fenceText(o.previous, PREVIOUS_MAX)}`,
        ]),
    [
      "## Your job",
      "",
      `Weigh the issue first, for each check: does the issue ask for the behaviour the check asserts to change? If it does, do not make the check pass; dispute it (below). If it does not, repair what the check shows while keeping everything the issue asked for. \`git diff ${o.baseSha}\` shows the change. Where the change touched something the issue did not need, putting that back is a right repair; taking back what the issue asked for is not.`,
      "",
      "Do not edit the check files and do not edit or add tests: the driver re-runs its own copy of each check, and every check or test file you change is reverted before the head ships. Do not commit, push, rebase or reset; leave your edits in the tree.",
      "",
      "The driver keeps your round only if at least one of these checks now passes, no check that was disputed passes, every reviewer check that passed still passes, the driver's own checks of the behaviour the issue asks for (not shown to you) still pass, and the project's own gate is no worse. Otherwise your edits are thrown away.",
      "",
      "## Dispute",
      "",
      "A check may assert old behaviour that the issue asks to change, or otherwise contradict the issue. Do not make such a check pass. Reply with one line for it, quoting, word for word, ONE COMPLETE sentence or list item of the issue (four words or more): the one that asks for the change or that the check contradicts. A disputed check is reported as disputed, not as fixed:",
      "",
      "DISPUTE: <check path> | <the issue sentence>",
    ].join("\n"),
  ].join("\n\n");
}
