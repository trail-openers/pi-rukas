/**
 * lib/git-config-command-env-cases — the rows the #2880 command-word environment
 * scan is judged on, in one place so the classifier row and the registered-hook
 * row ask the same question of the same words (#2880 fix wave).
 *
 * The defect these rows exist for: `GIT_DIR=<checkout>/.git git config user.name x`
 * delivered an EMPTY `call.env`, because the shared prefix strip removes the
 * assignment words before `gitInvocation()` ever sees them. With nothing delivered,
 * the resolver fell back to the call's own directory, so the one ARM the assignment
 * opens — a verified repository outside the checkout, which is the write the guard
 * must ALLOW — came back refused, and every refusal the assignment caused looked
 * identical to the fallback's.
 */

/** One command-word spelling of an environment assignment, and what the scan owes it. */
export interface CommandEnvRow {
  label: string;
  command: string;
  /** The assignment the scan must have read, or undefined when it must have read none. */
  name?: string;
  /** The value the scan must have kept for `name`. */
  value?: string;
  /** Whether the kept value is a run-time expansion the resolver must not resolve. */
  dyn?: boolean;
}

export const COMMAND_ENV_ROWS: CommandEnvRow[] = [
  {
    label: "the plain command-word assignment",
    command: "GIT_DIR=/abs/checkout/.git git config user.name j",
    name: "GIT_DIR",
    value: "/abs/checkout/.git",
    dyn: false,
  },
  {
    label: "GIT_WORK_TREE on the command word",
    command: "GIT_WORK_TREE=/abs/checkout git config user.name j",
    name: "GIT_WORK_TREE",
    value: "/abs/checkout",
    dyn: false,
  },
  {
    label: "the env spelling",
    command: "env GIT_DIR=/abs/checkout/.git git config user.name j",
    name: "GIT_DIR",
    value: "/abs/checkout/.git",
    dyn: false,
  },
  // The split-string flag is not scanned for assignments at all: an `env` call carrying it
  // whose words mention `git` is refused as an unreadable call (`git-config-env-split.ts`),
  // so no payload assignment is ever delivered. These two rows are the record of that
  // change — the arm the payload judge used to deliver, and the value it no longer reads.
  {
    label: "an assignment written inside an env -S payload: the call is refused, none delivered",
    command: "env -S 'GIT_DIR=/abs/checkout/.git git config user.name j'",
  },
  {
    label: "the --split-string=VALUE spelling: the call is refused, none delivered",
    command: "env --split-string='GIT_DIR=/abs/checkout/.git git config user.name j'",
  },
  {
    label: "an assignment before and after the command word: the last one wins",
    command: "GIT_DIR=/a git GIT_DIR=/b config user.name j",
    name: "GIT_DIR",
    value: "/b",
    dyn: false,
  },
  {
    label: "a later simple command of a chain carries its own assignment",
    command: "git status && GIT_DIR=/a/.git git config user.name j",
    name: "GIT_DIR",
    value: "/a/.git",
    dyn: false,
  },
  {
    label: "a keyword before the assignment does not hide it",
    command: "if GIT_DIR=/a/.git git config user.name j; then :; fi",
    name: "GIT_DIR",
    value: "/a/.git",
    dyn: false,
  },
  {
    label: "an assignment inside a shell body",
    command: "bash -c 'GIT_DIR=/a/.git git config user.name j'",
    name: "GIT_DIR",
    value: "/a/.git",
    dyn: false,
  },
  {
    label: "a variable value stays dynamic rather than becoming the variable's text",
    command: "GIT_DIR=$V git config user.name j",
    name: "GIT_DIR",
    value: "$V",
    dyn: true,
  },
  {
    label: "env -i clears what the assignment would have said: its target is unknowable",
    command: "env -i GIT_DIR=/a/.git git config user.name j",
    name: "GIT_DIR",
    value: "",
    dyn: true,
  },
  {
    label: "a wrapper other than env resets the environment, so the assignment is not delivered",
    command: "sudo GIT_DIR=/a/.git git config user.name j",
  },
  {
    label: "an unrelated variable is no assignment for the resolver",
    command: "FOO=1 git config user.name j",
  },
];
