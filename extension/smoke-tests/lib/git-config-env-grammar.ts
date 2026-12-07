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
 * | `--sp=x`…`--split-strin=x` (`=` form of an abbreviation) | rejects the word | yes |
 * | `--splitx VALUE`                          | rejects the word    | no       |
 * | `-s VALUE`                                | rejects `-s`        | no       |
 *
 * `SPLIT_ACCEPTED` is every spelling that flag is; `PREFIX_ONLY_ACCEPTED` is the set a
 * detector that knew only the exact long name (or only the spaced spelling) would clear, and
 * the mutants in `git-config-guard-env-mutant.ts` are driven over exactly those rows — the red of
 * a narrowed detector has nowhere else to come from. `NOT_FLAGS` names what the detector must
 * not call the flag, since an over-broad one would refuse `env -s` and git's own pickaxe.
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
];

/** The abbreviations only a whole-name detector clears — the red rows of mutant 8. */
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
];

/** Words that are NOT the flag: env's own lower-case flags, and an unknown long name. */
export const NOT_FLAGS: string[] = ["-s", "-i", "-u", "-0", "-C", "-a", "--splitx", "--sp-x"];
