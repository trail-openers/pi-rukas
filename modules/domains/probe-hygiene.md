# Probe Hygiene

A probe that needs hostile, alternate or empty config — an unreadable
`~/.gitconfig`, a foreign `GH_CONFIG_DIR`, a git identity that must not be the
operator's — runs in a scratch directory. For a child without the harness-provided
directory, point `HOME`, `GIT_CONFIG_GLOBAL` and `XDG_CONFIG_HOME` at one
`mktemp -d` and pass that env to the command.

A reviewer MUST NEVER WRITE under $HOME and never write outside its review tree
except in the harness-provided scratch directory described below: the operator's
home holds their git identity and their gh credentials, and the guard that
reports a leftover cannot undo the write.

The harness provides a private directory in `$PI_ENSEMBLE_CHILD_SCRATCH`. Use
the literal path from the kickoff note for every probe file instead of creating
a directory in the review tree (the guards do not accept shell expansion at a
write or delete position). It is outside the review tree and the harness removes
it when this child ends.

For a child without that variable, make one directory for the run and put every
probe file in it: one `mktemp -d`, used for every probe in this review, nothing
written anywhere else. Keep the total under 50 MB — a fixture that needs more
than that is measuring the wrong thing — and delete the directory before you report.
The parent measures what a reviewer child leaves under the temp
directory and reports it, but it never deletes it: a temp directory you filled
is a temp directory the next child dies in.

A mutation or probe experiment, or any repository you create to try something,
lives ONLY in a throwaway clone with its own linked worktree (or a fresh
repository) under the system temporary directory — never in a worktree of the
real repository, and never as a scratch directory nested inside any worktree —
and you never run `git config` or `git remote` against the real repository or
its worktrees. Proving that a guard can be bypassed means demonstrating the bypass in that throwaway, the protected path passed as a PARAMETER to the guard under test, and never by running the exploit against the real repository.
