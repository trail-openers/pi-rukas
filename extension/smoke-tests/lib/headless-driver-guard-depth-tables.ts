/**
 * #2797 second fix wave — the generated tables for the depth cap, the
 * flag-before-verb finder and the `-exec` wrapper strip.
 *
 * Every row here is TEXT: the predicate is a pure function of a string and no
 * row in this file is ever executed, quoted by a shell, or handed to a program.
 */

import { CLI_PATH, HEADLESS_BIN, PI_RUKAS_BIN } from "./headless-driver-guard-tables.ts";
import { VERB_VALUE_FLAGS } from "./headless-driver-verb-flags.ts";

/**
 * The nesting bound the predicate must honour: a driver call wrapped in up to
 * this many layers of `bash -c` / `eval` / `su -c` is refused by reading every
 * layer, and one wrapped past it is refused at the boundary instead of missed.
 */
export const MAX_BODY_DEPTH = 12;

/** Shell-quote one word the way a correct generator must (`it's` → `'it'\''s'`). */
export const shellQuote = (word: string): string => `'${word.replace(/'/g, "'\\''")}'`;

/** One row of the depth table: what to ask, and what the cap says about it. */
export type DepthRow = [
  label: string,
  command: string,
  expect: "refuse" | "pass" | "beyond-cap",
  verb: string,
];

/** The fronts a nested body can carry, each with the verb it carries. */
const DEPTH_FORMS: ReadonlyArray<[label: string, front: string, verb: string]> = [
  ["bin", `${HEADLESS_BIN} work 5`, "work"],
  ["entry", `bun ${CLI_PATH} plan 4`, "plan"],
  ["run", `${PI_RUKAS_BIN} run research 2`, "research"],
  [
    "merge-audit",
    `${HEADLESS_BIN} merge-audit --branch main --limit 2`,
    "merge-audit",
  ],
  [
    "merge-check",
    `${HEADLESS_BIN} merge-check --base main --head feature`,
    "merge-check",
  ],
];

/**
 * The three wrapper styles, each exercising a different reader path at every
 * level: plain `bash -c` (the shell decoder), `eval` on every other layer (whose
 * payload the decoder JOINS rather than re-splits), and `sudo` on every other
 * layer (the wrapper the walker strips before the decoder is asked).
 */
const DEPTH_STYLES: ReadonlyArray<
  [label: string, wrap: (inner: string, level: number) => string]
> = [
  [
    "bash",
    (inner) => `bash -c ${shellQuote(inner)}`,
  ],
  [
    "eval",
    (inner, level) =>
      level % 2 === 0 ? `eval ${shellQuote(inner)}` : `bash -c ${shellQuote(inner)}`,
  ],
  [
    "sudo",
    (inner, level) => (level % 2 === 0 ? `sudo ${inner}` : `bash -c ${shellQuote(inner)}`),
  ],
];

/**
 * `front` handed to `n` layers of wrapper, each layer quoted with
 * {@link shellQuote} so the word one shell receives is exactly the layer below
 * it. A6 round-trips the generator's output at N=1 and N=2 against the
 * hand-written known-good rows in the main table, which is the evidence the
 * quoting is balanced rather than merely plausible.
 */
export function nestedDriverCall(
  front: string,
  n: number,
  style: (inner: string, level: number) => string,
): string {
  let s = front;
  for (let level = 0; level < n; level++) s = style(s, level);
  return s;
}

/** N = 0 … cap+2, every front × three wrapper styles. */
export function depthRows(): DepthRow[] {
  const rows: DepthRow[] = [];
  for (const [formLabel, front, verb] of DEPTH_FORMS) {
    for (const [styleLabel, wrap] of DEPTH_STYLES) {
      for (let n = 0; n <= MAX_BODY_DEPTH + 2; n++) {
        rows.push([
          `depth ${formLabel} § ${styleLabel} § N=${n}`,
          nestedDriverCall(front, n, wrap),
          n <= MAX_BODY_DEPTH ? "refuse" : "beyond-cap",
          verb,
        ]);
      }
    }
  }
  return rows;
}

/** How many cells {@link depthRows} must produce (A6 asserts the generator did). */
export const DEPTH_ROW_COUNT = DEPTH_FORMS.length * DEPTH_STYLES.length * (MAX_BODY_DEPTH + 3);

/** The hand-written rows the generator is round-tripped against at N=1 / N=2. */
export const QUOTING_GOLDEN: ReadonlyArray<[n: number, command: string]> = [
  [1, `bash -c '${HEADLESS_BIN} work 42'`],
  [2, `bash -c "bash -c '${HEADLESS_BIN} work 42'"`],
];

/**
 * The CLI's own flags as the entry reads them: the switches that take no operand
 * and the switches whose operand is the following word. A7 asserts every verb's
 * published flag list is covered here, so a new operand-taking flag cannot enter
 * the CLI without reddening a row. `values` DERIVES from {@link VERB_VALUE_FLAGS}
 * — the published value list, which the entry parses with — plus the `work`
 * verb's `--timeout` that `parseHeadlessArgs` reads and no per-verb list carries;
 * `bools` are the published switches the value list does not name. The cell
 * count in {@link FLAG_ROW_COUNT} is the arithmetic of this table's own shape, so
 * a flag added here must come with its share of rows. `work-classic`'s
 * `--continue-pr` stays a published SWITCH: it takes no operand of its own (its
 * issue number is a positional the verb finder lands on either way), so it is
 * NOT stepped over — and `--restart` is the second switch of that verb.
 */
export const DRIVER_FLAGS = {
  bools: [
    "--json",
    "--restart",
    "--continue-pr",
    "--dry-run",
    "--full",
    "--deep",
    "--raw",
    "--start",
    "--retry",
    "--confirm",
    "--report",
  ],
  values: [
    "--timeout",
    // `--resume` / `--answer` are published bools for `plan` and value flags of
    // `pi-rukas run` (`--resume <session>`, `--answer <json>`), so the guard steps
    // over their operand — the only flag pair listed on both sides of the table.
    "--resume",
    "--answer",
    ...VERB_VALUE_FLAGS.filter((f) => f !== "--timeout"),
  ],
} as const;

/** Each front builds a call with flags before its verb, and optionally after its arguments. */
type FlagFront = [
  label: string,
  build: (flags: string) => string,
  verb: string,
  after?: (args: string) => string,
];
const FLAG_FRONTS: readonly FlagFront[] = [
  ["bin", (flags) => `${HEADLESS_BIN} ${flags} work 5`, "work"],
  ["entry", (flags) => `bun ${CLI_PATH} ${flags} plan 4`, "plan"],
  ["run", (flags) => `${PI_RUKAS_BIN} run ${flags} research 2`, "research"],
  [
    "merge-audit",
    (flags) => `${HEADLESS_BIN} ${flags} merge-audit --branch main --limit 2`,
    "merge-audit",
    (args) => `${HEADLESS_BIN} merge-audit --branch main --limit 2 ${args}`,
  ],
  [
    "merge-check",
    (flags) => `${HEADLESS_BIN} ${flags} merge-check --base main --head feature`,
    "merge-check",
    (args) => `${HEADLESS_BIN} merge-check --base main --head feature ${args}`,
  ],
];

/**
 * Every flag spelling the finder must step over: bare, with its operand, `=`-joined, `--`.
 * A driver command whose verb is an issue number — `work-lean 7` — is what a caller
 * types, so the verb each front carries takes that number.
 */
export function flagSpellings(): Array<[label: string, spelling: string]> {
  const spelled: Array<[label: string, spelling: string]> = [
    ...DRIVER_FLAGS.bools.map((f): [string, string] => [f, f]),
    ...DRIVER_FLAGS.values.map((f): [string, string] => [f, `${f} 7`]),
    ...DRIVER_FLAGS.values.map((f): [string, string] => [f, `${f}=7`]),
    ["--", "--"],
  ];
  return spelled;
}

/**
 * Every driver flag, on every front, in every spelling, before the verb — plus
 * two flags at once, the `=`-joined form, and the orderings a caller cannot mean
 * (`--capabilities work`, `--help plan`), which REFUSE: a verb after a read flag
 * is still a verb in verb position. Each front also carries the same flag AFTER
 * its verb and issue number, the spelling whose operand sits past the positional
 * (`work-lean 7 --verify-test "sh {file}"`): the finder must still land on the verb.
 */
export function flagBeforeVerbRows(): Array<[label: string, command: string, verb: string]> {
  const rows: Array<[label: string, command: string, verb: string]> = [];
  for (const [label, spelling] of flagSpellings()) {
    for (const [frontLabel, build, verb, after] of FLAG_FRONTS) {
      rows.push([`flag ${label} ‖ ${frontLabel}`, build(spelling), verb]);
      // The same flag AFTER the verb and its arguments — the spelling a caller
      // actually types. The operand must hold a word that is no verb, so a value
      // read as positional cannot fake one.
      rows.push([
        `flag ${label} after the issue ‖ ${frontLabel}`,
        after?.(`${spelling} not-a-verb`) ?? build(`${verb} 7 ${spelling} not-a-verb`),
        verb,
      ]);
    }
  }
  for (const [frontLabel, build, verb] of FLAG_FRONTS) {
    rows.push([`two flags ‖ ${frontLabel}`, build("--json --timeout 30"), verb]);
    rows.push([`unknown flag ‖ ${frontLabel}`, build("--force-dry-run"), verb]);
  }
  rows.push(["read flag then a verb", `${HEADLESS_BIN} --json --capabilities work`, "work"]);
  rows.push(["read flag then a verb", `${HEADLESS_BIN} --help plan`, "plan"]);
  rows.push(["read flag then a verb", `${HEADLESS_BIN} --help plan`, "plan"]);
  return rows;
}

/**
 * How many cells {@link flagBeforeVerbRows} must produce (A10 asserts it): the
 * per-spelling refusals in each of their two placements (before the verb, and
 * after the verb and its issue number) — (10 bools + 27 values × 2 spellings +
 * `--`) — on each front, plus the two-flag and unknown-flag cells on each front,
 * plus the three read-flag rows. A flag added to {@link DRIVER_FLAGS} must come
 * with its share of rows.
 */
export const FLAG_ROW_COUNT =
  2 * flagSpellings().length * FLAG_FRONTS.length + 2 * FLAG_FRONTS.length + 3;

/** The reads that stay open whatever follows them: the FIRST word is the read. */
export const FLAG_PASSES: Array<[label: string, command: string]> = [
  ["--capabilities then a value flag", `${HEADLESS_BIN} --capabilities --json`],
  ["--capabilities then an operand word", `${HEADLESS_BIN} --capabilities 5`],
  ["--help then a value flag", `${HEADLESS_BIN} --help --timeout 30`],
  ["-h then a value flag", `${HEADLESS_BIN} -h --json`],
  ["--capabilities on the entry", `bun ${CLI_PATH} --capabilities --json`],
  ["--help on the entry", `bun ${CLI_PATH} --help --timeout 5`],
  ["--capabilities on the run front", `${PI_RUKAS_BIN} run --capabilities --json`],
  // `--capabilities` is the one word the entry dispatches BEFORE it looks for a
  // verb (`main()` prints the capability document and returns), so a verb behind
  // it is text the CLI never reaches — the pass table's
  // `pi-rukas-headless --capabilities work` row pins that, and the refuse table
  // pins the contrast: `--help plan` refuses, because the entry has no help
  // dispatch of its own and `plan` is the verb it runs.
  ["--help on the run front", `${PI_RUKAS_BIN} run --help 5`],
  ["an unknown flag with an operand", `${HEADLESS_BIN} --config /tmp/x.json`],
];

/** The `-exec` actions and terminators the table covers. */
const EXEC_ACTIONS = ["-exec", "-execdir", "-ok", "-okdir"] as const;
const EXEC_TERMINATORS = ["\\;", ";", "+", "';'"] as const;

/** Process wrappers a `-exec` body can hide behind. */
const EXEC_WRAPPERS = [
  ["sudo", "sudo"],
  ["env", "env"],
  ["timeout 5", "timeout 5"],
  ["nohup", "nohup"],
  ["exec", "exec"],
  ["command", "command"],
  ["nice -n 5", "nice -n 5"],
  ["xargs", "xargs"],
] as const;

/**
 * A `find … -exec …` body that hides the call behind a process wrapper: the
 * walker strips wrappers from the OUTER command only, so the body's own words
 * need the same unwrap the top-level scan applies. Every action × every
 * terminator × every wrapper × both fronts, plus a two-deep wrapper cell.
 */
export function execWrapperRows(): Array<[label: string, command: string, verb: string]> {
  const rows: Array<[label: string, command: string, verb: string]> = [];
  for (const action of EXEC_ACTIONS) {
    for (const terminator of EXEC_TERMINATORS) {
      for (const [label, prefix] of EXEC_WRAPPERS) {
        rows.push([
          `find ${action} § ${label} § ${terminator} § bin`,
          `find . ${action} ${prefix} ${HEADLESS_BIN} work 5 ${terminator}`,
          "work",
        ]);
        rows.push([
          `find ${action} § ${label} § ${terminator} § entry`,
          `find . ${action} ${prefix} bun ${CLI_PATH} plan 4 ${terminator}`,
          "plan",
        ]);
        rows.push([
          `find ${action} § ${label} § ${terminator} § merge-audit`,
          `find . ${action} ${prefix} ${HEADLESS_BIN} merge-audit --branch main --limit 2 ${terminator}`,
          "merge-audit",
        ]);
        rows.push([
          `find ${action} § ${label} § ${terminator} § merge-check`,
          `find . ${action} ${prefix} ${HEADLESS_BIN} merge-check --base main --head feature ${terminator}`,
          "merge-check",
        ]);
      }
      rows.push([
        `find ${action} § sudo sudo § ${terminator}`,
        `find . ${action} sudo sudo ${HEADLESS_BIN} research 2 ${terminator}`,
        "research",
      ]);
    }
  }
  return rows;
}

/** How many cells {@link execWrapperRows} must produce (A8 asserts it). */
export const EXEC_WRAPPER_ROW_COUNT = EXEC_ACTIONS.length * EXEC_TERMINATORS.length * 33;

/**
 * A driver-looking program word past the cap: built by the same generator as the
 * depth table, so the beyond-cap refusal is judged on a command a child could
 * actually type rather than on a hand-waved string.
 */
export function beyondCapCommands(): Array<[label: string, command: string, verb: string]> {
  const bash = DEPTH_STYLES[0]?.[1] ?? ((s: string) => s);
  return DEPTH_FORMS.map(([label, front, verb]) => [
    `beyond cap ${label}`,
    nestedDriverCall(front, MAX_BODY_DEPTH + 1, bash),
    verb,
  ]);
}
