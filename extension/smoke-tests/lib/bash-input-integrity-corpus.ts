/**
 * Shared command corpus for the bash-input byte-identity sweep.
 *
 * Eleven rows cover each escape class independently, plus a bare test-runner
 * command that makes a command-prefix rewrite visible. Every arm runs both a
 * top-level call and a nested codemode call, so the matrix is 11 × 2 rows per
 * entry point. The seven isolated arms give 154 row executions, plus one
 * expected-failure mutant control; each process has a 30-second runtime bound
 * and the complete test has a 240-second bound.
 * Special characters are assembled from character codes so this file cannot
 * accidentally normalize the very bytes it is meant to preserve.
 */

const BACKSLASH = String.fromCharCode(92);
const SINGLE_QUOTE = String.fromCharCode(39);
const DOUBLE_QUOTE = String.fromCharCode(34);
const DOLLAR = String.fromCharCode(36);
const NEWLINE = String.fromCharCode(10);
const TAB = String.fromCharCode(9);
const UNICODE = String.fromCodePoint(0x3b1, 0x1f600);

export const BASH_INPUT_RUNTIME_BOUND_MS = 30_000;

/** A payload without a single quote, for guards whose grammar accepts one. */
export const BASH_INPUT_EXEC_PAYLOAD = [
  `literal${BACKSLASH}n`,
  `tab${BACKSLASH}t${TAB}`,
  `backslash-double-quote${BACKSLASH}${DOUBLE_QUOTE}`,
  `dollar${DOLLAR}HOME`,
  `unicode${UNICODE}`,
  `line${NEWLINE}break`,
].join(" ");

export interface BashInputCorpusRow {
  name: string;
  command: string;
}

export const BASH_INPUT_CORPUS: readonly BashInputCorpusRow[] = [
  {
    name: "backslash-n",
    command: `printf '%s' 'literal${BACKSLASH}n'`,
  },
  {
    name: "backslash-t",
    command: `printf '%s' 'tab${BACKSLASH}t${TAB}'`,
  },
  {
    name: "backslash-before-double-quote",
    command: `printf '%s' 'slash${BACKSLASH}${DOUBLE_QUOTE}'`,
  },
  {
    name: "backslash-before-single-quote",
    command: `printf '%s' "slash${BACKSLASH}${SINGLE_QUOTE}"`,
  },
  {
    name: "single-quotes",
    command: `printf '%s' 'single quoted'`,
  },
  {
    name: "double-quotes",
    command: `printf '%s' "double quoted"`,
  },
  {
    name: "unbalanced-quote",
    command: `printf '%s' 'unterminated`,
  },
  {
    name: "dollar-sign",
    command: `printf '%s' '${DOLLAR}HOME'`,
  },
  {
    name: "unicode",
    command: `printf '%s' '${UNICODE}'`,
  },
  {
    name: "trailing-newline",
    command: `printf '%s' 'x'${NEWLINE}`,
  },
  {
    name: "runner-prefix",
    command: `cargo test 'literal${BACKSLASH}n'`,
  },
];
