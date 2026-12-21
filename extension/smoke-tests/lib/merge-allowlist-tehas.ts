/**
 * merge-allowlist-tehas — the tehas code-host backend's rows for the
 * allowlist suite, as its own table beside the gh and glab ones.
 *
 * The tehas backend speaks `tehas-forge change merge`; its rows must satisfy
 * the same questions as the gh rows (accepted forms, malformed refusals with
 * their exact codes, the size bound), so they join the same tables in
 * `merge-allowlist-fixtures.ts` by spread and the runner's assert loops pick
 * them up unchanged. They live here for the §12 cap and for the same reason
 * part 2 (`merge-allowlist-non-merges.ts`) exists: a table split at the
 * question it answers, not in the middle of one.
 */

import type { AcceptedRow } from "./merge-allowlist-fixtures.ts";

/**
 * A full 40-char head OID, the shape the driver pins with. The pre-existing
 * rows used the `abc123` token, which only proves the flag is known; the
 * driver emits a full SHA and a guard that rejected one would be a merge that
 * cannot happen.
 */
export const FULL_OID = "0123456789abcdef0123456789abcdef01234567";

/** Accepted tehas merges — the backend's own accepted form, in the driver's bytes. */
export const TEHAS_ACCEPTED: AcceptedRow[] = [
  // The tehas code-host backend: the same merge behind `tehas-forge change
  // merge`, classifying as `github` (its project is a github-style
  // `owner/repo`; the guard's target read runs against the project the
  // command selects — see merge-grammars.ts). The driver's pinned tehas
  // merge, in the bytes it emits.
  [
    `tehas-forge change merge 17 --how merge --head-commit ${FULL_OID} --subject "fix: x" --delete-branch --json --forge 1`,
    "github",
    17,
    undefined,
  ],
  [
    `tehas-forge change merge 17 --how squash --head-commit ${FULL_OID} --json --forge 1`,
    "github",
    17,
    undefined,
  ],
  [
    "tehas-forge change merge 17 --how rebase --delete-branch --json --forge 1",
    "github",
    17,
    undefined,
  ],
  ["tehas-forge -R o/r change merge 17 --how merge --json --forge 1", "github", 17, "o/r"],
  // The native project selector: `--project` is the CLI's own repo selector,
  // so its value is RECORDED as the repo and the guard's target read
  // executes against that named project — a foreign project fails closed at
  // that read (an unknown repo; the host's own project refusal is the host
  // contract, not this table's claim).
  [
    `tehas-forge change merge 17 --project o/r --how merge --head-commit ${FULL_OID} --json --forge 1`,
    "github",
    17,
    "o/r",
  ],
  [
    `tehas-forge change merge 17 --project other/repo --how squash --head-commit ${FULL_OID} --json --forge 1`,
    "github",
    17,
    "other/repo",
  ],
  [
    "tehas-forge --project o/r change merge 17 --how squash --json --forge 1",
    "github",
    17,
    "o/r",
  ],
];

/** Malformed tehas merges: refused like their gh twins, never accepted. */
export const TEHAS_REFUSED: string[] = [
  // A malformed tehas merge keeps every refusal its gh twin gets: a flag the
  // accepted grammar does not name, a stray word after the number, a number
  // that is not digits, and the glued repo form the CLI itself does not accept.
  "tehas-forge change merge 17 --admin",
  "tehas-forge change merge 17 18",
  "tehas-forge change merge 1x",
  "tehas-forge change merge 17 --repo=o/r",
  // The project selector, glued or doubled: the CLI's own spelling is the
  // spaced `--project o/r`, so the glued form is an unknown flag and a
  // second selector is a repeated repo — refused, never half-read.
  "tehas-forge change merge 17 --project=o/r --json --forge 1",
  "tehas-forge change merge 17 -R o/r --project c/d --json --forge 1",
  'tehas-forge blueprint create --title x --body "please merge"',
  'tehas-forge change create --title x --body "please merge"',
];

/**
 * `[command, bare-reason-code, detail-must-appear]` for the malformed tehas
 * merges, plus the tehas creations whose inline body keeps them in the
 * grammar's reach (the exempt form is `--body-file`, like gh's).
 */
export const TEHAS_CODES: Array<[string, string, string?]> = [
  ["tehas-forge change merge 17 --admin", "unknown-flag", "the offending word is `--admin`"],
  ["tehas-forge change merge 17 18", "extra-command", "the offending word is `18`"],
  ["tehas-forge change merge 1x", "not-a-number", "the offending word is `1x`"],
  ["tehas-forge change close 17 --why merge", "not-pr-merge", "expected `change merge` here"],
  [
    "tehas-forge change merge 17 --project=o/r --json --forge 1",
    "unknown-flag",
    "the offending word is `--project=o/r`",
  ],
  [
    "tehas-forge change merge 17 -R o/r --project c/d --json --forge 1",
    "repo-repeated",
  ],
  // A creation whose body is INLINE is not exempt as a read: the merge word
  // the agent typed reaches the forge verbatim (the gh `pr create --body`
  // rule, mirrored), so the command reaches the grammar and is held.
  [
    "tehas-forge blueprint create --title x --body \"please merge\"",
    "not-pr-merge",
    "expected `change merge` here",
  ],
  [
    "tehas-forge change create --title x --body \"please merge\"",
    "not-pr-merge",
    "expected `change merge` here",
  ],
];
