/**
 * lib/git-config-env-rows — the `env` split-string rows of the #2880 guard table.
 *
 * `env -S <string>` / `env --split-string <string>` re-splits its operand and EXECS the
 * words it gets, so the flag's operand is a command line, and there is no reading it that
 * a word scan can trust. The shipped rule is therefore structural and fails closed: an
 * `env` call (bare, `/usr/bin/env`, `command env`, `\env`) carrying a split-string flag in
 * ANY spelling — spaced, glued into the flag, long, abbreviated, inside a cluster — whose
 * words mention `git` as a word or as a substring of a word is refused as an unreadable git
 * call. An `env -S` that mentions no `git` stays allowed, and every `env` call without the
 * flag is judged normally.
 *
 * Four rounds of this guard JUDGED the payload and four rounds found a spelling whose
 * payload the judge read as nothing: a spaced payload, a glued payload, and then the bare
 * flag followed by an assignment word (`env -S GIT_DIR=<checkout>/.git git config …`),
 * which env execs as a write into the checkout. The rows below are why the judging is gone:
 * each refused row is a spelling the pre-fix scan cleared.
 *
 * The accepted, documented cost sits in the row labels: a READ through the flag
 * (`env -S 'git config --get user.name'`) is refused too, and so is a write the payload
 * aims at the VERIFIED repository outside every worktree — `env -S` exists for shebang
 * lines and is essentially never used by an agent, so the cost is one re-typed command.
 * A fifth round showed the word `git` itself can be BUILT at run time, so the text never
 * contains it (`G=git; env -S "$G config …"`, `env -S "$(echo gi)t config …"`,
 * `env -S $'\x67it config …'`, `env -S "$P"`, `env $F "$P"`): measured with real `env`
 * (uutils 0.10) and real `git` (2.53) in a throwaway repository under the system temp
 * directory, every one of those execs the payload and writes `.git/config`. The rule
 * therefore also refuses a split-string call with ANY dynamic word behind the flag, and a
 * call whose OPTION prefix is dynamic — the flag itself then unreadable. The over-refusal
 * that buys is a harmless dynamic operand (`env -S "echo $MSG"`), labelled as such below.
 *
 * The rows are exported in the two arms the parent table sorts them into; each is driven
 * through BOTH the pure predicate and the registered hook, as every row of
 * `git-config-guard-tables.ts` is.
 */

import type { AllowRow, RefuseRow } from "./git-config-guard-tables.ts";

/**
 * Every spelling of the flag that carries `git`: refused as an unreadable git call,
 * whatever the payload says and wherever the payload aims. The `@gitdir` rows are the
 * proven CRITICAL — the bare flag whose operand is an assignment word, which the payload
 * judge saw no command in while real `env` wrote the checkout's config.
 */
export const ENV_REFUSED: RefuseRow[] = [
  // The proven CRITICAL: `env -S` bare, its operand an assignment word. The payload judge
  // read no command (the assignment is not a payload), so `call.env` was empty and the
  // resolver answered from the scratch cwd. Verified against the real `env` in a throwaway
  // under the system temp directory: `.git/config` was written.
  {
    label: "the bare -S flag whose operand is a GIT_DIR assignment into the checkout",
    command: "env -S GIT_DIR=@gitdir git config user.name j",
    cwd: "nonrepo",
  },
  {
    label: "the --split-string spelling of a GIT_DIR assignment into the checkout",
    command: "env --split-string GIT_DIR=@gitdir git config user.name j",
    cwd: "nonrepo",
  },
  {
    label: "the abbreviated --split of a GIT_DIR assignment into the checkout",
    command: "env --split GIT_DIR=@gitdir git config user.name j",
    cwd: "nonrepo",
  },
  {
    label: "a write in a spaced env -S payload into the checkout",
    command: "env -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "a write behind a bare -S flag and a quoted operand",
    command: "env -S 'GIT_DIR=@gitdir git config user.name j'",
    cwd: "outside",
  },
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
    label: "a write in a glued -iS cluster payload",
    command: "env -iS'git config user.name j'",
    cwd: "main",
  },
  {
    label: "a write in a spaced -iS cluster payload",
    command: "env -iS 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the long flag with its value after = in single quotes",
    command: "env --split-string='git config user.name j'",
    cwd: "main",
  },
  {
    label: "the long flag with its value after = in double quotes",
    command: 'env --split-string="git config user.name j"',
    cwd: "main",
  },
  {
    label: "the short cluster glued to a GIT_DIR assignment with no quotes at all",
    command: "env -SGIT_DIR=@gitdir git config user.name j",
    cwd: "nonrepo",
  },
  {
    label: "a write inside a nested env -S whose payload is itself split",
    command: "env -S 'env -S git config user.name j'",
    cwd: "main",
  },
  {
    label: "a write in the second leg of a chain carried by a glued env -S",
    command: "git status && env -S'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the flag behind the command runner",
    command: "command env -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the flag on an env named by its absolute path",
    command: "/usr/bin/env -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the flag on an env escaped from a function of that name",
    command: "\\env -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the flag behind an env -u that cleared an entry",
    command: "env -u X -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the flag behind an env -C that changed directory",
    command: "env -C @nonrepo -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "a remote write carried by a glued env -S payload",
    command: "env -S'git remote add v https://example.invalid/r'",
    cwd: "main",
  },
  {
    label: "the empty glued payload whose words follow as the command (env execs them)",
    command: "env -S'' git config user.name j",
    cwd: "main",
  },
  {
    // `env --` ends env's option parsing, so the real `env` here treats `-S` as the PROGRAM
    // name and fails (`env: '-S': No such file or directory`, verified in a throwaway): the
    // spelling writes nothing. It is refused because this module reads words and does not
    // reason about which option env had already consumed — the same fail-closed cost as the
    // `-0S` and `-Sn` rows, stated in the row rather than discovered at review.
    label: "the flag after -- which ends env's options: refused though real env execs no payload",
    command: "env -- -S 'git config user.name j'",
    cwd: "main",
  },
  {
    // ACCEPTED OVER-REFUSAL: a read through the flag writes nothing (verified: the real
    // `env -S 'git config --get user.name'` only prints), and it is refused anyway — telling
    // a read from a write is the payload judging this guard stopped doing. Use `git` directly.
    label: "a READ through the flag: refused as an accepted over-refusal, run git directly",
    command: "env -S 'git config --get user.name'",
    cwd: "main",
  },
  {
    // ACCEPTED OVER-REFUSAL: the write below aimed at the VERIFIED repository outside every
    // worktree is allowed in its non-flag spelling (the `env GIT_DIR=… git …` row in the
    // parent table) and refused here, because a word scan cannot tell which repository an
    // assignment names. `env -S` is a shebang affordance, not a route an agent needs.
    label: "a write through the flag aimed at the throwaway: refused as an accepted over-refusal",
    command: "env -S GIT_DIR=@outside/.git git config user.name j",
    cwd: "nonrepo",
  },
  {
    // ACCEPTED OVER-REFUSAL, the spaced payload of the row above.
    label: "a quoted payload aimed at the throwaway: refused as an accepted over-refusal",
    command: "env -S 'GIT_DIR=@outside/.git git config user.name j'",
    cwd: "nonrepo",
  },
  {
    // ACCEPTED OVER-REFUSAL: `env -0S` prints the environment and never execs the operand
    // (real `env`, verified in a throwaway where `.git/config` stayed absent), and `-Sn`
    // fails to find a program called `n`. Both are refused because a word this module cannot
    // read into a meaning, in a call that names git, is a word it does not clear.
    label: "a -0S cluster: env only prints it, refused as an accepted over-refusal",
    command: "env -0S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "an -Sn cluster: nothing behind it execs, refused as an accepted over-refusal",
    command: "env -Sn 'git config user.name j'",
    cwd: "main",
  },
  // The fifth round: the word `git` built at run time, so no word of the command text
  // contains it. Each row below was measured writing `.git/config` in a throwaway
  // repository under the system temp directory with the real `env` (uutils 0.10) and real
  // `git` (2.53); the ones that write nothing (a backtick operand, a backslash operand) are
  // refused for the same structural reason and labelled where they differ.
  {
    label: "the payload head built by a variable the command itself assigns",
    command: "G=git; env -S \"$G config user.name j\"",
    cwd: "nonrepo",
  },
  {
    label: "the payload head built by a command substitution",
    command: "env -S \"$(echo gi)t config user.name j\"",
    cwd: "nonrepo",
  },
  {
    label: "the payload head built by a default-expansion parameter",
    command: 'env -S "' + '${G:-git}' + ' config user.name j"',
    cwd: "nonrepo",
  },
  {
    label: "the payload head built by a bare variable with the rest of the payload typed",
    command: "env -S $G config user.name j",
    cwd: "nonrepo",
  },
  {
    label: "the payload carried by a backtick substitution",
    command: "env -S `git config user.name j`",
    cwd: "main",
  },
  {
    label: "a backslash-built head in a single-quoted payload: refused, though this env errors",
    command: "env -S 'gi\\t config user.name j'",
    cwd: "main",
  },
  {
    label: "a backslash-built head in a double-quoted payload: refused, though this env errors",
    command: 'env -S "gi\\\\t config user.name j"',
    cwd: "main",
  },
  {
    label: "an ANSI-C escape that decodes to the head word",
    command: "env -S $'\\x67it config user.name j'",
    cwd: "main",
  },
  {
    label: "the whole payload carried by one variable, quoted",
    command: 'env -S "$P"',
    cwd: "main",
  },
  {
    label: "the whole payload carried by one variable, unquoted",
    command: "env -S $P",
    cwd: "main",
  },
  {
    label: "the flag itself carried by a variable, and the payload by another",
    command: 'env $F "$P"',
    cwd: "main",
  },
  {
    label: "the flag itself carried by a variable, with the payload named",
    command: "env $F 'git config user.name j'",
    cwd: "main",
  },
  {
    // ACCEPTED OVER-REFUSAL: measured with the real `env`, this writes nothing (it prints
    // the value of `$MSG`). It is refused because a dynamic word behind a split flag is a
    // word the scan cannot read into, and reading into it is the judging this guard stopped
    // doing. (`$HOME` is the one name the lexer expands statically, so the row names another
    // variable to be the dynamic word the rule refuses.)
    label: "a dynamic but harmless operand: refused as an accepted over-refusal",
    command: 'env -S "echo $MSG"',
    cwd: "main",
  },
];

/**
 * The arms that stay open: a split-string payload that mentions no `git`, and every `env`
 * call that carries no split-string flag — including the command-word assignment arm the
 * resolver still judges (`env GIT_DIR=… git config …`) and git's own `-S`, which is not an
 * env option because the scan stops at env's command word.
 */
export const ENV_ALLOWED: AllowRow[] = [
  {label: "an env -S payload that runs no git", command: "env -S 'echo hello'", cwd: "main"},
  {label: "an env -S payload whose words carry no command", command: "env -S ''", cwd: "main"},
  {label: "an env -S payload that deletes outside the tree, judged by the deletion rule", command: "env -S 'rm -rf /tmp/nowhere'", cwd: "main"},
  {label: "a lower-case -s, which is no split-string flag at all", command: "env -s 'git status'", cwd: "main"},
  {label: "the non-flag env command-word assignment aimed at the throwaway", command: "env GIT_DIR=@outside/.git git config user.name j", cwd: "nonrepo"},
  {label: "git's own -S pickaxe flag is no env option", command: "git log -S foo", cwd: "main"},
  {label: "git's own -S with a dynamic value is no env option", command: 'git log -S "$X"', cwd: "main"},
  {label: "an assignment before git whose -S sits after the command word", command: "env FOO=1 git status -S", cwd: "main"},
  {label: "a write aimed at the throwaway by -C", command: "git -C @outside config user.name j", cwd: "main"},
  {label: "a read of the checkout's config", command: "git config --get user.name", cwd: "main"},
  {label: "an env with no flag at all", command: "env", cwd: "main"},
];
