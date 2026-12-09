/**
 * lib/forge-body-transport-rig — the fakes the #2936 body-transport rows are driven
 * with, shared by `test-forge-body-transport.ts` and
 * `test-forge-body-read-back.ts` (split at the §12 size cap).
 *
 * The rig is one rule: which command is a READ (and so answered by the row the test
 * supplies for the read) and which is a WRITE (answered by the write's own reply).
 * The read-back's verdict depends entirely on that split, so the two files must not
 * carry two copies of it that can disagree — one file that answers a thread read as
 * a write turns a real disagreement into a passing row.
 */

import type { ForgeExecFn } from "../../src/forge-types.ts";

/** The pointer the field run stored: the forge's own extension-less temp path. */
export const POINTER = "@/tmp/forge-comment-Ab12Cd/body.md";
/** A body that merely mentions such a path — prose, and it must post. */
export const PROSE = "see @src/foo.ts and the note about @/tmp/x/y.md for context";
/** A mention-shaped token: no separator, so not a path. */
export const MENTION = "@reviewer";

/** Records the commands the adapter issued, and answers per rule. */
export function rig(rules: {
  /** What a write's own reply answers. */
  write: (cmd: string, argv?: string[]) => string;
  /** What a read-back answers, or throws to model an unreadable forge. */
  read: (cmd: string, argv?: string[]) => string;
}): { fn: ForgeExecFn; calls: string[] } {
  const calls: string[] = [];
  const fn: ForgeExecFn = async (cmd, o) => {
    const argv = o?.argv as string[] | undefined;
    const key = argv ? [cmd, ...argv].join(" ") : cmd;
    calls.push(key);
    const words = argv ?? cmd.split(/\s+/);
    const isRead =
      !words.includes("create") &&
      !words.includes("edit") &&
      !words.includes("comment") &&
      !words.includes("--method") &&
      !words.includes("-X") &&
      (words.includes("view") || words.some((w) => /\/notes/.test(w)));
    return { stdout: isRead ? rules.read(cmd, argv) : rules.write(cmd, argv) };
  };
  return { fn, calls };
}

/** Ran the write and got its refusal, or undefined when it posted. */
export async function refusalOf(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (e) {
    return (e as Error).message;
  }
}
