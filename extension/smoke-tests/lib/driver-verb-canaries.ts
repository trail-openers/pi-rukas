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
