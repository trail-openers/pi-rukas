/**
 * headless-driver-verbs — where a driver verb sits in a word list (#2797).
 *
 * The predicate in `headless-driver-command.ts` decides WHAT a driver call is;
 * this module answers the one positional question it needs: given the word after
 * the program, is that word the verb, once the program's own flags have been
 * stepped over? It is split out along the seam AGENTS.md §12 asks for, and both
 * files stay Pi-free so the table test drives them directly.
 *
 * ## Why a flag before the verb cannot end the search
 *
 * `pi-rukas-headless --json work-lean 5` starts the work driver exactly as
 * `pi-rukas-headless work-lean 5 --json` does: `main()` reads `argv[0]` as the verb
 * only to dispatch (`work` is that verb's identical second key, so either spelling
 * reaches the same entry), and a caller may put its switches anywhere. A finder that
 * stopped at the first `-` refused one spelling and passed the other, which is
 * how a flag hid the call. So every flag is stepped over, and a flag whose operand
 * is the following word ({@link CLI_VALUE_FLAGS}) steps over that too — an unknown
 * flag is still skipped, because a leading `-` is the one structural fact a guard
 * can rely on, and a new switch must not be able to hide a verb behind itself.
 *
 * ## The one read that dispatches before the verb
 *
 * `--capabilities` is the exception, and the exception is what the ENTRY does:
 * `main()` looks at `argv[0]`, and for `--capabilities` prints the capability
 * document and returns before any repository, network or verb dispatch. So a
 * leading `--capabilities` means no verb is ever reached, whatever follows it, and
 * the command stays open. `--help`/`-h` are NOT that exception — the entry has no
 * help dispatch of its own, so the word behind them is the verb it will dispatch,
 * and `pi-rukas-headless --help plan` is a plan run with a stray flag. Anywhere
 * but first, even `--capabilities` is just a flag, which is why
 * `pi-rukas-headless --json --capabilities work` refuses just as `work-lean` does.
 */
import { isDriverVerb } from "./headless-driver-command.ts";

/**
 * The driver's own operand-taking flags — the words that can never be a verb.
 *
 * Mirrored from the per-verb value specs of the verb modules — deliberately a
 * literal, because this module is the Pi-free leaf the child guard loads and it
 * must not import the verb layer (whose graph reaches the driver itself). What
 * the CLI actually publishes is pinned from the other side: A10 of
 * `test-headless-driver-guard.ts` asserts every flag the verbs publish is either
 * stepped over here or a known switch, so a new operand-taking flag reddens that
 * row rather than hiding a call. A flag listed here that is really a switch costs
 * nothing (its operand is then a non-verb word, which is a pass either way); a
 * missed operand costs a real miss, because that operand then sits in verb
 * position while the CLI takes `argv[0]` as the verb —
 * `pi-rukas-headless --unprepared work-lean 5` is the run `work-lean 5` and the guard has
 * to read it that way (`work` and `work-lean` are the same verb, and the guard reads
 * whichever word the caller typed).
 */
export const CLI_VALUE_FLAGS = new Set([
  // work-lean (`WORK_LEAN_VALUE_FLAGS`, and the caller's verify options of #2806).
  "--merge",
  "--spec-intake",
  // #2929 — the head to adopt; its operand is a rev, never a verb, so the finder steps over it.
  "--adopt",
  "--verify-full",
  "--verify-test",
  "--verify-roster",
  "--test-dir",
  "--test-glob",
  "--timeout",
  "--unprepared",
  "--required-outputs",
  // plan / research / lens-review / wiki.
  "--file",
  "--type",
  "--context",
  "--reviewed-digest",
  // #3220 — a caller's template for the planned body; its operand is a path, never a verb.
  "--template",
  // #3222 — the request as approved; its operand is a path, never a verb.
  "--original",
  "--issue",
  "--resume",
  "--answer",
  "--tier",
  "--base",
  "--head",
  "--since",
  "--pr",
  "--out",
  // merge-audit / merge-check operand flags not already listed above.
  "--branch",
  "--limit",
  "--from",
  "--ticket",
  "--ci",
  "--check",
  "--evidence",
  "--fix-round",
  "--recheck",
]);

/** The word position the driver's verb sits in, after the program's own flags. */
export function verbPosition(argv: readonly string[], first: number): number | undefined {
  let at = first;
  let reads = false;
  while (at < argv.length) {
    const word = argv[at] ?? "";
    if (word === "--") {
      at++;
      break;
    }
    if (word.startsWith("-")) {
      if (at === first && word === "--capabilities") reads = true;
      const flag = word.split("=")[0] ?? "";
      at += !word.includes("=") && CLI_VALUE_FLAGS.has(flag) ? 2 : 1;
      continue;
    }
    break;
  }
  // A leading read flag means the entry answers and exits; a verb behind it is
  // text the CLI never reaches.
  return reads ? undefined : at;
}

/**
 * Whether the word in verb position is a driver verb, once the program's own flags
 * have been stepped over (see {@link verbPosition}).
 *
 * A candidate that carries whitespace is a quoted run the segmenter hands back
 * whole, and bash cannot exec it as a program or read it as a verb. A candidate
 * still carrying QUOTES is a run whose quoting the layer above has not finished
 * peeling — the beyond-cap scan is the reader for that text, never a positional
 * verb test that would be guessing at what the shell runs.
 */
export function verbAt(argv: readonly string[], k: number): string | undefined {
  const at = verbPosition(argv, k + 1);
  if (at === undefined) return undefined;
  const next = argv[at];
  if (next === undefined || next.includes(" ") || next.includes("'") || next.includes('"')) {
    return undefined;
  }
  return isDriverVerb(next) ? next : undefined;
}
