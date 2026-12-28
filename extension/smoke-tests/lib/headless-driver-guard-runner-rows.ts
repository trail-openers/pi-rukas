/**
 * #2797 — the runner/flag rows of the headless driver guard table (hole 2).
 *
 * Split out of `headless-driver-guard-tables.ts` along the seam the size cap
 * forces (AGENTS.md §12): the generators are data, the tables file is what both
 * guard tests read.
 *
 * The runner fronts an adversarial battery reached through a runner subcommand or
 * a loader flag between the interpreter and the entry file. Every runner, every
 * form its own subcommand takes, every flag that swallows a loader operand, each
 * paired with every driver verb the table covers — so a flag the matcher fails to
 * step over reddens one row per verb, not one row total.
 */

import { CLI_FILE, CLI_PATH, ENTRY_DIR } from "./headless-driver-guard-fronts.ts";
import type { RefuseRow } from "./headless-driver-guard-tables.ts";

/** Every runner spelling that can sit between a shell body and the entry file. */
const RUNNER_FORMS: Array<[label: string, prefix: string]> = [
  ["bun run", "bun run"],
  ["bun x", "bun x"],
  ["bunx", "bunx"],
  ["npx tsx", "npx tsx"],
  ["npx --yes tsx", "npx --yes tsx"],
  ["npx", "npx"],
  ["pnpm dlx", "pnpm dlx"],
  ["yarn dlx", "yarn dlx"],
  ["node --import tsx", "node --import tsx"],
  ["node -r ts-node/register", "node -r ts-node/register"],
  ["node --loader x", "node --loader x"],
  ["node --env-file .env", "node --env-file .env"],
  ["node -p 1", "node -p 1"],
  ["node --project ts.json", "node --project ts.json"],
  ["deno run --allow-all", "deno run --allow-all"],
  ["bun --bun", "bun --bun"],
  ["bun --preload ./x.ts", "bun --preload ./x.ts"],
  ["tsx --tsconfig t.json", "tsx --tsconfig t.json"],
  ["ts-node -T", "ts-node -T"],
  ["deno run -A", "deno run -A"],
  // The same flags in their `=`-joined spelling, which is ONE word and takes no
  // operand of its own.
  ["node --import=tsx", "node --import=tsx"],
  ["node --loader=x", "node --loader=x"],
  ["node -r=ts-node/register", "node -r=ts-node/register"],
  ["bun --preload=./x.ts", "bun --preload=./x.ts"],
  ["tsx --tsconfig=t.json", "tsx --tsconfig=t.json"],
  ["node --env-file=.env", "node --env-file=.env"],
];

/**
 * The index of the entry file a runner word list is about to execute is a step
 * over an UNKNOWN flag's operand that the matcher cannot know the arity of. A list
 * of known value flags can never be the bound: it stepped over the flag by one
 * word, its operand landed in program position, and the entry behind it was never
 * tested. Every runner, every flag its own CLI really takes plus two flags this
 * harness invented, and the two-flag form that asks the question twice.
 */
const UNKNOWN_FLAG_RUNNERS: Array<[label: string, runner: string]> = [
  ["bun", "bun"],
  ["node", "node"],
  ["deno run", "deno run"],
  ["tsx", "tsx"],
  ["ts-node", "ts-node"],
];

const UNKNOWN_OPERAND_FLAGS: Array<[flag: string, operand: string]> = [
  ["--cwd", "/tmp"],
  ["--conditions", "dev"],
  ["--origin", "http://x"],
  ["--title", "pi"],
  ["--config", "d.json"],
  ["--import-map", "m.json"],
  ["--jsx-factory", "h"],
  ["--jsx-fragment", "f"],
  ["--force-unheard-of", "zz"],
];

/** The verbs the cross products cover, with the issue number each carries. */
const VERB_ARGS = [
  ["work", "5"],
  ["plan", "4"],
  ["merge-audit", "--branch main --limit 2"],
  ["merge-check", "--base main --head feature"],
] as const;

/** Every runner / entry-spelling / verb cell, plus the same product behind `sudo`. */
export function runnerFlagRows(): RefuseRow[] {
  const rows: RefuseRow[] = [];
  for (const [verb, arg] of VERB_ARGS) {
    for (const [label, prefix] of RUNNER_FORMS) {
      for (const [entry, tag] of [
        [CLI_PATH, ""],
        [`/repo/${ENTRY_DIR}/${CLI_FILE}`, " ∥ absolute"],
        [`./${ENTRY_DIR}/${CLI_FILE}`, " ∥ relative"],
      ] as const) {
        rows.push([`${label} ‖ ${verb}${tag}`, `${prefix} ${entry} ${verb} ${arg}`, verb]);
      }
    }
  }
  // A wrapper in front of the runner is the same act behind two layers.
  for (const [verb, arg] of VERB_ARGS) {
    for (const [label, prefix] of RUNNER_FORMS) {
      rows.push([`sudo ∥ ${label} ∥ ${verb}`, `sudo ${prefix} ${CLI_PATH} ${verb} ${arg}`, verb]);
    }
  }
  for (const [verb, arg] of VERB_ARGS) {
    for (const [runnerLabel, runner] of UNKNOWN_FLAG_RUNNERS) {
      for (const [flag, operand] of UNKNOWN_OPERAND_FLAGS) {
        rows.push([
          `${runnerLabel} ${flag} ‖ ${verb}`,
          `${runner} ${flag} ${operand} ${CLI_PATH} ${verb} ${arg}`,
          verb,
        ]);
      }
      // Two leading unknown flags, each carrying an operand: the first decision
      // cannot settle the second, so the walk has to make it again.
      rows.push([
        `${runnerLabel} two unknown flags ‖ ${verb}`,
        `${runner} --alpha a --beta b ${CLI_PATH} ${verb} ${arg}`,
        verb,
      ]);
    }
  }
  return rows;
}
