/**
 * The closed allow-list for the words a reviewer may put after the none sentinel and its dash. The
 * default is the other way round from a deny-list: a word is safe ONLY because it appears here, so a
 * word nobody recognised holds the line as an unreadable finding instead of reading as a denial.
 * Everything below speaks about the REVIEW and its evidence — the thing looked for and not found, the
 * verdict on it, where in the run that verdict was made — and none of it can name behaviour of the
 * change, which is what a finding is. A defect noun (`defect`) needs a denial word beside it to say
 * that it is absent.
 */
export const ASIDE_ALLOW_LIST = [
  "a",
  "again",
  "all",
  "an",
  "and",
  "another",
  "any",
  "at",
  "available",
  "base",
  "caveat",
  "caveats",
  "check",
  "checks",
  "comment",
  "comments",
  "complete",
  "confirmed",
  "defect",
  "defects",
  "detected",
  "doc",
  "docs",
  "documentation",
  "each",
  "error",
  "errors",
  "ever",
  "every",
  "failure",
  "failures",
  "finding",
  "findings",
  "formatting",
  "found",
  "green",
  "head",
  "identified",
  "issue",
  "issues",
  "left",
  "n/a",
  "na",
  "neither",
  "nil",
  "nit",
  "nits",
  "no",
  "none",
  "noted",
  "nothing",
  "observed",
  "open",
  "or",
  "outstanding",
  "overall",
  "problem",
  "problems",
  "provable",
  "red",
  "raised",
  "readme",
  "regression",
  "regressions",
  "remaining",
  "report",
  "reported",
  "reproduced",
  "review",
  "seen",
  "style",
  "suite",
  "summary",
  "test",
  "tests",
  "to",
  "typo",
  "typos",
  "unproven",
  "wording",
  "zero",
];

/** Whether a word is one of the list. A scan, not an alternation: an alternation over a list this long
 * re-matches its whole list for every word of every clause, which measured seconds on a 100 000-character
 * line, while a scan of a few dozen short strings costs microseconds and stays linear. */
export const has = (words: readonly string[], w: string): boolean => {
  for (const x of words) {
    if (x === w) return true;
  }
  return false;
};
