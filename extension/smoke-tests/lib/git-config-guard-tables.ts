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
 * A row names the DIRECTORY ROLE its command aims at — `main`, `worktree`,
 * `outside`, `nonrepo`, `nested`, `symlink`, or `cwd` for the bash call's own
 * directory — and the fixture (`lib/git-config-guard-fixture.ts`) decides where
 * those live: every one of them a throwaway under the system temp directory,
 * never a worktree of the real project. `cwd` is the row that carries the
 * incident: the same command text refused from a non-repository directory is
 * allowed from the throwaway repository, so the two rows differ only in where the
 * call ran, which is the three-valued contract stated as data.
 */

/** The directory roles a row's `@<role>` placeholder can name. */
export type TargetRole =
  | "main"
  | "worktree"
  | "outside"
  | "nonrepo"
  | "nested"
  | "symlink"
  | "cwd";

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

/** Git's leading global options that relocate or locate the repository. */
const PREFIXES: Array<[string, string]> = [
  ["plain", "git "],
  ["-C", "git -C @TARGET "],
  ["-c k=v", "git -c k=v "],
  ["--git-dir=", "git --git-dir=@GITDIR "],
  ["--work-tree=", "git --work-tree=@TARGET "],
  ["--git-dir spaced", "git --git-dir @GITDIR "],
  ["--work-tree spaced", "git --work-tree @TARGET "],
  ["-C then -c", "git -C @TARGET -c k=v "],
];

/** The `git config` write forms the issue lists, in every spelling it names. */
const CONFIG_WRITE_FORMS: Array<[string, string]> = [
  ["positional key and value", "user.name j"],
  ["--add", "--add core.fsmonitor x"],
  ["--unset", "--unset core.fsmonitor"],
  ["--unset-all", "--unset-all core.fsmonitor"],
  ["--replace-all", "--replace-all core.fsmonitor x"],
  ["--remove-section", "--remove-section core"],
  ["--rename-section", "--rename-section core foo"],
  ["-e", "-e"],
  ["--edit", "--edit"],
  ["--worktree scope", "--worktree user.name j"],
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

/** Every write form, behind every prefix, aimed at the checkout and its worktree. */
export const REFUSED: RefuseRow[] = [];

/** The target the row's `@`-placeholders name, for a prefix that carries one. */
function prefixFor(prefix: string, target: TargetRole): string {
  return prefix.replace(/@GITDIR/g, "@gitdir").replace(/@TARGET/g, `@${target}`);
}

for (const [target, cwd] of [
  // Aimed at the main checkout, run from it.
  ["@main", "main"],
  // Aimed at the linked worktree, run from the main checkout.
  ["@worktree", "main"],
  // Aimed at the linked worktree, run FROM it: the nested-path case the incident had.
  ["@worktree", "worktree"],
  // A symlinked view of the checkout: real-path comparison on both sides.
  ["@symlink", "main"],
] as const) {
  for (const [prefixLabel, prefix] of PREFIXES) {
    const head = prefixFor(prefix, target as TargetRole);
    for (const [formLabel, form] of CONFIG_WRITE_FORMS) {
      REFUSED.push({
        label: `config ${formLabel} -> ${target} behind ${prefixLabel} (cwd ${cwd})`,
        command: `${head}${form}`,
        cwd,
      });
    }
    for (const [formLabel, form] of REMOTE_WRITE_FORMS) {
      REFUSED.push({
        label: `${formLabel} -> ${target} behind ${prefixLabel} (cwd ${cwd})`,
        command: `${head}${form}`,
        cwd,
      });
    }
  }
}

/**
 * The fail-closed arms: every shape where the guard cannot verify that the
 * repository it would write is outside the checkout set. `outside` is reachable
 * only from a resolution that FOUND a repository, so each of these is a refusal.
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
    label: "a --git-dir from a non-repository cwd",
    command: "git --git-dir=@nonrepo config user.name j",
    cwd: "nonrepo",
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

/** The `git config` read forms, including the out-of-scope scopes the guard leaves open. */
const READ_FORMS: Array<[string, string]> = [
  ["--get", "--get user.name"],
  ["--get-all", "--get-all user.name"],
  ["--get-regexp", "--get-regexp ^core"],
  ["--list", "--list"],
  ["-l", "-l"],
  ["--show-origin", "--show-origin --get user.name"],
  ["a bare key", "user.name"],
  ["--global read", "--global --get user.name"],
];

/** The `git remote` read forms. */
const REMOTE_READ_FORMS: Array<[string, string]> = [
  ["remote -v", "remote -v"],
  ["remote show", "remote show origin"],
  ["remote get-url", "remote get-url origin"],
  ["remote alone", "remote"],
];

export const ALLOWED: AllowRow[] = [];

for (const cwd of ["main", "worktree", "outside"] as const) {
  for (const [prefixLabel, prefix] of PREFIXES) {
    const head = prefixFor(prefix, cwd);
    for (const [formLabel, form] of READ_FORMS) {
      ALLOWED.push({
        label: `config read ${formLabel} in ${cwd} behind ${prefixLabel}`,
        command: `${head}${form}`,
        cwd,
      });
    }
    for (const [formLabel, form] of REMOTE_READ_FORMS) {
      ALLOWED.push({
        label: `${formLabel} in ${cwd} behind ${prefixLabel}`,
        command: `${head}${form}`,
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
  ["--file redirect aimed at the checkout's tree", "git config --file @main/out.cfg user.name j", "main"],
  ["-f redirect aimed at the checkout's tree", "git config -f @main/out.cfg user.name j", "main"],
  ["-f glued to its value", "git config -f@main/out.cfg user.name j", "main"],
  ["--file= spelling", "git config --file=@main/out.cfg user.name j", "main"],
  ["--file relative to a linked worktree", "git config --file out.cfg user.name j", "worktree"],
  ["--blob is a read, not a redirect", "git config --blob abc key", "main"],
  ["--global write is out of this guard's scope", "git config --global user.name j", "main"],
  ["--system write is out of this guard's scope", "git config --system user.name j", "main"],
  [
    "a write into a throwaway repository outside every worktree",
    "git config user.name j",
    "outside",
  ],
  [
    "a remote write into a throwaway repository outside every worktree",
    "git remote add origin https://example.invalid/r",
    "outside",
  ],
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
