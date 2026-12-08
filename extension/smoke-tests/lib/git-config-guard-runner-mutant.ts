/**
 * lib/git-config-guard-runner-mutant — the #2880 mutant of the env option WALK.
 *
 * Mutants 7-10 of `git-config-guard-env-mutant.ts` narrow which spellings of the split-string
 * flag the detector can see. This one narrows something the shipped rule depends on before any
 * flag is asked of: the walk from the front of a simple command to `env`, which carried its own
 * list of zero-operand runners and stopped at every wrapper that takes an operand of its own.
 * The two lists — this walk's, and the classifier strip's — disagreed in the permissive
 * direction, which is the miss the wave's deletion closed. It is a separate module because the
 * question it asks is about the walk and not the flag, and the pair sits at the file-size cap.
 */

import { gitConfigWriteCall, gitCalls } from "../../src/git-config-write-classify.ts";
import type { GitCallFound } from "../../src/git-config-write-classify.ts";
import { resolveTarget } from "../../src/git-config-target.ts";
import { throwIfNotShaped } from "./git-config-guard-shape.ts";
import { NOT_JUDGED, contextOf, shippedExecutor } from "./git-config-guard-mutant.ts";

/**
 * Mutant 11 — the front-of-command walk carried its own list of zero-operand runners.
 *
 * The true pre-wave shape of `envOwnWords`: it stepped over `command`, `builtin`, `exec`,
 * `nohup`, `sudo`, `doas`, `nice`, `setsid`, `time` and `watch` — the runners that take no
 * operand of their own — and STOPPED at the first word that is any other wrapper, because its
 * own list did not name `timeout 10`, `stdbuf -o0`, `ionice -c3`, `xargs -I@`, `watch -n 1`,
 * `busybox` or `firejail`. Meeting one, it answered "not an env call" and the rule never saw
 * the flag behind it — while the classifier's strip walked past the same wrapper, landed on the
 * payload word as the head, and reported ZERO git calls. Two lists of the same wrappers,
 * disagreeing in the permissive direction, which is the miss the wave's deletion closes.
 *
 * The mutant reproduces that WALK rather than hiding a flag: the shipped detector, classifier and
 * resolver all keep running, and only the words the pre-fix reader ever reached are asked of them.
 * A command with no unlisted wrapper in it — a flag behind `sudo`, `nohup` or a bare `command`,
 * or behind no wrapper at all — is asked of the whole command and stays refused, so the red is
 * the wrappers the pre-fix list lacked and not no guard.
 */
export function gitCallsWithZeroOperandRunnerWalk(command: string): GitCallFound[] {
  throwIfNotShaped();
  const at = firstUnlistedRunner(command);
  if (at === undefined) return gitCalls(command);
  // The pre-fix walk stopped at this word, so the shipped scan never saw a word in front of it
  // — including the flag env would have read. Reading the words from the wrapper onward is that
  // answer: its head is `env`, its option prefix no longer carries the flag, and the classifier
  // reports no git call at all while real `env` split the operand and execed it. The shipped
  // detector and resolver both keep running, so a call whose prefix the pre-fix walk DID read —
  // behind a runner its list carried, or behind no wrapper at all — is asked of the whole command
  // and stays refused. A mutant that cleared everything would be no guard, not the pre-fix shape.
  return gitCalls(command.slice(at) + " env");
}

/**
 * Where the pre-fix walk stopped: the offset of the first wrapper its list did not carry, or
 * undefined when the command carries none. Each pattern takes the wrapper together with the
 * operand the walk stopped AT — a valued option and its value, or `timeout`'s duration — because
 * that operand is what made the wrapper a stop for the pre-fix list and not a step over.
 */
function firstUnlistedRunner(command: string): number | undefined {
  const OPEN = /(?:^|\s)(?:timeout|gtimeout)\s+(?:\d+(?:\.\d+)?[smhd]?|(?:-s|-k|--signal|--kill-after)\s+\S+)(?:\s+(?:\d+(?:\.\d+)?[smhd]?|(?:-s|-k|--signal|--kill-after)\s+\S+))*/;
  const VALUED = /(?:^|\s)(?:stdbuf|watch|ionice)\s+(?:-\w\S*|--[\w-]+(?:\s+\S+)?)(?:\s+(?:-\w\S*|--[\w-]+(?:\s+\S+)?))*/;
  const XARGS = /(?:^|\s)xargs\s+-\w\S*(?:\s+-\w\S*)*/;
  const BARE = /(?:^|\s)(?:busybox|firejail|strace|ltrace|unshare|chroot|nsenter|caffeinate)(?=\s)/;
  let at: number | undefined;
  for (const re of [OPEN, VALUED, XARGS, BARE]) {
    const m = re.exec(command);
    if (m === null) continue;
    // A match at the very start has nothing before it to drop; elsewhere the word before the
    // wrapper is the last thing the pre-fix walk stepped over, so it stays in what it read.
    const cut = m.index === 0 ? 0 : m.index + 1;
    if (at === undefined || cut < at) at = cut;
  }
  return at;
}

/**
 * The shipped predicate over the zero-operand-runner walk: the rows behind an operand-carrying
 * wrapper that the pre-fix shape cleared, with the shipped resolver and predicate doing the
 * rest. Faithful to that shape, a word the narrowed scan could not read was no flag and no
 * refusal — the rule's dynamic arm is part of what the walk failing to reach env removed.
 */
export async function judgeWithZeroOperandRunnerWalk(
  command: string,
  cwd: string,
  main: string,
): Promise<{ refused?: { reason: string; token: string } }> {
  throwIfNotShaped();
  const ask = shippedExecutor();
  for (const call of gitCallsWithZeroOperandRunnerWalk(command)) {
    if (call.unlexable) continue;
    if (gitConfigWriteCall(call.args).verdict !== "write") continue;
    const r = await resolveTarget(call, cwd, ask, process.env, contextOf(main));
    if (r.answer === "outside") continue;
    return {
      refused: {
        reason: r.why ?? "refused",
        token: r.answer === "inside" ? "git config/remote" : NOT_JUDGED,
      },
    };
  }
  return {};
}
