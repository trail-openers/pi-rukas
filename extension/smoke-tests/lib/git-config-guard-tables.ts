/**
 * lib/git-config-guard-tables — the ONE refuse/allow table the #2880 guard tests
 * share, so a shape asked of the pure predicate is asked of the registered hook too.
 *
 * Two files read this one:
 *   - `test-git-config-write-guard.ts` drives the predicate
 *     (`sharedConfigWriteRefusal`) over every row, against a real throwaway
 *     checkout with a real linked worktree;
 *   - `test-git-config-write-guard-registration.ts` drives the SAME rows through
 *     the registered `tool_call` hook, and adds the per-mode registration rows,
 *     the escape-hatch truth table, and the placement/docs canaries.
 *
 * ## How a row aims at a repository
 *
 * `git` learns which repository to act on in exactly three ways a bash command can
 * carry: the directory the call runs in, `-C <dir>`, and `--git-dir` /
 * `--work-tree`. A row names one of those as its AIM and one directory ROLE — the
 * fixture substitutes `@main`, `@worktree`, `@outside`, `@nonrepo`, `@nested`,
 * `@symlink` or `@gitdir` for the real path, every one of them a throwaway under
 * the system temp directory, never a worktree of the real project.
 *
 * The `plain` aim is the one that carries the incident: the command names no
 * directory at all and git discovers one, walking UP when the cwd holds none. It
 * is a row of its own rather than a folded-in duplicate of `-C` for exactly that
 * reason.
 *
 * ## The three-way contract, as rows
 *
 * `inside` (refuse), `outside` (allow), `unresolved` (refuse). `outside` is
 * reachable only from a resolution that FOUND a repository, so a row whose target
 * is a directory with no repository belongs among the refusals — the collision the
 * issue's open point named, and the binding resolution settled.
 */

/** The directory roles a row's `@<role>` placeholder can name. */
export type TargetRole =
  | "main"
  | "worktree"
  | "outside"
  | "nonrepo"
  | "nested"
  | "symlink"
  | "gitdir";

/** One refused row. */
export interface RefuseRow {
  label: string;
  /** The command, with `@<role>` placeholders the fixture substitutes. */
  command: string;
  /** Where the bash call itself runs. */
  cwd: TargetRole;
}

/** One allowed row: the same shape, the opposite verdict. */
export interface AllowRow {
  label: string;
  command: string;
  cwd: TargetRole;
}

/**
 * How a row places the directory it aims at: the label, the git global options to
 * put before the subcommand (`@DIR` standing for the directory), and whether the
 * call's own directory is what git discovers instead.
 */
const AIMS: Array<[label: string, options: string, byCwd: boolean]> = [
  ["plain", "", true],
  ["-C", "-C @DIR ", false],
  ["-c k=v", "-c k=v ", true],
  ["--git-dir=", "--git-dir=@DIR ", false],
  ["--work-tree=", "--work-tree=@DIR ", false],
  ["--git-dir spaced", "--git-dir @DIR ", false],
  ["--work-tree spaced", "--work-tree @DIR ", false],
  ["-C then -c", "-C @DIR -c k=v ", false],
];

/** The `git config` write forms the issue lists, in every spelling it names. */
const CONFIG_WRITE_FORMS: Array<[string, string]> = [
  ["positional key and value", "config user.name j"],
  ["--add", "config --add core.fsmonitor x"],
  ["--unset", "config --unset core.fsmonitor"],
  ["--unset-all", "config --unset-all core.fsmonitor"],
  ["--replace-all", "config --replace-all core.fsmonitor x"],
  ["--remove-section", "config --remove-section core"],
  ["--rename-section", "config --rename-section core foo"],
  ["-e", "config -e"],
  ["--edit", "config --edit"],
  ["--worktree scope", "config --worktree user.name j"],
];

/** The `git remote` write forms, `rm` included. */
const REMOTE_WRITE_FORMS: Array<[string, string]> = [
  ["remote add", "remote add origin https://example.invalid/r"],
  ["remote set-url", "remote set-url origin https://example.invalid/r"],
  ["remote remove", "remote remove origin"],
  ["remote rm", "remote rm origin"],
  ["remote rename", "remote rename a b"],
  ["remote set-head", "remote set-head origin -a"],
  ["remote set-branches", "remote set-branches origin main"],
];

/** The `git config` read forms, including the out-of-scope scopes the guard leaves open. */
const READ_FORMS: Array<[string, string]> = [
  ["--get", "config --get user.name"],
  ["--get-all", "config --get-all user.name"],
  ["--get-regexp", "config --get-regexp ^core"],
  ["--list", "config --list"],
  ["-l", "config -l"],
  ["--show-origin", "config --show-origin --get user.name"],
  ["a bare key", "config user.name"],
  ["--global read", "config --global --get user.name"],
];

/** The `git remote` read forms. */
const REMOTE_READ_FORMS: Array<[string, string]> = [
  ["remote -v", "remote -v"],
  ["remote show", "remote show origin"],
  ["remote get-url", "remote get-url origin"],
  ["remote alone", "remote"],
];

/**
 * The command line one row runs: `git`, the aim's global options with the target
 * directory in them, then the form. A `byCwd` aim names no directory at all, which
 * is what makes git discover the call's own working directory.
 */
function aimed(options: string, byCwd: boolean, dir: TargetRole | null, form: string): string {
  const head = byCwd || dir === null ? "git " : `git ${options.replace(/@DIR/g, `@${dir}`)}`;
  return `${head}${form}`;
}

/** Every write form, behind every aim, aimed at the checkout and its worktrees. */
export const REFUSED: RefuseRow[] = [];

for (const [target, cwd] of [
  // Aimed at the main checkout, run from it.
  ["main", "main"],
  // Aimed at the linked worktree, run from the main checkout.
  ["worktree", "main"],
  // Aimed at the linked worktree, run FROM it: the nested-path case the incident had.
  ["worktree", "worktree"],
  // A symlinked view of the checkout: the real-path comparison on both sides.
  ["symlink", "main"],
  // The repository directory itself, named as `--git-dir`'s value.
  ["gitdir", "main"],
] as const) {
  for (const [aimLabel, options, byCwd] of AIMS) {
    for (const [formLabel, form] of CONFIG_WRITE_FORMS) {
      REFUSED.push({
        label: `config ${formLabel} -> ${target} behind ${aimLabel} (cwd ${cwd})`,
        command: aimed(options, byCwd, target, form),
        cwd,
      });
    }
    for (const [formLabel, form] of REMOTE_WRITE_FORMS) {
      REFUSED.push({
        label: `${formLabel} -> ${target} behind ${aimLabel} (cwd ${cwd})`,
        command: aimed(options, byCwd, target, form),
        cwd,
      });
    }
  }
}

/**
 * The fail-closed arms: every shape where the guard cannot verify that the
 * repository the command would write lies outside the checkout set. `outside` is
 * reachable only from a resolution that FOUND a repository, so each of these is a
 * refusal, and the first two are the incidents themselves.
 */
export const FAIL_CLOSED: RefuseRow[] = [
  {
    label: "bare cwd that is in no repository (the reviewer-probe incident)",
    command: "git config user.name j",
    cwd: "nonrepo",
  },
  {
    label: "a scratch directory nested under the checkout resolves UP (the rig incident)",
    command: "git config user.email t@example.invalid",
    cwd: "nested",
  },
  {
    label: "a remote write from a bare cwd that is in no repository",
    command: "git remote add origin https://example.invalid/r",
    cwd: "nonrepo",
  },
  {
    label: "a linked worktree's own directory, bare cwd",
    command: "git config user.name j",
    cwd: "worktree",
  },
  {
    label: "a symlinked view of the checkout, bare cwd",
    command: "git config user.name j",
    cwd: "symlink",
  },
  {
    label: "a shell variable in the -C directory cannot be resolved",
    command: "git -C $CHECKOUT config user.name j",
    cwd: "main",
  },
  {
    label: "a command substitution in the -C directory cannot be resolved",
    command: "git -C $(pwd) config user.name j",
    cwd: "main",
  },
  {
    label: "a GIT_DIR assignment that names no repository",
    command: "GIT_DIR=@nonrepo git config user.name j",
    cwd: "nonrepo",
  },
  {
    label: "GIT_DIR on the command word aims a scratch call at the main checkout",
    command: "GIT_DIR=@gitdir git config user.name j",
    cwd: "outside",
  },
  {
    label: "GIT_WORK_TREE on the command word aims a scratch call at the main checkout",
    command: "GIT_WORK_TREE=@main git config user.name j",
    cwd: "outside",
  },
  {
    label: "GIT_DIR on the command word aims a scratch call at the linked worktree",
    command: "GIT_DIR=@worktree/.git git config user.name j",
    cwd: "outside",
  },
  {
    label: "the env spelling of a command-word GIT_DIR into the checkout",
    command: "env GIT_DIR=@gitdir git config user.name j",
    cwd: "outside",
  },
  {
    label: "the last command-word GIT_DIR wins, and it aims at the checkout",
    command: "GIT_DIR=@outside git GIT_DIR=@gitdir config user.name j",
    cwd: "outside",
  },
  {
    label: "a dynamic command-word GIT_DIR is refused rather than guessed at",
    command: "GIT_DIR=$LOC git config user.name j",
    cwd: "main",
  },
  {
    label: "env -i clears the assignment, so its target is unknowable",
    command: "env -i GIT_DIR=@outside/.git git config user.name j",
    cwd: "outside",
  },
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
  {
    label: "a GIT_DIR naming a plain directory that holds no repository",
    command: "GIT_DIR=@nonrepo git config user.name j",
    cwd: "nonrepo",
  },
  {
    label: "a --git-dir that names no repository",
    command: "git --git-dir=@nonrepo config user.name j",
    cwd: "main",
  },
  {
    label: "a -C naming a directory that does not exist",
    command: "git -C @nonrepo/does-not-exist config user.name j",
    cwd: "main",
  },
  {
    label: "an alias defined on the command line is refused, not reasoned about",
    command: "git -c alias.cfg=config cfg user.name j",
    cwd: "main",
  },
  {
    label: "an alias defined on the command line, glued spelling",
    command: "git -calias.cfg=config cfg user.name j",
    cwd: "main",
  },
  {
    label: "an unknown leading global is refused rather than guessed past",
    command: "git --brand-new-flag config user.name j",
    cwd: "main",
  },
  {
    label: "an unterminated quote does not lex",
    command: "git config user.name 'j",
    cwd: "main",
  },
  {
    label: "the second leg of a chain",
    command: "git status && git config user.name j",
    cwd: "main",
  },
  {
    label: "a write inside a bash -c body",
    command: "bash -c 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "two writes in two trees: the one into the checkout refuses the call",
    command: "git -C @outside config user.name a && git config user.name b",
    cwd: "main",
  },
];

export const ALLOWED: AllowRow[] = [];

for (const cwd of ["main", "worktree", "outside"] as const) {
  for (const [aimLabel, options, byCwd] of AIMS) {
    for (const [formLabel, form] of READ_FORMS) {
      ALLOWED.push({
        label: `config read ${formLabel} in ${cwd} behind ${aimLabel}`,
        command: aimed(options, byCwd, cwd, form),
        cwd,
      });
    }
    for (const [formLabel, form] of REMOTE_READ_FORMS) {
      ALLOWED.push({
        label: `${formLabel} in ${cwd} behind ${aimLabel}`,
        command: aimed(options, byCwd, cwd, form),
        cwd,
      });
    }
  }
}

/**
 * The redirects, the out-of-scope writes, and the verified outside repository.
 *
 * `--file` / `-f` is the ONLY redirect (`--blob` names a source object and writes
 * nothing, so it reads); a write whose repository git FOUND and whose real path is
 * none of the checkout's is the sole `outside` arm, and it is a real `git init`
 * repository, not a directory that happens to be missing a `.git`.
 */
for (const [label, command, cwd] of [
  ["--file redirect aimed into the checkout's tree", "git config --file @main/out.cfg user.name j", "main"],
  ["-f redirect aimed into the checkout's tree", "git config -f @main/out.cfg user.name j", "main"],
  ["-f glued to its value", "git config -f@main/out.cfg user.name j", "main"],
  ["--file= spelling", "git config --file=@main/out.cfg user.name j", "main"],
  ["--file relative to a linked worktree", "git config --file out.cfg user.name j", "worktree"],
  ["--file into a throwaway repository", "git config --file out.cfg user.name j", "outside"],
  ["--blob is a read, not a redirect", "git config --blob abc key", "main"],
  ["--global write is out of this guard's scope", "git config --global user.name j", "main"],
  ["--system write is out of this guard's scope", "git config --system user.name j", "main"],
  ["a write into a throwaway repository outside every worktree", "git config user.name j", "outside"],
  [
    "a remote write into a throwaway repository outside every worktree",
    "git remote add origin https://example.invalid/r",
    "outside",
  ],
  ["a remote set-url in the throwaway repository", "git remote set-url origin https://example.invalid/r", "outside"],
  ["a --git-dir naming the throwaway repository", "git --git-dir=@outside/.git config user.name j", "main"],
  ["a command-word GIT_DIR naming the throwaway repository", "GIT_DIR=@outside/.git git config user.name j", "main"],
  ["the env spelling of a command-word GIT_DIR naming the throwaway repository", "env GIT_DIR=@outside/.git git config user.name j", "main"],
  ["a command-word GIT_WORK_TREE naming the throwaway working tree", "GIT_WORK_TREE=@outside git config user.name j", "main"],
  // An `env -S` payload is judged as a command of its own: a non-git payload stays
  // allowed, and a write aimed at a VERIFIED repository outside every worktree — by the
  // call's own directory or by a `-C` inside the payload — stays allowed.
  ["an env -S payload that runs no git", "env -S 'echo hello'", "main"],
  ["an env -S payload whose words carry no command", "env -S ''", "main"],
  [
    "a write in an env -S payload aimed at the throwaway repository by its cwd",
    "env -S 'git config user.name j'",
    "outside",
  ],
  [
    "a remote write in an env -S payload aimed at the throwaway repository",
    "env -S 'git remote add origin https://example.invalid/r'",
    "outside",
  ],
  [
    "a -C inside the payload naming the throwaway repository",
    "env -S 'git -C @outside config user.name j'",
    "main",
  ],
  [
    "a GIT_DIR inside the payload naming the throwaway repository",
    "env -S 'GIT_DIR=@outside/.git git config user.name j'",
    "main",
  ],
  ["a read inside an env -S payload", "env -S 'git config --get user.name'", "main"],
  // The glued spellings that stay open: a payload with no git in it, a read form, a
  // write aimed at the VERIFIED throwaway, and the `-0S` cluster, whose `0` is env's own
  // record-separator option — the real `env -0S 'git config …'` PRINTS the environment
  // and never execs the payload, so there is nothing for the guard to refuse.
  ["a glued payload that runs no git", "env -S'echo hello'", "main"],
  ["a read inside a glued payload", "env -S'git config --get user.name'", "main"],
  [
    "a glued payload writing into the throwaway repository by its cwd",
    "env -S'git config user.name j'",
    "outside",
  ],
  [
    "a -C inside a glued payload naming the throwaway repository",
    "env -S'git -C @outside config user.name j'",
    "main",
  ],
  [
    "a -0S cluster spacing its payload: env prints it and never execs, so the write is not executed",
    "env -0S 'git config user.name j'",
    "main",
  ],
  [
    "an -Sn cluster spacing its payload: n is env's own option, so nothing behind it execs",
    "env -Sn 'git config user.name j'",
    "main",
  ],
  ["an empty glued payload running nothing", "env -S''", "main"],
  ["git status", "git status --porcelain", "main"],
  ["git log", "git log --oneline -3", "main"],
  ["git worktree list", "git worktree list --porcelain", "main"],
  ["git diff", "git diff HEAD", "main"],
  ["not git at all", "bun run typecheck", "main"],
] as Array<[string, string, TargetRole]>) {
  ALLOWED.push({ label, command, cwd });
}

/** Every arm of the three-valued contract, named once so the tests quote the same words. */
export const CONTRACT_ARMS = ["inside", "outside", "unresolved"] as const;
