# Probe Hygiene

A probe that needs hostile, alternate or empty config — an unreadable
`~/.gitconfig`, a foreign `GH_CONFIG_DIR`, a git identity that must not be the
operator's — runs in the harness-provided scratch directory named by
`PI_ENSEMBLE_CHILD_SCRATCH` (also named in the kickoff brief): point `HOME`,
`GIT_CONFIG_GLOBAL` and `XDG_CONFIG_HOME` at one directory inside it and pass
that env to the command.

A reviewer MUST NEVER WRITE under $HOME and never write outside its review tree,
except inside the harness-provided scratch directory: the operator's home holds
their git identity and their gh credentials, and the guard that reports a
leftover cannot undo the write.

Make one directory for the run inside `$PI_ENSEMBLE_CHILD_SCRATCH` and put every
probe file in it: one directory, used for every probe in this review, nothing
written anywhere else. Keep the total under 50 MB — a fixture that needs more
than that is measuring the wrong thing. The harness removes the scratch
directory when the child ends; delete your probe files before you report if you
need to.

A mutation or probe experiment, or any repository you create to try something,
lives ONLY in a throwaway clone with its own linked worktree (or a fresh
repository) under the system temporary directory — never in a worktree of the
real repository, and never as a scratch directory nested inside any worktree —
and you never run `git config` or `git remote` against the real repository or
its worktrees. Proving that a guard can be bypassed means demonstrating the bypass in that throwaway, the protected path passed as a PARAMETER to the guard under test, and never by running the exploit against the real repository.
