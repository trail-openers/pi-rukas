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

/**
 * Whether a run ended because its runner could not start: exit 126 or 127, or exit 1 whose ONLY output
 * is the interpreter's launcher line for a module `command` runs with `-m`
 * (`/usr/bin/python: No module named pytest`). A runner that started says more than that line, so an
 * import error raised inside the check is never read as one.
 */
export function runnerCouldNotStart(command: string, exit: number | null, output: string): boolean {
  if (exit === 126 || exit === 127) return true;
  const line = /^[^:\n]+: No module named ([\w.]+)$/.exec(output.trim());
  return (
    exit === 1 &&
    line !== null &&
    [...command.matchAll(/(?:^|\s)-m\s*([\w.]+)/g)].some((m) => m[1] === line[1])
  );
}

/** `file` as one shell word: a check's command is a shell string. */
const shellWord = (file: string): string =>
  /^[\w@%+=:,./-]+$/.test(file) ? file : `'${file.replaceAll("'", "'\\''")}'`;

/**
 * `prove` the finding by the reviewer's command, and once more by the project's runner when the one
 * run in `runs` (the evidence `prove` records into) could not start its runner.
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
  const command = renderTestCommand(runner, shellWord(finding.check));
  if (command === finding.command) return own;
  finding.reviewerCommand = finding.command;
  finding.command = command;
  return prove();
}
