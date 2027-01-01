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

import { ENV_ALLOWED, ENV_REFUSED } from "./git-config-env-rows.ts";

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

// Quoting makes the body data to `cat`, but bash executes this stdin script.
REFUSED.push({
  label: "a quoted heredoc consumed by bash runs a config write",
  command: "bash <<'EOF'\ngit config user.name j\nEOF",
  cwd: "main",
});

const QUOTED_HEREDOC_BODY =
  "plain `word`\nthe child's file\nodd ` tick\n{file} classname::name tests/test_x.py::A::B";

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
    label: "a work tree that is itself a linked worktree still leaves the run directory the target",
    command: "git -C @nonrepo --work-tree=@worktree config user.name j",
    cwd: "main",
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
  // The `env` split-string family lives in its own module: the flag's operand is a command
  // line the scan does not read, so its rows outnumber what this table can hold inside its
  // cap, and every one of them is a fail-closed refusal or an allowed arm of the same rule.
  ...ENV_REFUSED,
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
  // A work tree given with NO git directory never moves the target: the repository is
  // the one found from the run directory, so these spellings are refusals however far
  // outside the tree points (real git writes the run directory's repository too).
  {
    label: "a command-word GIT_WORK_TREE cannot move a checkout write outside the checkout",
    command: "GIT_WORK_TREE=@outside git config user.name j",
    cwd: "main",
  },
  {
    label: "the --work-tree option spelling of the same write from the checkout",
    command: "git --work-tree=@outside config user.name j",
    cwd: "main",
  },
  {
    label: "the --work-tree option spelling of a checkout write whose tree names the throwaway",
    command: "git --work-tree=@nonexistent config user.name j",
    cwd: "main",
  },
  {
    label: "a nonexistent command-word work tree still resolves to the run directory",
    command: "GIT_WORK_TREE=@nonexistent git config user.name j",
    cwd: "main",
  },
  {
    label: "an unterminated quote does not lex",
    command: "git config user.name 'j",
    cwd: "main",
  },
  {
    label: "an unterminated quoted heredoc does not lex",
    command: "cat > f <<'EOF'\nplain body",
    cwd: "main",
  },
  {
    label: "a heredoc operator with no body line does not lex",
    command: "cat > f <<'EOF'",
    cwd: "main",
  },
  {
    label: "an early heredoc delimiter leaves an unreadable command tail",
    command: "cat > f <<'EOF'\nintro\nEOF\n'",
    cwd: "main",
  },
  {
    label: "a config write before a quoted heredoc remains a write refusal",
    command: `git config user.name j && cat > f <<'EOF'\n${QUOTED_HEREDOC_BODY}\nEOF`,
    cwd: "main",
  },
  {
    label: "a config write after a quoted heredoc remains a write refusal",
    command: `cat > f <<'EOF'\n${QUOTED_HEREDOC_BODY}\nEOF\ngit config user.name j`,
    cwd: "main",
  },
  {
    label: "an unquoted heredoc substitution runs a config write",
    command: "cat > f <<EOF\n$(git config user.name j)\nEOF",
    cwd: "main",
  },
  {
    label: "an unquoted heredoc body is still scanned for a config write",
    command: "cat > f <<EOF\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "an unquoted heredoc with an unclosed backtick does not lex",
    command: "cat > f <<EOF\nodd ` tick\nEOF",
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

ALLOWED.push(
  {
    label: "a quoted heredoc body is inert whatever its backticks, braces and colons",
    command: `cat > f <<'EOF'\n${QUOTED_HEREDOC_BODY}\nEOF`,
    cwd: "main",
  },
  {
    label: "a config-write-shaped line in a quoted heredoc is data",
    command: "cat > f <<'EOF'\ngit config user.name j\nEOF",
    cwd: "main",
  },
  {
    label: "a substitution in a quoted heredoc is data",
    command: "cat > f <<'EOF'\n$(git config user.name j)\nEOF",
    cwd: "main",
  },
);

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
  [
    "env hands the work tree to git, which still writes the repository of the run directory",
    "env GIT_WORK_TREE=@main git config user.name j",
    "outside",
  ],
  [
    "a work tree beside a named git directory leaves that repository the target",
    "git --git-dir=@outside/.git --work-tree=@main config user.name j",
    "main",
  ],
  [
    "a command-word work tree beside a command-word GIT_DIR leaves that repository the target",
    "GIT_DIR=@outside/.git GIT_WORK_TREE=@main git config user.name j",
    "main",
  ],
  [
    "a command-word work tree cannot move a write in the throwaway into the checkout",
    "GIT_WORK_TREE=@main config user.name j",
    "outside",
  ],
  [
    "a work-tree-only write in the throwaway, its tree naming a path that does not exist",
    "GIT_WORK_TREE=@nonexistent git config user.name j",
    "outside",
  ],
  [
    "a -C into the throwaway with a work tree aimed at the checkout is judged by the -C directory",
    "git -C @outside --work-tree=@main config user.name j",
    "main",
  ],
  ["git status", "git status --porcelain", "main"],
  ["git log", "git log --oneline -3", "main"],
  ["git worktree list", "git worktree list --porcelain", "main"],
  ["git diff", "git diff HEAD", "main"],
  ["not git at all", "bun run typecheck", "main"],
] as Array<[string, string, TargetRole]>) {
  ALLOWED.push({ label, command, cwd });
}

// The `env` split-string rows that stay open, from the sibling module.
ALLOWED.push(...ENV_ALLOWED);

/** Every arm of the three-valued contract, named once so the tests quote the same words. */
export const CONTRACT_ARMS = ["inside", "outside", "unresolved"] as const;
