/**
 * lean-direct-proof-runner — the project's own test runner in the direct proof review (#2751): shown
 * to the reviewer, and run in place of a command whose own runner could not start.
 *
 * A reviewer often states a bare `python -m pytest <check>` where that python has no pytest, so the
 * check never starts and its finding proves nothing. The driver knows a command that starts: the
 * configured `verify.test`. The reviewer's command always goes first; only when its first run was a
 * LAUNCHER failure ({@link runnerCouldNotStart}) is the check run with the project's runner instead.
 *
 * The replacement is made on the finding itself: every holder (the stated list, the verdicts, the
 * path notes, the evidence) is keyed by that object, and the base run, the fix loop's brief and its
 * rounds all read `finding.command`, so one command is used everywhere. The reviewer's own stays in
 * `reviewerCommand`, which the record keeps as `command` beside `commandUsed` and `runnerFallback`.
 */
import type { ProofRunRecord } from "./lean-direct-proof-record.ts";
import type { ProofFinding, ProofVerdict } from "./lean-direct-proof-review-checks.ts";
import { validateTestRunner } from "./lean/config.ts";
import { renderTestCommand } from "./lean/specify-proof.ts";

/** The configured runner when the config's own rules accept it (so it holds no `|` either). */
export function usableRunner(template: string | undefined): string | undefined {
  return template !== undefined && validateTestRunner(template) === undefined
    ? template
    : undefined;
}

/** What a prompt that elicits a finding's command says of the project's runner; `""` without one. */
export function runnerNote(template: string | undefined, file: string): string {
  const runner = usableRunner(template);
  return runner === undefined
    ? ""
    : ` This project runs one test file with \`${renderTestCommand(runner, file)}\`. The command in your finding must be exactly the command you ran, including any env or PATH prefix.`;
}

/** More than one simple command, or a redirection: its output cannot say which program did not start. */
const NOT_ONE_COMMAND = /[;&|<>()`\n]/;
/** The interpreter's line for a `-m` module it does not have. */
const NO_MODULE = /^(?:[^:\n]*\/)?(?:python|pypy)[\w.-]*: No module named ([\w.]+)$/;
/** The line of the shell (never of a script it ran) or of `env` for a program it could not execute;
 *  one `env` adds a hint about shebang lines. */
const NOT_EXECUTED =
  /^(?:(?:\S*\/)?(?:sh|bash|dash|ash|zsh|ksh): (?:(?:line )?\d+: )?|(?:\S*\/)?env: )['‘]?([^:\n]+?)['’]?: (?:command not found|not found|Permission denied|No such file or directory)(?:\nenv: use -\[v\]S[^\n]*)?$/;

/**
 * Whether a run ended because its runner could not start. `command` is one simple command, and the
 * run's ONLY output is the launcher's own line about a program that command names: exit 126 or 127
 * with the shell's could-not-execute line, or exit 1 with the interpreter's for the module of the
 * first `-m`. A runner that started says something else, or exits otherwise, so neither an import
 * error nor a missing tool inside the check is read as one.
 */
export function runnerCouldNotStart(command: string, exit: number | null, output: string): boolean {
  if (NOT_ONE_COMMAND.test(command)) return false;
  const said = output.trim();
  if (exit === 126 || exit === 127) {
    const program = NOT_EXECUTED.exec(said)?.[1];
    const words = command.split(/\s+/).map((w) => w.replace(/^['"]|['"]$/g, ""));
    return program !== undefined && words.includes(program);
  }
  const module = NO_MODULE.exec(said)?.[1];
  return (
    exit === 1 && module !== undefined && /(?:^|\s)-m\s*([\w.]+)/.exec(command)?.[1] === module
  );
}

/** A word of the shell string a check's command is. */
const shellWord = (word: string): string => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word}'`);

/**
 * `prove` the finding by the reviewer's command, and once more by the project's runner when the one
 * run in `runs` (the evidence `prove` records into) could not start its runner. The template is
 * quoted word by word, so the shell reads it as the argv form every other use of it is.
 */
export async function proveWithRunner(
  finding: ProofFinding,
  template: string | undefined,
  runs: readonly ProofRunRecord[],
  prove: () => Promise<ProofVerdict>,
): Promise<ProofVerdict> {
  const own = await prove();
  const runner = usableRunner(template);
  const first = runs.length === 1 ? runs[0] : undefined;
  if (
    runner === undefined ||
    first === undefined ||
    !runnerCouldNotStart(finding.command, first.exit, first.tail)
  )
    return own;
  if (finding.check.includes("'") || finding.check.startsWith("-"))
    return {
      ...own,
      why: `${own.why}; not run with the project's runner: its path holds a quote or opens with a dash`,
    };
  const command = runner
    .split(/\s+/)
    .filter((w) => w !== "")
    .map((w) => shellWord(renderTestCommand(w, finding.check)))
    .join(" ");
  if (command === finding.command) return own;
  finding.reviewerCommand = finding.command;
  finding.command = command;
  return prove();
}
