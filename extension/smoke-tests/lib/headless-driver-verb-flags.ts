/**
 * The flag lists the headless driver's entry publishes, per verb — the mirror of
 * the capability contract's `verbs[*].flags` used by the guard's flag table
 * (#2797).
 *
 * DERIVED from the same constants the entry itself parses with, so a flag the CLI
 * publishes cannot be missing here without a compile-time break, and the table
 * test asserts this record's key set equals the published verb set. A flag the
 * guard's verb finder does not know is still skipped (a leading `-` is the one
 * structural fact a guard can rely on), but a VALUE flag it does not know leaves
 * its operand in verb position — which is why the value lists below are carried
 * explicitly rather than guessed.
 */
import { AGENTS_MD_FLAGS } from "../../src/headless/agents-md.ts";
import { ASK_FLAGS } from "../../src/headless/ask.ts";
import { LENS_REVIEW_FLAGS } from "../../src/headless/lens-review.ts";
import { MERGE_AUDIT_FLAGS } from "../../src/headless/merge-audit.ts";
import { MERGE_CHECK_FLAGS } from "../../src/headless/merge-check.ts";
import { PLAN_FLAGS } from "../../src/headless/plan.ts";
import { RESEARCH_FLAGS } from "../../src/headless/research.ts";
import { WIKI_FLAGS } from "../../src/headless/wiki.ts";
import { WORK_LEAN_FLAGS, WORK_LEAN_VALUE_FLAGS } from "../../src/headless/work-lean.ts";

/** Every published flag of every verb, as the entry publishes it. */
export const VERB_FLAGS: Record<string, readonly string[]> = {
  work: WORK_LEAN_FLAGS,
  plan: PLAN_FLAGS,
  ask: ASK_FLAGS,
  research: RESEARCH_FLAGS,
  "agents-md": AGENTS_MD_FLAGS,
  "lens-review": LENS_REVIEW_FLAGS,
  "merge-audit": MERGE_AUDIT_FLAGS,
  "merge-check": MERGE_CHECK_FLAGS,
  "work-lean": WORK_LEAN_FLAGS,
  wiki: WIKI_FLAGS,
};

/**
 * The operand-taking flags: the ones whose NEXT word is the flag's value and so
 * can never be the verb. `work`'s `--timeout` (parseHeadlessArgs), `work-lean`'s
 * published value list, and every `plan` / `research` / `lens-review` / `wiki` /
 * `merge-audit` / `merge-check` flag that is not a published boolean — an unknown flag is skipped as a flag
 * either way, so over-listing a switch costs nothing and under-listing one hides
 * the call behind its operand. Every name here is a word the guard's own
 * `CLI_VALUE_FLAGS` (`src/headless-driver-verbs.ts`) steps over — A10 of
 * `test-headless-driver-guard.ts` asserts the guard's flag table covers every
 * flag published here, which is what pins the two lists together.
 */
const TURN_FLAG_NAMES = ["--start", "--resume", "--answer", "--retry", "--confirm"] as const;

/** A published flag whose value is the following word (anything not a switch). */
const isValue = (flag: string, bools: readonly string[]): boolean => !bools.includes(flag);

export const VERB_VALUE_FLAGS: readonly string[] = [
  ...new Set<string>([
    "--timeout",
    ...WORK_LEAN_VALUE_FLAGS,
    ...PLAN_FLAGS.filter((f) => isValue(f, ["--dry-run", "--json", ...TURN_FLAG_NAMES])),
    ...ASK_FLAGS.filter((f) => isValue(f, ["--json"])),
    ...RESEARCH_FLAGS.filter((f) => isValue(f, ["--json"])),
    ...LENS_REVIEW_FLAGS.filter((f) => isValue(f, ["--json", "--full"])),
    ...MERGE_AUDIT_FLAGS.filter((f) => isValue(f, ["--json", "--report"])),
    ...MERGE_CHECK_FLAGS.filter((f) => isValue(f, ["--json"])),
    ...WIKI_FLAGS.filter((f) => isValue(f, ["--json", "--full", "--raw"])),
  ]),
];

/** The switches that take no operand: every published flag minus the value flags. */
export const VERB_BOOL_FLAGS: readonly string[] = [
  ...new Set(
    Object.values(VERB_FLAGS)
      .flat()
      .filter((f) => !VERB_VALUE_FLAGS.includes(f)),
  ),
];
