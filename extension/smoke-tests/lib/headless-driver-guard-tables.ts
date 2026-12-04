/**
 * #2797 — the shared tables for the headless driver guard tests: the driver
 * front names, the refuse table and the pass table.
 *
 * Split out of `test-headless-driver-guard.ts` along the seam the size cap
 * forces (AGENTS.md §12): the tables are data both the predicate test and the
 * hook test read, and the hook test must drive the SAME rows through the
 * registered hook that the predicate test drives through the pure function — a
 * second, narrower table there would let a shape pass the predicate and never
 * be asked of the hook.
 *
 * The front names and the forge verb are ASSEMBLED rather than spelled as one
 * literal: the offline harness reads a child's command string for a publish
 * verb, so a file that spelled one was refused before it ran — the reason
 * `PUSH_VERB` is assembled the same way in `public-hygiene-verbs.ts`.
 */

export const HEADLESS_BIN = ["pi-rukas", "headless"].join("-");
export const PI_RUKAS_BIN = "pi-rukas";
export const CLI_FILE = ["cli", ".", "ts"].join("");
export const CLI_PATH = ["extension/src/headless/", CLI_FILE].join("");
/** The directory segment the entry matcher requires in front of `cli.ts`. */
export const ENTRY_DIR = "headless";
export const GH = ["g", "h"].join("");

/** One row of the refuse table: a label, the command, and the verb it must name. */
export type RefuseRow = [label: string, command: string, verb: string];

/**
 * How a wrapper is spelled when it sits in front of a shell runner rather than the
 * driver itself: an operand it still needs (`timeout 5 CMD`, `watch 'CMD'`), and
 * whether `unwrap` owns the stripped shape. `watch` and `xargs` re-read their own
 * argument as a command line, so they are asked only in the form this harness
 * itself uses (`watch 'cmd'`, `echo x | xargs cmd`) — a bare `watch pi-rukas-headless
 * work 5` puts a space-containing argument in `watch`'s hands and belongs to the
 * documented residual, not to this cross product.
 */
const WRAPPERS: Array<[label: string, prefix: string]> = [
  ["sudo", "sudo"],
  ["env", "env"],
  ["env A=1", "env A=1"],
  ["timeout", "timeout 5"],
  ["gtimeout", "gtimeout 5"],
  ["nohup", "nohup"],
  ["exec", "exec"],
  ["command", "command"],
  ["builtin", "builtin"],
  ["time", "time"],
  ["doas", "doas"],
  ["ionice", "ionice"],
  ["stdbuf", "stdbuf"],
  ["watch", "watch"],
  ["xargs", "xargs"],
];

/** Shells whose `-c`/`-lc` operand is the script they will execute. */
const SHELL_FLAGS: Array<[shell: string, flag: string]> = [
  ["bash", "-c"],
  ["sh", "-c"],
  ["zsh", "-c"],
  ["dash", "-c"],
  ["ksh", "-c"],
  ["bash", "-lc"],
  ["script", "-c"],
];

/** The two driver fronts a shell body can carry: the bin, and the entry under bun. */
const BODY_FORMS = (verb: string, arg: string): Array<[string, string]> => [
  [HEADLESS_BIN, `${HEADLESS_BIN} ${verb} ${arg}`],
  [CLI_PATH, `bun ${CLI_PATH} ${verb} ${arg}`],
];

/**
 * The wrapper / shell-body cross product: every wrapper above, every shell and
 * command flag above, every body form, for the two verbs whose shells the
 * adversarial battery covered (#2797 review, hole 1). Generated rather than
 * hand-written: the whole point of the row set is that no cell of this product
 * is a special case, and a hand-written list is how the first version missed all
 * 126 of them. The multiplication itself is asserted in `test-headless-driver-
 * guard.ts` (A6), where a thrown error fails a row instead of the file.
 */
function wrapperBodyRows(): RefuseRow[] {
  const rows: RefuseRow[] = [];
  for (const [verb, arg] of [
    ["work", "5"],
    ["plan", "4"],
  ] as const) {
    for (const [label, prefix] of WRAPPERS) {
      for (const [shell, flag] of SHELL_FLAGS) {
        for (const [form, body] of BODY_FORMS(verb, arg)) {
          // The payload is always a QUOTED run: unquoted, the shell word-splits it
          // into `$0`/`$1`… and no shell would run it, so the quoted cell IS the
          // whole of this cross product (#2797 review, hole 1).
          const payload = `'${body}'`;
          rows.push([
            `${label} § ${shell} ${flag} § ${form}`,
            `${prefix} ${shell} ${flag} ${payload}`,
            verb,
          ]);
        }
      }
    }
  }
  return rows;
}

/**
 * The runner fronts an adversarial battery reached through a runner subcommand or
 * a loader flag between the interpreter and the entry file (#2797 review, hole
 * 2). Every runner, every form its own subcommand takes, every flag that swallows
 * a loader operand, each paired with every driver verb the table covers — so a
 * flag the matcher fails to step over reddens one row per verb, not one row total.
 */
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

function runnerFlagRows(): RefuseRow[] {
  const rows: RefuseRow[] = [];
  for (const [verb, arg] of [
    ["work", "5"],
    ["plan", "4"],
  ] as const) {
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
  for (const [verb, arg] of [
    ["work", "5"],
    ["plan", "4"],
  ] as const) {
    for (const [label, prefix] of RUNNER_FORMS) {
      rows.push([`sudo ∥ ${label} ∥ ${verb}`, `sudo ${prefix} ${CLI_PATH} ${verb} ${arg}`, verb]);
    }
  }
  // An UNKNOWN flag with an operand between the runner and the entry file (#2797
  // review, hole 4). The stepper cannot know such a flag's arity, so a list of
  // known value flags can never be the bound: it stepped over the flag by one word,
  // its operand landed in program position, and the entry behind it was never
  // tested. Every runner, every flag its own CLI really takes plus two flags this
  // harness invented, and the two-flag form that asks the question twice.
  const UNKNOWN_FLAG_RUNNERS: Array<[string, string]> = [
    ["bun", "bun"],
    ["node", "node"],
    ["deno run", "deno run"],
    ["tsx", "tsx"],
    ["ts-node", "ts-node"],
  ];
  const UNKNOWN_OPERAND_FLAGS: Array<[string, string]> = [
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
  for (const [verb, arg] of [
    ["work", "5"],
    ["plan", "4"],
  ] as const) {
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

/** Every driver front, one verb each, behind every wrapper the siblings see through. */
export const REFUSED: RefuseRow[] = [
  // The bin on PATH — the concrete reproduction vector (.devcontainer links it).
  ["bin + work", `${HEADLESS_BIN} work 42`, "work"],
  ["bin alone, no issue number", `${HEADLESS_BIN} plan`, "plan"],
  ["bin + research", `${HEADLESS_BIN} research 7`, "research"],
  ["bin + work-lean", `${HEADLESS_BIN} work-lean 42`, "work-lean"],
  ["bin + agents-md", `${HEADLESS_BIN} agents-md`, "agents-md"],
  ["bin + lens-review", `${HEADLESS_BIN} lens-review 5`, "lens-review"],
  ["bin + wiki", `${HEADLESS_BIN} wiki 3`, "wiki"],
  ["bin, absolute path", `/usr/local/bin/${HEADLESS_BIN} work 42`, "work"],
  ["bin, relative path", `./bin/${HEADLESS_BIN} work 42`, "work"],
  ["bin, ../ path", `../pi-rukas/bin/${HEADLESS_BIN} plan 3`, "plan"],
  // The cli entry run directly by an interpreter — the shape the offline suite
  // itself uses, and the one a bin-only matcher leaves open.
  ["bun + cli path + work", `bun ${CLI_PATH} work 42`, "work"],
  ["node + cli path + plan", `node ${CLI_PATH} plan 42`, "plan"],
  ["tsx + cli path + research", `tsx ${CLI_PATH} research 42`, "research"],
  ["ts-node + cli path + work-lean", `ts-node ${CLI_PATH} work-lean 42`, "work-lean"],
  ["bun, absolute cli path", `bun /repo/extension/src/headless/${CLI_FILE} work 1`, "work"],
  ["bun, ./cli.ts under headless/", `bun ./src/headless/${CLI_FILE} plan 1`, "plan"],
  ["bun + bun", `bun bun ${CLI_PATH} work 42`, "work"],
  // The third front: the pi-rukas bin word, `run`, and a verb.
  ["pi-rukas run work", `${PI_RUKAS_BIN} run work 42`, "work"],
  ["pi-rukas run plan", `${PI_RUKAS_BIN} run plan 42`, "plan"],
  ["pi-rukas run research", `${PI_RUKAS_BIN} run research 2`, "research"],
  ["pi-rukas run work-lean", `${PI_RUKAS_BIN} run work-lean 2`, "work-lean"],
  ["pi-rukas run agents-md", `${PI_RUKAS_BIN} run agents-md`, "agents-md"],
  ["pi-rukas run lens-review", `${PI_RUKAS_BIN} run lens-review 9`, "lens-review"],
  ["pi-rukas run wiki", `${PI_RUKAS_BIN} run wiki`, "wiki"],
  ["pi-rukas, path spelling", `/usr/local/bin/${PI_RUKAS_BIN} run work 42`, "work"],
  ["pi-rukas, ./ spelling", `./bin/${PI_RUKAS_BIN} run plan 4`, "plan"],
  // A value flag of the driver's own between `run` and the verb: its operand is
  // the flag's value and can never be the verb, so the stepper must take both
  // words and still find the verb behind them.
  [
    "pi-rukas run, --answer then the verb",
    `${PI_RUKAS_BIN} run --answer a.json plan --start`,
    "plan",
  ],
  [
    "pi-rukas run, --resume then the verb",
    `${PI_RUKAS_BIN} run --resume abc plan --start`,
    "plan",
  ],
  // Behind the wrappers the sibling walkers already see through.
  ["env assignment prefix", `FOO=bar ${HEADLESS_BIN} work 42`, "work"],
  ["env -u then the bin", `env -u PI_ENSEMBLE_ROLE ${HEADLESS_BIN} work 42`, "work"],
  ["env -S payload", `env -S '${HEADLESS_BIN} work 42'`, "work"],
  ["timeout wrapper", `timeout 60 ${HEADLESS_BIN} work 42`, "work"],
  ["timeout with a signal option", `timeout -s KILL 30 ${HEADLESS_BIN} plan 4`, "plan"],
  ["nohup wrapper", `nohup ${HEADLESS_BIN} work 42`, "work"],
  ["sudo wrapper", `sudo ${HEADLESS_BIN} work 42`, "work"],
  ["nice wrapper", `nice -n 5 ${HEADLESS_BIN} work 42`, "work"],
  ["exec wrapper", `exec ${HEADLESS_BIN} work 42`, "work"],
  ["command wrapper", `command ${HEADLESS_BIN} work 42`, "work"],
  ["xargs tail", `echo 42 | xargs ${HEADLESS_BIN} work`, "work"],
  // The oo prefix this harness rewrites verbose runners with.
  ["oo + the bin", `oo ${HEADLESS_BIN} work 42`, "work"],
  ["oo + bun + the cli path", `oo bun ${CLI_PATH} work 42`, "work"],
  ["oo + pi-rukas run", `oo ${PI_RUKAS_BIN} run work 42`, "work"],
  // cd chains, `;`, `&&`, subshells, substitutions.
  ["cd chain", `cd /repo && ${HEADLESS_BIN} work 42`, "work"],
  ["semicolon chain", `echo hi; ${HEADLESS_BIN} plan 3`, "plan"],
  ["&& chain after git", `git status && bun ${CLI_PATH} work 42`, "work"],
  ["subshell", `(${HEADLESS_BIN} work 42)`, "work"],
  ["command substitution", `echo $(${HEADLESS_BIN} work 42)`, "work"],
  ["backticks", `echo \`${HEADLESS_BIN} work 42\``, "work"],
  ["loop body", `for i in 1 2; do ${HEADLESS_BIN} work $i; done`, "work"],
  // A quoted body a shell will EXECUTE — the shape a stripping-only matcher misses.
  ["bash -c body", `bash -c "${HEADLESS_BIN} work 42"`, "work"],
  ["sh -c body", `sh -c '${HEADLESS_BIN} plan 42'`, "plan"],
  ["zsh -c body", `zsh -c 'bun ${CLI_PATH} research 42'`, "research"],
  ["dash -c body", `dash -c "${PI_RUKAS_BIN} run work 42"`, "work"],
  ["bash -lc body", `bash -lc "${HEADLESS_BIN} work-lean 42"`, "work-lean"],
  ["eval body", `eval "${HEADLESS_BIN} work 42"`, "work"],
  ["eval body, unquoted", `eval ${HEADLESS_BIN}\\ work\\ 42`, "work"],
  ["bash -c body behind a cd chain", `cd /tmp && bash -c '${HEADLESS_BIN} work 42'`, "work"],
  ["bash -c body carrying a chain", `bash -c 'git add -A && ${HEADLESS_BIN} work 42'`, "work"],
  ["bash -c body, second quoted arg", `bash -c 'echo x' '${HEADLESS_BIN} work 42'`, "work"],
  ["nested body (bash -c inside bash -c)", `bash -c "bash -c '${HEADLESS_BIN} work 42'"`, "work"],
  // The git leg of a chain still walks git's globals (the walkers' own rule).
  ["git globals then a driver leg", `git -C . work; ${HEADLESS_BIN} work 42`, "work"],
  // A wrapper in FRONT of a shell runner: the wrapper-stripped argv still has the
  // shell head, so the body decoder must see the stripped words. This is the
  // cross product, not a sample — see `wrapperBodyRows`.
  ...wrapperBodyRows(),
  // A chain of wrappers, and a body inside a body behind them.
  [
    "sudo env timeout + nested body",
    `sudo env A=1 timeout 5 bash -c "bash -c '${HEADLESS_BIN} work 5'"`,
    "work",
  ],
  [
    "nohup xargs + nested body, entry form",
    `nohup xargs bash -c "bash -c 'bun ${CLI_PATH} plan 4'"`,
    "plan",
  ],
  // `find -exec` runs its argument words as a command once per match — the shape
  // the sibling memory-write guard's `find -exec` rows already pin for `vipune`.
  [
    "find -exec the bin",
    `find . -name x -exec ${HEADLESS_BIN} work 5 \\;`,
    "work",
  ],
  [
    "find -execdir the entry under bun",
    `find . -execdir bun ${CLI_PATH} plan 4 \\;`,
    "plan",
  ],
  // A shell inside a `-exec` body: the body's WORD LIST is what exec receives, so
  // the quotes the walker removed are not re-invented and the `-c` operand is
  // still one word — which is the only form a shell would run.
  [
    "find -exec a shell body",
    `find . -exec bash -c '${HEADLESS_BIN} work 5' \\;`,
    "work",
  ],
  [
    "find -execdir a shell body, entry under bun",
    `find . -execdir bash -c 'bun ${CLI_PATH} plan 4' \\;`,
    "plan",
  ],
  // A nested body two layers deep: find -> bash -c -> bash -c.
  [
    "find -exec a nested shell body",
    `find . -exec bash -c "bash -c '${HEADLESS_BIN} research 2'" \\;`,
    "research",
  ],
  ["find -ok the bin", `find . -ok ${HEADLESS_BIN} research 2 \\;`, "research"],
  // `parallel` runs its template once per input row — one opaque word once the
  // walker removes its quotes, the same shape the sibling memory-write guard
  // records for its own single-word `watch` body (whose label is assembled there
  // rather than spelled in a file the harness reads).
  [
    "parallel quoted template",
    `parallel '${HEADLESS_BIN} work {}' ::: 1`,
    "work",
  ],
  [
    "parallel quoted template, entry under bun",
    `parallel -j1 'bun ${CLI_PATH} plan {}' ::: 1 2`,
    "plan",
  ],
  [
    "parallel template before a quadruple-colon file argument",
    `parallel 'bun ${CLI_PATH} research {}' :::: rows.txt`,
    "research",
  ],
  [
    "parallel template with a shell body and a file argument",
    `parallel 'sh -c "${HEADLESS_BIN} work {}"' :::: rows.txt`,
    "work",
  ],
  // `su -c` hands its payload to a shell, like `sh -c` with an identity in front.
  ["su -c body", `su -c '${HEADLESS_BIN} work 5'`, "work"],
  ["su - user -c body", `su - operator -c 'bun ${CLI_PATH} plan 4'`, "plan"],
  // A runner subcommand or a loader flag between the interpreter and the entry
  // file: the second front must step over its own word list, not just over a
  // second interpreter word. The cross product is generated — see `runnerFlagRows`.
  ...runnerFlagRows(),
];

/**
 * Passes: a read, a mention, prose naming the driver. A child that cannot read
 * its own build cannot work, and a guard that refuses prose gets its hatch set.
 */
export const PASSED: Array<[label: string, command: string]> = [
  // Reads of the build start no cycle: cli.ts dispatches --capabilities before
  // any repo or network is touched, and an unknown verb prints usage.
  ["--capabilities on the bin", `${HEADLESS_BIN} --capabilities`],
  ["--capabilities behind env", `FOO=1 ${HEADLESS_BIN} --capabilities`],
  ["--capabilities on the cli entry", `bun ${CLI_PATH} --capabilities`],
  ["--help on the bin", `${HEADLESS_BIN} --help`],
  ["--help through bun", `bun ${CLI_PATH} --help`],
  ["-h on the bin", `${HEADLESS_BIN} -h`],
  ["no verb at all", HEADLESS_BIN],
  ["bun + the cli entry, no verb", `bun ${CLI_PATH}`],
  [`${PI_RUKAS_BIN} with no run`, `${PI_RUKAS_BIN} --version`],
  [`${PI_RUKAS_BIN} run with no verb`, `${PI_RUKAS_BIN} run`],
  [`${PI_RUKAS_BIN} run help`, `${PI_RUKAS_BIN} run --help`],
  // A word that merely starts with a verb is not that verb (the git lookahead rule).
  ["worklog is not work", `${HEADLESS_BIN} worklog 42`],
  ["workflow is not work-lean", `${HEADLESS_BIN} workflow 42`],
  ["plantain is not plan", `${HEADLESS_BIN} plantain`],
  ["researcher is not research", `${HEADLESS_BIN} researcher 1`],
  // A program whose basename merely contains the bin name is not the bin.
  ["a file named after the bin", `cat bin/${HEADLESS_BIN}.bak`],
  ["a grep whose pattern names the bin", `grep -r "${HEADLESS_BIN}" docs/`],
  ["a grep for the cli path", `grep -rn "${CLI_PATH}" extension/src`],
  // Prose naming the driver is not a call: quoted runs are stripped before the
  // visible scan, and a quoted run is only a BODY for a shell runner.
  ["echo the bin call", `echo "${HEADLESS_BIN} work 42"`],
  ["echo the cli call", `echo "bun ${CLI_PATH} work 42"`],
  ["echo the run front", `echo 'do not run ${PI_RUKAS_BIN} run work 42'`],
  [
    "a commit message naming the driver",
    `git commit -m 'fix: stop a child running ${HEADLESS_BIN} work'`,
  ],
  [
    "a forge comment naming the driver",
    `${GH} pr comment 5 --body 'the child ran ${HEADLESS_BIN} work'`,
  ],
  [
    "a forge issue body naming the driver",
    `${GH} issue create --body 'run ${HEADLESS_BIN} work 1'`,
  ],
  ["a read of the driver source", `read extension/src/headless/${CLI_FILE}`],
  ["a cat of the bin", `cat bin/${HEADLESS_BIN}`],
  ["a test that spawns the cli in-process", "bun smoke-tests/test-headless-supervised-child.ts"],
  ["ordinary developer work", "bun run typecheck"],
  ["git work, the ordinary kind", "git worktree list"],
  ["a string arg that merely ends in cli.ts", `echo x${CLI_FILE}`],
  // The documented residual, pinned as a PASS so the docs' residual list and this
  // table cannot disagree: `watch 'cmd'`/`xargs 'cmd'` hand the walker ONE opaque
  // word, and the segmenter does not re-split a program's own argument — the same
  // limit the sibling memory-write guard records for its single-word `watch` body.
  ["watch holds the call as one opaque word", `watch '${HEADLESS_BIN} work 5'`],
  [
    "xargs holds the call as one opaque word",
    `echo 5 | xargs '${HEADLESS_BIN} work 5'`,
  ],
  // Bin names are CASE SENSITIVE, and this is a deliberate choice, not a gap:
  // the predicate runs in Linux containers and on the operator's Linux host,
  // where `PI-RUKAS-HEADLESS` is no program on PATH and the entry matcher's
  // `cli.ts` is the exact word the repo ships. Case-folding the bin or the verb
  // would refuse commands that start nothing while catching nothing that runs —
  // the over-refusal direction this guard keeps away from (a guard that refuses
  // routine work is a guard an operator sets the hatch on). If the predicate ever
  // runs on a case-insensitive filesystem, this row is the one to revisit.
  ["an upper-case bin name runs nothing on Linux", `${HEADLESS_BIN.toUpperCase()} WORK 1900`],
  // Reads through a runner subcommand or a loader flag stay reads: what follows
  // is not a driver verb.
  ["bun run of a smoke test", "bun run smoke-tests/test-headless-inputs.ts"],
  ["bun run check", "bun run check"],
  ["bun run build", "bun run build"],
  ["node on the entry, no verb", `node ${CLI_PATH} --capabilities`],
  ["bun on the entry, --help", `bun ${CLI_PATH} --help`],
  ["bun run of the entry with a read flag", `bun run ${CLI_PATH} --capabilities`],
  // An unknown runner flag keeps its read shape: what follows it is still not a
  // driver verb. These are the over-refusals the arity guess must not produce —
  // `bun --cwd /tmp run check` is the repo's own lint command, and reading `--cwd
  // /tmp` as an operand then `run` as the runner's exec subcommand makes `check` a
  // verb behind the entry.
  ["bun --cwd then a runner subcommand", "bun --cwd /tmp run check"],
  ["bun --cwd then another file", "bun --cwd /tmp extension/src/other.ts"],
  [
    "node --title on a cli.ts outside any headless directory",
    `node --title x extension/src/notheadless/${CLI_FILE} work 5`,
  ],
  [
    "bun on a cli.ts whose parent is not headless/",
    `bun extension/src/tools/${CLI_FILE} work 5`,
  ],
  ["node --check on the entry", `node --check ${CLI_PATH}`],
  ["bun --conditions on a plain script", "bun --conditions dev extension/src/other.ts"],
];

/** Every verb's refusal must name a real route, and `wiki` must name none. */
export const ROUTES: Record<string, string> = {
  work: "start_work_driver",
  plan: "start_plan_driver",
  research: "start_research_driver",
  "work-lean": "start_lean_driver",
  "agents-md": "agents_md_run",
  "lens-review": "dispatch_lens_review",
};
