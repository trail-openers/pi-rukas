/**
 * lib/git-config-env-grammar — the measured grammar of `env`'s split-string flag, and the
 * spellings a narrower detector would miss (#2880).
 *
 * The shipped rule (git-config-env-split.ts) refuses ANY `env` call that carries the flag,
 * whatever the payload says, so what matters is not what a payload contains but which words
 * the detector calls the flag. The table below is the grammar measured with the real `env`
 * (uutils coreutils 0.10) from a throwaway directory under the system temp dir, with a
 * harmless payload only — no git was run to produce it:
 *
 * | spelling                                  | real env            | detector |
 * |-------------------------------------------|---------------------|----------|
 * | `-S VALUE`                                | splits, execs       | yes      |
 * | `-SVALUE` (glued)                         | splits, execs       | yes      |
 * | `-iS VALUE`, `-iSVALUE`, `-i0S VALUE`     | splits (with `-i`)  | yes      |
 * | `-0S VALUE`                               | `--null` + split    | yes      |
 * | `-Sn VALUE`, `-S0 VALUE`                  | execs `n`/`0`       | yes      |
 * | `--split-string VALUE`                    | splits, execs       | yes      |
 * | `--split-string=VALUE`                    | splits, execs       | yes      |
 * | `--sp`…`--split-strin VALUE` (every prefix of the long name, spaced) | splits | yes |
 * | `--sp=x`…`--split-strin=x` (`=` form of an abbreviation) | splits, execs | yes |
 * | `--split-stringVALUE` (operand glued to the FULL name) | splits, execs   | yes      |
 * | `--splitVALUE`, `--spVALUE` (operand glued to an abbreviation) | rejects the word | no |
 * | `--splitx VALUE`                          | rejects the word    | no       |
 * | `-s VALUE`                                | rejects `-s`        | no       |
 *
 * `SPLIT_ACCEPTED` is every spelling that flag is, and `NOT_FLAGS` names what the detector
 * must not call it — both are executed against the shipped `isSplitStringFlag` by the
 * `E10` block of `test-git-config-write-guard-env-mutants.ts`, so the table cannot drift from
 * the function it describes. `PREFIX_ONLY_ACCEPTED` is the subset a detector that knew only the
 * exact long name (or only the spaced spelling) would clear, and the mutants in
 * `git-config-guard-env-mutant.ts` are driven over exactly those rows — the red of
 * a narrowed detector has nowhere else to come from. An over-broad detector is the other
 * failure: it would refuse `env -s` and git's own pickaxe.
 */

/** Every word form the shipped detector must call `env`'s split-string flag. */
export const SPLIT_ACCEPTED: string[] = [
  "-S",
  "-Secho",
  "-iS",
  "-iSecho",
  "-i0S",
  "-0S",
  "-Sn",
  "-S0",
  "--split-string",
  "--split-string=echo",
  "--s",
  "--sp",
  "--spl",
  "--spli",
  "--split",
  "--split-",
  "--split-s",
  "--split-st",
  "--split-str",
  "--split-stri",
  "--split-strin",
  // The whole name with its operand glued straight to it — no `=` and no space. Measured with
  // real `env` from a throwaway under the system temp dir, /bin/echo payload only: it splits
  // and execs. This is the one word the shared lexer produces for `env --split-string'…'`, and
  // the one long spelling that takes a glued operand — a glued ABBREVIATION is no flag (see
  // NOT_FLAGS).
  "--split-stringecho",
  // The `=` form of the same abbreviations — measured with real `env` from a throwaway
  // directory under the system temp dir, with an /bin/echo payload only: each splits and
  // execs, exactly as the spaced spelling does.
  "--s=echo",
  "--sp=echo",
  "--spl=echo",
  "--spli=echo",
  "--split=echo",
  "--split-=echo",
  "--split-s=echo",
  "--split-st=echo",
  "--split-str=echo",
  "--split-stri=echo",
  "--split-strin=echo",
];

/** The abbreviations only a whole-name detector clears — the red rows of mutants 8 and 10. */
export const PREFIX_ONLY_ACCEPTED: string[] = [
  "--s",
  "--sp",
  "--spl",
  "--spli",
  "--split",
  "--split-",
  "--split-s",
  "--split-st",
  "--split-str",
  "--split-stri",
  "--split-strin",
  "--s=echo",
  "--sp=echo",
  "--spl=echo",
  "--spli=echo",
  "--split=echo",
  "--split-=echo",
  "--split-s=echo",
  "--split-st=echo",
  "--split-str=echo",
  "--split-stri=echo",
  "--split-strin=echo",
];

/**
 * Words that are NOT the flag: env's own lower-case flags, and long names env rejects as
 * unknown options (each verified against real `env` — `--splitx`, `--sp-x`, `--silent` and
 * `--debug=x` all exit 125 with "unexpected argument", and `-0`/`--null` is env's own
 * separator — so none of them can split anything).
 */
export const NOT_FLAGS: string[] = [
  "-s",
  "-i",
  "-u",
  "-0",
  "-C",
  "-a",
  "--splitx",
  "--sp-x",
  "--splitx=1",
  // A glued ABBREVIATION. Real env rejects the whole merged word (`unexpected argument
  // '--splitecho hi'`, exit 125) where it accepts the glued FULL name, so a long word is the
  // flag on its prefix down to the real name only — never past it.
  "--splitecho",
  "--specho",
  "--splitstringecho",
  "--sp-x=1",
  "--silent=1",
  "--debug=1",
  "--null",
];
