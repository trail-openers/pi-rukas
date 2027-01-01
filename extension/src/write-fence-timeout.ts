/** Duration operands accepted by timeout and gtimeout wrappers. */

import type { Word } from "./write-fence-bash-lex.ts";

export const DURATION = /^\d+(?:\.\d+)?[smhd]?$/;

/** Skip a duration after a timeout wrapper's options. */
export function skipTimeoutDuration(name: string, args: readonly Word[], at: number): number {
  if ((name === "timeout" || name === "gtimeout") && DURATION.test(args[at]?.text ?? ""))
    return at + 1;
  return at;
}
