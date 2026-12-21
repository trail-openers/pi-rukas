/**
 * merge-command-gh-pair — the forge subcommand pairs the merge guard reads,
 * split out of `merge-command-word.ts` (which the 500-line cap bounds).
 *
 * Two questions, both about the pair of words bash would dispatch the CLI on,
 * and neither of them a question about the rest of the line:
 *
 *   1. `ghPair` / `tehasPair` — the `noun verb` pair, read POSITIONALLY, so a
 *      mutating verb cannot hide behind a flag the guard does not know;
 *   2. `ghPairIsNonLanding` / `ghCreationCarriesBody` / `READ_ONLY_TEHAS` —
 *      whether that pair is one that cannot land a PR (#2390 R12b), is a
 *      creation whose inline body spells a merge (#962), or is one of the
 *      tehas reads and creations the classifier excuses.
 *
 * Nothing here walks a command line beyond one segment's argv, and nothing here
 * excuses a command: the caller (`merge-command-word.ts`, or the classifier's
 * read exemption in `merge-allowlist.ts`) decides what an answer means. The
 * pair is asked BEFORE the code/runner rules of the segment, so a non-landing
 * pair is never a way round them.
 */

import { GH_NON_LANDING_PAIRS } from "./merge-command-words.ts";

/**
 * The `noun verb` pair of a `gh` invocation, POSITIONALLY: the first two words that
 * are not an option, skipping a repo selector together with its VALUE
 * (`gh -R o/r pr comment 5` → `pr comment`). A flag the guard does not know is not
 * skipped blindly — `gh --some-flag pr merge 12` hides a mutating verb behind it,
 * so a pair formed past an unknown flag is no pair at all and the command keeps
 * today's verdict rather than reaching the non-landing allowlist.
 *
 * Only `-R`/`--repo` and their glued forms take a value here, because that is the
 * one global selector this classifier reads (`gh pr merge 17 -R o/r` and
 * `gh --repo=o/r pr merge 17` are both accepted merge shapes). A `gh` invocation
 * whose command word is not literally `gh` (`hubcli`, `GH`) forms no pair: the
 * exemption never reaches past the real CLI.
 */
export function ghPair(argv: readonly string[]): string {
  if (argv[0] !== "gh") return "";
  const rest: string[] = [];
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i] ?? "";
    if (/^-R$/.test(w) || /^--repo$/i.test(w)) {
      i += 1; // the selector and its value contribute nothing to the pair
      continue;
    }
    if (/^-R=|^--repo=/i.test(w)) continue; // the glued form carries its own value
    if (w.startsWith("-")) return ""; // an option the classifier does not read
    rest.push(w);
    if (rest.length === 2) break;
  }
  return `${rest[0] ?? ""} ${rest[1] ?? ""}`.toLowerCase();
}

/** Whether a `gh` segment's subcommand pair is one that cannot land a PR. */
export function ghPairIsNonLanding(argv: readonly string[]): boolean {
  return GH_NON_LANDING_PAIRS.has(ghPair(argv));
}

/**
 * The `noun verb` pair of a `tehas-forge` invocation, POSITIONALLY like
 * `ghPair`, skipping the CLI's repo selectors together with their VALUES
 * (`tehas-forge -R o/r change list 5` → `change list`, and likewise
 * `--project o/r`) so a read under a selector answers the same pair as its
 * bare form. The tehas CLI has no glued repo form, so `-R=`/`--repo=`/
 * `--project=` are not selectors but unknown options — and as everywhere in
 * this module, a pair formed past an option the classifier does not read is
 * no pair at all, so the command keeps the verdict the grammar gives it. A
 * `tehas-forge` invocation whose command word is not literally
 * `tehas-forge` (`tf`, `TEHAS-FORGE` as a path) forms no pair: the exemption
 * never reaches past the real CLI.
 */
export function tehasPair(argv: readonly string[]): string {
  if (argv[0] !== "tehas-forge") return "";
  const rest: string[] = [];
  for (let i = 1; i < argv.length; i += 1) {
    const w = argv[i] ?? "";
    if (w === "-R" || /^--repo$/i.test(w) || /^--project$/i.test(w)) {
      i += 1; // the selector and its value contribute nothing to the pair
      continue;
    }
    if (w.startsWith("-")) return ""; // an option this classifier does not read
    rest.push(w);
    if (rest.length === 2) break;
  }
  return `${rest[0] ?? ""} ${rest[1] ?? ""}`.toLowerCase();
}

/**
 * `tehas-forge` subcommands that are genuine reads, kept by the classifier
 * (`merge-allowlist.ts`): a merge word in their arguments is prose, exactly
 * as `READ_ONLY_GH` does for `gh`. They are the CLI's own read surface
 * (`forge-tehas-commands.ts` builds against them). The merge verb (`change
 * merge`) is deliberately absent — a tehas merge must keep firing while its
 * reads stay inert — and `code merge-ways` is present because it names the
 * merge word inside a READ (the ways a change may land), which is precisely
 * why the exact-pair exemption must name it. `blueprint create` /
 * `change create` are not in this set: the classifier exempts a creation
 * only when no inline body carries a merge word.
 */
export const READ_ONLY_TEHAS = new Set([
  "change list",
  "change view",
  "change checks",
  "change diff",
  "change reviews",
  "change conversation",
  "blueprint view",
  "blueprint comments",
  "blueprint search",
  "ticket recent",
  "ticket marks",
  "ticket view",
  "code facts",
  "code merge-ways",
  "run list",
  "run view",
  "run jobs",
  "run log",
]);

/** The two flags whose VALUE is the text a creation sends to the forge. */
const BODY_FLAGS = new Set(["--body", "-b"]);

/**
 * Whether a `gh pr create` / `gh issue create` segment carries an INLINE body that
 * spells a merge (#962). The classifier's own read allowlist refuses a creation
 * with a body flag before excusing it, and the command-word rule must agree: an
 * inline `--body "… gh pr merge 12 …"` reaches the forge as the PR text, so the
 * words in it are not inert prose the way a `--body-file` name is. `--body-file`
 * and `--title` stay excusable — a file's contents are not command words and a
 * title cannot execute.
 */
export function ghCreationCarriesBody(argv: readonly string[]): boolean {
  const pair = ghPair(argv);
  if (pair !== "pr create" && pair !== "issue create") return false;
  return argv.some((w) => {
    if (BODY_FLAGS.has(w)) return true;
    const eq = w.indexOf("=");
    return eq > 0 && BODY_FLAGS.has(w.slice(0, eq));
  });
}
