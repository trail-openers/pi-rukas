/**
 * driver-verb-canaries — the deliberate-hit fixture for the rename-completion gate
 * (`test-driver-verb-grep.ts`), following `lib/ci-doctrine-shipped-canaries.ts`.
 *
 * The fixture is IN-MEMORY text driven through the exported classifier, never a file
 * inside a scan set: a tracked fixture that carried a residual would either sit in a
 * scanned tree and red the gate it is meant to prove, or sit outside it and prove nothing.
 *
 * Both directions are needed. A canary of hits alone is satisfied by a classifier that
 * reports everything, which is indistinguishable from a correct one on the green side; the
 * exempt rows are what prove the exemption is real.
 */
import { oldDriverVerbHits } from "./driver-verb-classifier.ts";

/** The bin name the docs spell the driver with. */
const BIN = "pi-rukas-headless";

/** One canary: text, and the unexempted hit count the classifier must give it. */
export interface DriverVerbCanary {
  readonly name: string;
  readonly text: string;
  readonly hits: number;
}

export const DRIVER_VERB_CANARIES: readonly DriverVerbCanary[] = [
  {
    name: "the old driver as the verb, no alternate",
    text: `\`${BIN} work <issue> [--json]\``,
    hits: 1,
  },
  {
    name: "exempt: the clause names work-lean",
    text: `\`${BIN} work-lean <issue>\` runs one issue, and \`${BIN} work-classic <issue>\` is the bridge`,
    hits: 0,
  },
  {
    name: "exempt: the clause names work-classic",
    text: `the bridge \`${BIN} work-classic <issue> [--restart]\``,
    hits: 0,
  },
  {
    name: "a table row: one exempt cell does not exempt its sibling",
    text: "| `pi-rukas-headless work 5` | run it as `work-lean` instead |",
    hits: 1,
  },
  // ── A flag between the bin and the verb. The guard's own doctrine is that a switch which
  // merely precedes the verb cannot hide the call (`headless-driver-verbs.ts`), so the gate
  // must reach these too. A matcher that required `headless` and `work` to be ADJACENT
  // reported 0 for every row here and read green while the shape sat in the docs; these are
  // what catch a classifier that loses the reach again.
  {
    name: "a flag between the bin and the verb, bare prose",
    text: `${BIN} --json work 5 is the way to run it`,
    hits: 1,
  },
  {
    name: "a flag between the bin and the verb, inside a code span",
    text: `\`${BIN} --json work 5\` is the way`,
    hits: 1,
  },
  {
    name: "a value-taking flag between the bin and the verb",
    text: `${BIN} --timeout 30 work 5 is the way to run it`,
    hits: 1,
  },
  {
    name: "exempt: the flagged form, alternate in its OWN clause",
    text: `\`${BIN} --json work 5\` is \`work-lean\` under another spelling`,
    hits: 0,
  },
  {
    name: "a flag alone is not a verb: --work=5 names a switch, not the run",
    text: `${BIN} --work=5 --merge=never`,
    hits: 0,
  },
  {
    name: "the bridge behind a flag is not a residual",
    text: `${BIN} --json work-classic 5 runs the bridge`,
    hits: 0,
  },
  // ── The later-clause bound. Each of these names the hit's own clause WITHOUT an
  // alternate and puts `work-lean` in a clause that FOLLOWS it on the same line. Every one
  // must stay a hit: the exemption is "this clause says which verb is which", and a rule
  // that let any later clause say so would turn one appended sentence into a laundered
  // residual. These rows are what catch a classifier whose forward reach widens again.
  {
    name: "no exemption from a LATER sentence (code span, full stop)",
    text: "`pi-rukas-headless work 5` starts it. The `work-lean` key is the same",
    hits: 1,
  },
  {
    name: "no exemption from a LATER clause (code span, semicolon)",
    text: "`pi-rukas-headless work 5` starts it; `work-lean` is the same",
    hits: 1,
  },
  {
    name: "no exemption from a LATER sentence (bare prose)",
    text: "pi-rukas-headless work 5 starts it. Use work-lean instead",
    hits: 1,
  },
  {
    name: "no exemption from a LATER sentence (two code spans)",
    text: "`pi-rukas-headless work 5` runs a cycle. `work-lean` is its other key",
    hits: 1,
  },
  {
    name: "no exemption from a LATER clause inside the SAME table cell",
    text: "| `pi-rukas-headless work 5` runs it, needed by `work-lean` | x |",
    hits: 1,
  },
  {
    name: "exempt: the alternate sits in the hit's OWN clause",
    text: "`pi-rukas-headless work <issue> [--json]` is `work-lean` under another spelling",
    hits: 0,
  },
  // ── The second occurrence on a line. The gate counts offending LINES, so an earlier
  // exemption must not silence a later residual: each occurrence is judged on its own clause.
  // A classifier that stopped at the first match per line read 0 here, and appending a second
  // command to an existing exempt sentence is the natural shape of a future doc edit.
  {
    name: "a residual AFTER an exempt occurrence on the same line",
    text: `\`pi-rukas-headless work 5\` is \`work-lean\` under another spelling and \`${BIN} --json work 6\` is stale`,
    hits: 1,
  },
  {
    name: "exempt: BOTH occurrences on the line name the alternate in their own clause",
    text: `\`pi-rukas-headless work 5\` is \`work-lean\` under another spelling and \`${BIN} work 6\` is \`work-lean\` as well`,
    hits: 0,
  },
  {
    name: "clean text naming neither verb",
    text: "N headless workers share one ceiling, so the bound is host-wide",
    hits: 0,
  },
];

/** Rows whose reported count differs from the required one. */
export function misclassifiedCanaries(): string[] {
  const bad: string[] = [];
  for (const row of DRIVER_VERB_CANARIES) {
    const got = oldDriverVerbHits(row.text).length;
    if (got !== row.hits) bad.push(`${row.name}: wanted ${row.hits}, got ${got}`);
  }
  return bad;
}
/** A shipped line that must read clean, and the single rewrite of that SAME line that must
 * be reported. Rewriting shipped text rather than inventing a string is what proves the
 * classifier sees the shape the docs actually use — a canary whose rewrite did not apply
 * is a red, not a pass. */
const SHIPPED_CLEAN_LINE = `\`${BIN} work-lean <issue> [--timeout <minutes>] [--json]\``;

/** A shipped line whose exemption lives in its OWN clause, and the rewrite of that SAME
 * line that pushes the alternate into a LATER clause. The clean line reads clean and the
 * mutant must still read as a hit: this is the later-clause bound pinned against text the
 * docs really carry, not only against the shapes the fixture invents. */
const SAME_CLAUSE_LINE = `\`${BIN} work <issue> [--json]\` is \`work-lean\` under another spelling`;

export function laterClauseMutant(): string {
  return SAME_CLAUSE_LINE.replace(
    "is `work-lean` under another spelling",
    "starts a cycle. The `work-lean` key is the same",
  );
}

export function laterClauseCanary(): string[] {
  const bad: string[] = [];
  if (oldDriverVerbHits(SAME_CLAUSE_LINE).length !== 0) {
    bad.push("a same-clause exemption no longer exempts its own line");
  }
  const mutant = laterClauseMutant();
  if (mutant === SAME_CLAUSE_LINE) {
    bad.push("the later-clause mutant did not apply — the fixture line no longer holds its shape");
  } else if (oldDriverVerbHits(mutant).length !== 1) {
    bad.push("an alternate moved to a LATER clause still exempts the hit (the gate is blind)");
  }
  return bad;
}

export function shippedLineMutant(): string {
  return SHIPPED_CLEAN_LINE.replace(" work-lean ", " work ");
}

export function shippedLineCanary(): string[] {
  const bad: string[] = [];
  if (oldDriverVerbHits(SHIPPED_CLEAN_LINE).length !== 0) {
    bad.push("the shipped lean invocation line is itself flagged");
  }
  const mutant = shippedLineMutant();
  if (mutant === SHIPPED_CLEAN_LINE) {
    bad.push("the mutant did not apply — the shipped line no longer holds its shape");
  } else {
    const got = oldDriverVerbHits(mutant).length;
    if (got !== 1) bad.push(`the mutant reads as ${got} hit(s), want 1`);
  }
  return bad;
}

/** A line the docs really carry, which names the flagged form — `pi-rukas-headless --json
 * work-lean 5` — beside its alternate. It must read clean, and deleting just the `-lean`
 * from it must read as exactly one hit. This pins the flag-aware reach against the shipped
 * refusal example rather than only against invented shapes: the adjacency matcher reported 0
 * in BOTH directions here, which is how a whole class of residual stayed invisible while the
 * gate printed green — so the clean assertion alone cannot satisfy this row. */
const SHIPPED_FLAGGED_LINE = `A driver flag before the verb does not hide the call (the \`work\` verb
and its \`work-lean\` key both, so \`${BIN} --json work-lean 5\`)`;

export function flaggedLineMutant(): string {
  return SHIPPED_FLAGGED_LINE.replace("work-lean 5", "work 5");
}

export function flaggedLineCanary(): string[] {
  const bad: string[] = [];
  if (oldDriverVerbHits(SHIPPED_FLAGGED_LINE).length !== 0) {
    bad.push("the shipped flagged invocation line is itself flagged");
  }
  const mutant = flaggedLineMutant();
  if (mutant === SHIPPED_FLAGGED_LINE) {
    bad.push("the flagged-line mutant did not apply — the fixture line no longer holds its shape");
  } else {
    const got = oldDriverVerbHits(mutant).length;
    if (got !== 1) bad.push(`a flag between bin and verb reads as ${got} hit(s), want 1`);
  }
  return bad;
}
