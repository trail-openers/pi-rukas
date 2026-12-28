/**
 * #2797 — the UNQUOTED `-c` payload rows of the headless driver guard table.
 *
 * Split out of `headless-driver-guard-tables.ts` along the seam the size cap
 * forces (AGENTS.md §12): the generators are data, the tables file is what both
 * guard tests read, and this file is the arm of the product whose payload a shell
 * never executes.
 *
 * ## What the shell actually runs here
 *
 * With an UNQUOTED operand the shell takes only the FIRST word after `-c` as its
 * script and the rest become `$0`/`$1`…, so nothing in these rows starts a driver
 * verb: a verb-less driver run prints usage and exits refused. The guard still
 * refuses the reading that joins all the words into one script, as defence in
 * depth — that refusal over-refuses a shape that cannot start a verb, which is the
 * direction a guard may fail. These rows are what pins the refusal: without them
 * the joined reading is unpoliced and a future change can drop it silently.
 *
 * Generated rather than hand-written for the same reason as the quoted cross
 * product in the tables file: no cell of the product is a special case.
 */

import { CLI_PATH, HEADLESS_BIN, PI_RUKAS_BIN } from "./headless-driver-guard-fronts.ts";
import type { RefuseRow } from "./headless-driver-guard-tables.ts";

/** The wrappers a row generator puts in front of the shell rather than the driver. */
const UNQUOTED_WRAPPERS: Array<[label: string, prefix: string]> = [
  ["none", ""],
  ["sudo", "sudo"],
  ["env", "env"],
  ["timeout", "timeout 5"],
];

/** The shells whose `-c`/`-lc` operand the rows split across words. */
const UNQUOTED_SHELL_FLAGS: Array<[shell: string, flag: string]> = [
  ["bash", "-c"],
  ["sh", "-c"],
  ["zsh", "-c"],
  ["dash", "-c"],
  ["ksh", "-c"],
  ["bash", "-lc"],
];

/** The three driver fronts an unquoted payload can name, with their label tag. */
const UNQUOTED_FORMS: Array<[front: string, tag: string]> = [
  [HEADLESS_BIN, "bin"],
  [`bun ${CLI_PATH}`, "entry"],
  [`${PI_RUKAS_BIN} run`, "run"],
];

/** Every wrapper / shell / flag / front cell, for the verbs the table covers. */
export function unquotedPayloadRows(): RefuseRow[] {
  const rows: RefuseRow[] = [];
  for (const [verb, arg] of [
    ["work", "5"],
    ["plan", "4"],
    ["merge-audit", "--branch main --limit 2"],
    ["merge-check", "--base main --head feature"],
  ] as const) {
    for (const [wrapperLabel, wrapper] of UNQUOTED_WRAPPERS) {
      for (const [shell, flag] of UNQUOTED_SHELL_FLAGS) {
        const lead = wrapper === "" ? "" : `${wrapper} `;
        for (const [front, tag] of UNQUOTED_FORMS) {
          rows.push([
            `unquoted § ${wrapperLabel} § ${shell} ${flag} § ${tag}`,
            `${lead}${shell} ${flag} ${front} ${verb} ${arg}`,
            verb,
          ]);
        }
      }
    }
  }
  return rows;
}
