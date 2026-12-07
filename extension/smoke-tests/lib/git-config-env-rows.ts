/**
 * lib/git-config-env-rows — the `env` split-string rows of the #2880 guard table.
 *
 * `env -S <string>` / `env --split-string <string>` re-splits its operand and EXECS the
 * words it gets, so a config write typed inside the payload is a config write, and the
 * payload has to be judged as a command of its own. The family has three spellings that
 * each need their own rows — spaced (`env -S '…'`), long (`env --split-string=…`), and
 * GLUED (`env -S'…'`, which the shared lexer hands the scan as the single word
 * `-Sgit config …` once it consumed the quotes) — and a glued word is exactly the shape
 * that slipped past the first version of the scan. Kept in its own module because that
 * is one concern, and more rows than the parent table can hold inside its cap.
 *
 * The rows are exported in the three arms the parent table sorts them into; each is
 * driven through BOTH the pure predicate and the registered hook, as every row of
 * `git-config-guard-tables.ts` is.
 */

import type { AllowRow, RefuseRow } from "./git-config-guard-tables.ts";

/** A payload env execs into the checkout set: refused, whatever spelling carried it. */
export const ENV_REFUSED: RefuseRow[] = [
  // The `env -S` family: env re-splits its operand and execs the words it gets, so a
  // config write typed inside the payload is a config write. Each row below was ALLOWED
  // before the payload was judged as a command of its own.
  {
    label: "a write inside an env -S payload into the checkout",
    command: "env -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "a remote write inside an env -S payload",
    command: "env -S 'git remote set-url origin https://example.invalid/r'",
    cwd: "main",
  },
  {
    label: "the --split-string spelling of a write into the checkout",
    command: "env --split-string 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the --split-string=VALUE spelling of a write into the checkout",
    command: "env --split-string='git config user.name j'",
    cwd: "main",
  },
  {
    label: "a combined -iS cluster carrying a write into the checkout",
    command: "env -iS 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "a GIT_DIR written inside the payload aims the write at the checkout",
    command: "env -S 'GIT_DIR=@gitdir git config user.name j'",
    cwd: "outside",
  },
  {
    label: "a -C written inside the payload aims the write at the checkout",
    command: "env -S 'git -C @main config user.name j'",
    cwd: "outside",
  },
  {
    label: "a write behind env -S and the second leg of a chain",
    command: "git status && env -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "a write in the payload of an env -S run from a bare non-repo cwd",
    command: "env -S 'git config user.name j'",
    cwd: "nonrepo",
  },
  // The GLUED spellings of the same flag. The shared lexer consumes the quotes, so
  // `env -S'git config …'` reaches the scan as ONE word, `-Sgit config …`; a matcher
  // that required the whole word to be an option cluster rejected it, reported no git at
  // all, and every write typed inside ran. Each row below was ALLOWED before the glued
  // word was read as the flag carrying its own operand.
  {
    label: "a write in a single-quoted glued env -S payload",
    command: "env -S'git config user.name j'",
    cwd: "main",
  },
  {
    label: "a write in a double-quoted glued env -S payload",
    command: 'env -S"git config user.name j"',
    cwd: "main",
  },
  {
    label: "a remote write in a glued env -S payload",
    command: "env -S'git remote add v https://example.invalid/r'",
    cwd: "main",
  },
  {
    label: "a write inside a nested env -S whose payload is itself split",
    command: "env -S'env -S git config user.name j'",
    cwd: "main",
  },
  {
    label: "a GIT_DIR written inside a glued payload aims the write at the checkout",
    command: "env -S'GIT_DIR=@gitdir git config user.name j'",
    cwd: "outside",
  },
  {
    label: "a glued payload carrying a chain leg that writes into the checkout",
    command: "env -S'git status && git config user.name j'",
    cwd: "main",
  },
  {
    label: "a write in a glued -iS cluster payload",
    command: "env -iS'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the glued long form with single quotes",
    command: "env --split-string='git config user.name j'",
    cwd: "main",
  },
];

/**
 * The arms that FAIL CLOSED: a split-string flag the scan could not turn into a judged
 * payload. env re-splits what it is given, so an unreadable payload is a command line the
 * scanner failed on, not one that runs nothing — refusing it is what makes an unforeseen
 * spelling cost a blocked call instead of a write into `.git/config`.
 */
export const ENV_CLOSED: RefuseRow[] = [
  // The arm that FAILS CLOSED: a split-string flag the scan could not turn into a
  // payload while the word itself names git. Each was verified against the real `env` —
  // the ones that execute write the config, and the one that cannot execute is still a
  // spelling this module cannot read, so it is refused rather than cleared.
  {
    label: "a glued payload whose expansion is glued to the command word",
    command: "env -S'${X}git config user.name j'",
    cwd: "main",
  },
  {
    label: "a glued payload opening on a command substitution",
    command: "env -S'$(echo git) config user.name j'",
    cwd: "main",
  },
  // The glued `-0S` cluster is refused although the REAL `env` reads `0` as its own
  // record-separator option, PRINTS the environment and never execs the operand
  // (verified in a throwaway: `.git/config` stayed absent). A word this module cannot
  // read into a payload while it names `git` is refused anyway — the fail-closed cost is
  // one re-typed command, and the alternative is clearing an unforeseen spelling that
  // would write.
  {
    label: "a glued -0S cluster naming git: unreadable to the scan, so refused though env only prints it",
    command: "env -0S'git config user.name j'",
    cwd: "main",
  },
  {
    label: "an empty glued payload whose words follow as the command (env execs them)",
    command: "env -S'' git config user.name j",
    cwd: "main",
  },
];

/**
 * The arms that stay open: a payload with no git in it, a read form, a write aimed at the
 * VERIFIED repository outside every worktree, and the clusters whose letters are env's own
 * options — `-0S 'git config …'` PRINTS the environment and `-Sn '…'` fails to find a
 * program called `n`, so neither execs anything (verified against the real `env` in a
 * throwaway repository, where `.git/config` stayed absent).
 */
export const ENV_ALLOWED: AllowRow[] = [
  // An `env -S` payload is judged as a command of its own: a non-git payload stays
  // allowed, and a write aimed at a VERIFIED repository outside every worktree — by the
  // call's own directory or by a `-C` inside the payload — stays allowed.
  {label: "an env -S payload that runs no git", command: "env -S 'echo hello'", cwd: "main"},
  {label: "an env -S payload whose words carry no command", command: "env -S ''", cwd: "main"},
  {label: "a write in an env -S payload aimed at the throwaway repository by its cwd", command: "env -S 'git config user.name j'", cwd: "outside"},
  {label: "a remote write in an env -S payload aimed at the throwaway repository", command: "env -S 'git remote add origin https://example.invalid/r'", cwd: "outside"},
  {label: "a -C inside the payload naming the throwaway repository", command: "env -S 'git -C @outside config user.name j'", cwd: "main"},
  {label: "a GIT_DIR inside the payload naming the throwaway repository", command: "env -S 'GIT_DIR=@outside/.git git config user.name j'", cwd: "main"},
  {label: "a read inside an env -S payload", command: "env -S 'git config --get user.name'", cwd: "main"},
  // The glued spellings that stay open: a payload with no git in it, a read form, a
  // write aimed at the VERIFIED throwaway, and the `-0S` cluster, whose `0` is env's own
  // record-separator option — the real `env -0S 'git config …'` PRINTS the environment
  // and never execs the payload, so there is nothing for the guard to refuse.
  {label: "a glued payload that runs no git", command: "env -S'echo hello'", cwd: "main"},
  {label: "a read inside a glued payload", command: "env -S'git config --get user.name'", cwd: "main"},
  {label: "a glued payload writing into the throwaway repository by its cwd", command: "env -S'git config user.name j'", cwd: "outside"},
  {label: "a -C inside a glued payload naming the throwaway repository", command: "env -S'git -C @outside config user.name j'", cwd: "main"},
  {label: "a -0S cluster spacing its payload: env prints it and never execs, so the write is not executed", command: "env -0S 'git config user.name j'", cwd: "main"},
  {label: "an -Sn cluster spacing its payload: n is env's own option, so nothing behind it execs", command: "env -Sn 'git config user.name j'", cwd: "main"},
  {label: "an empty glued payload running nothing", command: "env -S''", cwd: "main"},
];
