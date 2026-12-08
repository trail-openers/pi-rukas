/**
 * lib/git-config-env-rows — the `env` split-string rows of the #2880 guard table.
 *
 * `env -S <string>` / `env --split-string <string>` re-splits its operand and EXECS the
 * words it gets, so the flag's operand is a command line, and there is no reading it that
 * a word scan can trust. The shipped rule asks nothing of the payload: ANY `env` call
 * (bare, `/usr/bin/env`, `command env`, `\env`) carrying a split-string flag in ANY
 * spelling — spaced, glued into the flag, long, abbreviated, inside a cluster — is refused,
 * and so is an `env` call whose OPTION words hold a dynamic word, where the flag itself is
 * unreadable. `env -S 'echo hello'` and `env -S ''` are refused with the rest; every `env`
 * call without the flag and without a dynamic option is judged normally.
 *
 * Six rounds of this guard JUDGED the payload and six rounds found a spelling whose payload
 * the judge read as nothing: a spaced payload, a glued payload, the bare flag followed by an
 * assignment word (`env -S GIT_DIR=<checkout>/.git git config …`, which env execs as a write
 * into the checkout), a head word built at run time (`$G`, `$(echo gi)t`, `$'\x67it`), and
 * last a quote pair env removes itself — `env -S "g''it config user.name x"` — whose typed
 * text contains neither the word `git` nor any dynamic word. The rows below are why the
 * reading is gone: each refused row is a spelling a text predicate cleared, and the whole
 * family is refused without asking what it runs.
 *
 * The threat model the lead set: the guard defends against ACCIDENTAL writes — a plain
 * `git config` / `git remote` write, or a probe whose cwd resolves up into the checkout.
 * Deliberately obfuscated commands (hidden words, wrapper families, interpreters, indirect
 * execution) are a documented residual: the runtime gate is a soft fence and confinement is
 * the sandbox's job.
 *
 * The accepted cost is the over-refusal in the row labels: `env -S` exists for shebang lines
 * and no agent here needs it, so the refusal text tells the caller to run the program
 * directly. What the rule leaves open: `env -s` (env's own lower-case flag), git's own `-S`
 * pickaxe, and the non-`-S` command-word assignment arm the resolver still judges.
 *
 * The rows are exported in the two arms the parent table sorts them into; each is driven
 * through BOTH the pure predicate and the registered hook, as every row of
 * `git-config-guard-tables.ts` is.
 */

import type { AllowRow, RefuseRow } from "./git-config-guard-tables.ts";

/**
 * Every spelling of the flag, whatever the payload says and wherever it aims, plus the
 * dynamic-option arm. The `@gitdir` rows are the proven CRITICAL — the bare flag whose
 * operand is an assignment word, which the payload judge saw no command in while real `env`
 * wrote the checkout's config.
 */
export const ENV_REFUSED: RefuseRow[] = [
  // The fifth spelling: env removes the quote pair the shell already consumed, so the head
  // word reaches execve as `git` while no typed word contains the substring `git` and none
  // is dynamic. A text predicate over the payload cannot see it; the flag alone refuses.
  {
    label: "a write whose head word is quoted away inside a double-quoted payload",
    command: 'env -S "g\'\'it config user.name x"',
    cwd: "main",
  },
  {
    label: "the same head word quoted away inside a single-quoted payload",
    command: 'env -S \'g"i"t config user.name x\'',
    cwd: "main",
  },
  {
    label: "a remote write whose head word is quoted away",
    command: 'env -S "g\'\'it remote add v https://example.invalid/r"',
    cwd: "main",
  },
  {
    label: "an --add write whose head word is quoted away",
    command: 'env -S "g\'\'it config --add core.fsmonitor /x"',
    cwd: "main",
  },
  // The flag alone refuses, with nothing else in the call giving a reason to: no GIT_DIR
  // assignment, no git in the payload the rule does not read, and no dynamic word.
  {
    label: "the --sp abbreviation, refused by the flag alone",
    command: "env --sp 'git config user.name x'",
    cwd: "nonrepo",
  },
  {
    label: "the --spl abbreviation, refused by the flag alone",
    command: "env --spl 'git config user.name x'",
    cwd: "nonrepo",
  },
  {
    label: "the --split abbreviation, refused by the flag alone",
    command: "env --split 'git config user.name x'",
    cwd: "nonrepo",
  },
  {
    label: "the --split-s abbreviation, refused by the flag alone",
    command: "env --split-s 'git config user.name x'",
    cwd: "nonrepo",
  },
  {
    label: "the whole long name, refused by the flag alone",
    command: "env --split-string 'git config user.name x'",
    cwd: "nonrepo",
  },
  // The `=` form of the abbreviations. Real `env` (measured from a throwaway under the system
  // temp dir, /bin/echo payload only) takes the operand glued after `=` for EVERY prefix down
  // to `--s`, so `env --split= 'git config …'` splits and execs it while a matcher that carried
  // the exact long name sees no flag at all and reports no git call.
  {
    label: "the --split= form, refused by the flag alone",
    command: "env --split= 'git config user.name j'",
    cwd: "nonrepo",
  },
  {
    label: "the --sp= form, refused by the flag alone",
    command: "env --sp= 'git config user.name j'",
    cwd: "nonrepo",
  },
  {
    label: "the shortest abbreviation --s=, refused by the flag alone",
    command: "env --s= 'git config user.name j'",
    cwd: "nonrepo",
  },
  {
    label: "the --split-strin= form, refused by the flag alone",
    command: "env --split-strin= 'git config user.name j'",
    cwd: "nonrepo",
  },
  {
    label: "the whole long name with its value after =, refused by the flag alone",
    command: "env --split-string= 'git config user.name j'",
    cwd: "nonrepo",
  },
  {
    label: "an abbreviation with its operand glued straight after =, no spaces at all",
    command: "env --split='git config user.name j'",
    cwd: "main",
  },
  // The merged word the shared lexer hands over for the WHOLE name with a quoted operand:
  // `env --split-string'git config user.name j'` is one word, `--split-stringgit config
  // user.name j`, and real env accepts the full name with its operand glued to it (measured
  // with an /bin/echo payload from a throwaway under the system temp dir). A matcher that
  // tested the long word against `SPLIT_LONG` after stripping only what precedes an `=` read
  // the whole merged word, found no `=`, and saw no flag at all.
  {
    label: "the whole long name with a single-quoted operand glued to it",
    command: "env --split-string'git config user.name j'",
    cwd: "nonrepo",
  },
  {
    label: "the whole long name with a double-quoted operand glued to it",
    command: 'env --split-string"git config user.name j"',
    cwd: "nonrepo",
  },
  {
    label: "a remote write whose operand is glued to the whole long name",
    command: "env --split-string'git remote add v https://example.invalid/r'",
    cwd: "nonrepo",
  },
  {
    // The merged spelling of the leak the narrow detectors measure: the flag word and its
    // operand are ONE word to the lexer, aimed at the VERIFIED throwaway, so only the flag
    // rule stands between the call and its `.git/config`.
    label: "the whole long name merged with a quoted GIT_DIR assignment aimed at the throwaway",
    command: "env --split-string'GIT_DIR=@outside/.git git config user.name j'",
    cwd: "outside",
  },
  {
    // The `=` spelling of the same merged word, which the exact-inline detector knew — the
    // control beside the row above, so that row's refusal is the merged word and not the aim.
    label: "the whole long name with = and a GIT_DIR assignment aimed at the throwaway",
    command: "env --split-string=GIT_DIR=@outside/.git git config user.name j",
    cwd: "outside",
  },
  {
    // ACCEPTED OVER-REFUSAL, stated in the rule: the payload is never judged, so a call that
    // writes nothing and names no git is refused with the ones that do.
    label: "a payload that only echoes: accepted over-refusal, no payload is judged",
    command: "env -S 'echo hello'",
    cwd: "main",
  },
  {
    label: "an empty payload: accepted over-refusal, no payload is judged",
    command: "env -S ''",
    cwd: "main",
  },
  {
    label: "a dynamic OPTION word, which could have been the flag",
    command: "env $F 'git status'",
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
  // The proven CRITICAL: `env -S` bare, its operand an assignment word. The payload judge
  // read no command (the assignment is not a payload), so `call.env` was empty and the
  // resolver answered from the scratch cwd.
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
    // ACCEPTED OVER-REFUSAL: a read through the flag writes nothing, and it is refused
    // anyway — telling a read from a write is the payload judging this guard stopped doing.
    label: "a READ through the flag: refused as an accepted over-refusal, run git directly",
    command: "env -S 'git config --get user.name'",
    cwd: "main",
  },
  {
    // ACCEPTED OVER-REFUSAL: the write below aimed at the VERIFIED repository outside every
    // worktree is allowed in its non-flag spelling (the `env GIT_DIR=… git …` row in the
    // ALLOWED list below) and refused here. `env -S` is a shebang affordance, not a route an
    // agent needs.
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
    // ACCEPTED OVER-REFUSAL: `env -0S` prints the environment and never execs the operand,
    // and `-Sn` fails to find a program called `n`. Both carry the flag in a cluster, which
    // is the whole test.
    label: "a -0S cluster: env only prints it, refused as an accepted over-refusal",
    command: "env -0S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "an -Sn cluster: nothing behind it execs, refused as an accepted over-refusal",
    command: "env -Sn 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "a -0S cluster on a payload that names nothing: the flag alone refuses",
    command: "env -0S 'echo hello'",
    cwd: "main",
  },
  {
    label: "the flag after -- which ends env's options: refused though real env execs no payload",
    command: "env -- -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "a backslash-built head in a single-quoted payload",
    command: "env -S 'gi\\t config user.name j'",
    cwd: "main",
  },
  {
    label: "an ANSI-C escape that decodes to the head word",
    command: "env -S $'\\x67it config user.name j'",
    cwd: "main",
  },
  {
    label: "the payload head built by a command substitution",
    command: "env -S \"$(echo gi)t config user.name j\"",
    cwd: "nonrepo",
  },
  {
    label: "the payload head built by a variable the command itself assigns",
    command: "G=git; env -S \"$G config user.name j\"",
    cwd: "nonrepo",
  },
  {
    label: "a dynamic but harmless operand: the flag alone refuses it",
    command: 'env -S "echo $MSG"',
    cwd: "main",
  },
  // The wrapper families. The predicate used to walk the words before the command with its own
  // short list of zero-operand runners, so it stopped at the first wrapper that takes an operand
  // of its own (`nice -n 5`, `timeout 10`, `stdbuf -o0`, …) and never reached env — while the
  // classifier's strip walked past the same wrapper, landed on the payload word, and reported
  // ZERO git calls: allowed. Each row below is that disagreement, and the wrapper carries its
  // operand precisely so a second list cannot know it.
  {
    label: "the flag behind nice's valued -n",
    command: "nice -n 5 env -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the flag behind timeout's duration",
    command: "timeout 10 env -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the flag behind stdbuf's attached -o",
    command: "stdbuf -o0 env -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the flag behind ionice's attached -c",
    command: "ionice -c3 env -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the flag behind xargs' attached -I replacement",
    command: "xargs -I@ env -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the flag behind watch's valued -n",
    command: "watch -n 1 env -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the flag behind busybox",
    command: "busybox env -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the flag behind two stacked wrappers",
    command: "nohup nice -n 5 env -S 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the long flag behind nice's valued -n",
    command: "nice -n 5 env --split-string 'git config user.name j'",
    cwd: "main",
  },
  {
    label: "the long flag with = behind nice's valued -n",
    command: "nice -n 5 env --split-string='git config user.name j'",
    cwd: "main",
  },
  {
    label: "the flag behind a runner that sits after another wrapper",
    command: "nice -n 5 command env -S 'git config user.name j'",
    cwd: "main",
  },
];

/**
 * The arms that stay open: every `env` call that carries NO split-string flag and no dynamic
 * option word — including the command-word assignment arm the resolver still judges
 * (`env GIT_DIR=… git config …`), env's own lower-case `-s`, and git's `-S` pickaxe, which is
 * not an env option because the scan stops at env's command word.
 */
export const ENV_ALLOWED: AllowRow[] = [
  {label: "a lower-case -s, which is no split-string flag at all", command: "env -s 'git status'", cwd: "main"},
  {label: "the non-flag env command-word assignment aimed at the throwaway", command: "env GIT_DIR=@outside/.git git config user.name j", cwd: "nonrepo"},
  {label: "an env with a plain assignment and no flag", command: "env FOO=1 git status", cwd: "main"},
  {label: "git's own -S pickaxe flag is no env option", command: "git log -S foo", cwd: "main"},
  {label: "git's own -S with a dynamic value is no env option", command: 'git log -S "$X"', cwd: "main"},
  {label: "an assignment before git whose -S sits after the command word", command: "env FOO=1 git status -S", cwd: "main"},
  {label: "a write aimed at the throwaway by -C", command: "git -C @outside config user.name j", cwd: "main"},
  {label: "a read of the checkout's config", command: "git config --get user.name", cwd: "main"},
  {label: "an env with no flag at all", command: "env", cwd: "main"},
  {label: "an env -u that clears an entry, with no flag", command: "env -u X git status", cwd: "main"},
  // The controls beside the wrapper rows: the same wrappers standing in front of a read, of an
  // `env` that carries no flag, and of git's own `-S`, all still allowed, so the refusals above
  // are the flag behind the wrapper and not the wrapper.
  {label: "a read behind a wrapper", command: "nice -n 5 git status", cwd: "main"},
  {label: "an env with an assignment behind a wrapper, no flag", command: "timeout 10 env FOO=1 git status", cwd: "main"},
  {label: "env's own lower-case -s behind a wrapper", command: "nice -n 5 env -s 'git status'", cwd: "main"},
  {label: "git's -S pickaxe behind a wrapper", command: "nice -n 5 git log -S foo", cwd: "main"},
];
