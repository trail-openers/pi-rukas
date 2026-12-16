#!/usr/bin/env bun
/**
 * The committed `.pi/work.json` is a gate's text, so it rots the way a gate's
 * text rots: quietly. `verify.test` sat at `bun run {file}`, which asks bun
 * for a package.json SCRIPT named after the test file — no repo has one — and
 * `verify.fast` had lost the smoke-tree typecheck AGENTS.md §1 prescribes.
 * Neither failure announced itself; the commands just did less than they
 * claimed.
 *
 * So this file asserts the committed bytes against the SAME definitions the
 * loader uses (`validateTestRunner` from `src/lean/config.ts`, imported rather
 * than restated — a test that re-spells the rules is the second source of
 * truth this exists to prevent), and assembles the fast tier from the one
 * pinned compiler spelling the driver itself exports (`LOCAL_TSC_CMD`, the
 * #1414 fix) plus the biome step, then asserts the committed string EQUALS
 * that assembly. Nothing here reads `AGENTS.md`: the §1 gate is what these
 * commands are, not a copy of prose this file would then be duplicating.
 *
 * The bytes are read with `git show HEAD:.pi/work.json`, not the working
 * file: that is the read `loadWorkConfig` performs, and judging a different
 * read from the one the driver makes is how a gate starts passing on bytes
 * nothing ever runs.
 *
 * It is deliberately separate from `test-verify-cmd-no-bare-bunx.ts`: that
 * file is already at the §12 line cap, so a second concern belongs in its own
 * module rather than in a squeeze.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateTestDir, validateTestGlob } from "../src/lean/config-test-location.ts";
import { LeanConfigError, WORK_CONFIG_FILE, validateTestRunner } from "../src/lean/config.ts";
import { renderRosterCommand } from "../src/lean/verify-roster-command.ts";
import { fullTierSatisfiedBy } from "../src/lean/verify-suite-command.ts";
import { LOCAL_TSC_CMD } from "../src/work-driver-cap-checkpoint-typecheck.ts";
import { withEnv } from "./lib/env-scope.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..");
/**
 * The path literal the always-run predicate reads this file by.
 *
 * `textReadingTests` classifies a test as a READER — a member of the always-run
 * set — only when a lexed string literal (or a `path.join`/`resolve` argument)
 * names a repository path. Everything else here reached the file through an imported
 * constant, and the only `.pi/work.json` in it was the prose of this header —
 * which the predicate's lexer correctly ignores, and which therefore made the
 * file look like it reads no repository text at all. It was dropped from the set
 * and stopped running on a develop round that changed the config.
 *
 * So the name is spelled here, in a literal, and it is the string the `git show`
 * below passes: not a decorative copy that can rot away from what is read.
 */
const COMMITTED = ".pi/work.json";
/**
 * The same bytes through the other read a repository file can be read by.
 *
 * The predicate above requires a READ as well as a path literal: `spawnSync` is
 * not one of the calls it counts (`git show` is not a file read it can see the
 * target of), so the literal alone still left this file out. The working tree
 * is NOT what this gate judges — the `git show` below is, and remains the only
 * source of the bytes asserted — this read exists to prove the literal names a
 * file that is really there, which is a thing a gate reading at a ref should
 * state anyway rather than assume.
 */
function committedOnDisk(): string {
  return readFileSync(path.join(REPO_ROOT, COMMITTED), "utf8");
}
/** Imported, not re-spelled: the name this gate reads must be the one loaded. */
const WORK_CONFIG_PATH = WORK_CONFIG_FILE;
assert(WORK_CONFIG_PATH === COMMITTED, "the gate reads the file the loader names");

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

interface WorkJson {
  version?: unknown;
  autoMerge?: unknown;
  verify?: Record<string, unknown>;
}
/**
 * The committed bytes, the way the loader reads them: `git show <ref>:<path>`
 * with cwd at the repo root, argv form, no shell. A working-tree read would
 * judge an edit nobody has committed — and the loader never runs it. The
 * loader's own path constant is the argument, so this gate reads the file
 * `loadWorkConfig` reads rather than a copy of its name.
 */
function committedText(ref: string): string {
  const ran = spawnSync("git", ["show", `${ref}:${COMMITTED}`], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 30_000,
    maxBuffer: 1024 * 1024,
  });
  if (ran.error !== undefined || ran.status !== 0) {
    const why =
      ran.error?.message ??
      (typeof ran.stderr === "string" ? ran.stderr.trim() : String(ran.status));
    console.error(`✗ ${WORK_CONFIG_PATH} is NOT readable at ${ref} (${why})`);
    process.exit(1);
  }
  return ran.stdout;
}

const raw = committedText("HEAD");
// The working-tree read is a CROSS-CHECK, not the judged source: if the two
// disagree somebody has an uncommitted edit to the config, and the gate's verdict
// on HEAD would describe bytes nobody is running against. Loud, then continue to
// judge the committed bytes as always.
if (committedOnDisk() !== raw) {
  console.error(
    `✗ ${COMMITTED} differs in the working tree from HEAD — judge the committed bytes only after committing the edit`,
  );
}

let parsed: WorkJson | undefined;
let parseFailure: string | undefined;
try {
  parsed = JSON.parse(raw) as WorkJson;
  assert(true, `${WORK_CONFIG_PATH} is valid JSON`);
} catch (err) {
  parseFailure = (err as Error).message;
  console.error(`✗ ${WORK_CONFIG_PATH} is not valid JSON: ${parseFailure}`);
  exit = 1;
}

if (parsed === undefined) {
  // A file that will not parse has nothing left to judge: the summary below
  // still prints (a run that died mid-way looks different from one that read
  // nothing), and the exit code is the one `assert` already set.
  console.log(exit === 0 ? "\nCommitted lean work config is pinned." : "\nFAILED");
  process.exit(exit);
}
const config: WorkJson = parsed;

assert(config.version === 1, "version is 1 — the value loadWorkConfig requires");
// The land step reads this, so the pin means something now: an absent field
// folds to false in `loadWorkConfig`, and `land` refuses on anything but a
// literal `true`. It is pinned to `true` because THAT is this project's
// committed state — the operator's grant, recorded in AGENTS.md §9 ("LLMs are
// allowed to squash merge PRs/MRs"), which the land step's own authority model
// reads. The gate judges the committed bytes, so a run cannot grant itself the
// merge by editing the working tree, and canary "flipped to false" below is what
// keeps this from being an assertion that merely agrees with whatever is there.
assert(config.autoMerge === true, "autoMerge is true (the land step reads it when it lands)");

const verify = config.verify ?? {};
const fast = verify.fast;
const test = verify.test;

assert(typeof fast === "string" && fast.length > 0, "verify.fast is a non-empty string");
assert(typeof test === "string" && test.length > 0, "verify.test is a non-empty string");

// ------------------------------------------- verify.test: run the FILE, not a script

if (typeof test === "string") {
  assert(
    validateTestRunner(test) === undefined,
    `validateTestRunner accepts verify.test (got: ${validateTestRunner(test) ?? "accepted"})`,
  );
  // `bun run X` looks X up among package.json SCRIPTS; the file is not one, so
  // the runner silently resolves nothing the way its author meant. `bun X`
  // executes the file. The bug is invisible from the exit code alone, which is
  // exactly why it is pinned here rather than left to a human reading the JSON.
  assert(
    !/\bbun\s+run\s+\{file\}/.test(test),
    "verify.test does not route the file through `bun run` (a package.json script lookup)",
  );
  assert(/^bun\s+\{file\}$/.test(test), "verify.test is exactly `bun {file}`");
}

// ------------------------------- verify.testDir / verify.testGlob: the CI-visible pair
//
// #1883: the acceptance tests a lean run freezes are tests OF THE PROJECT, so
// they have to land where the project's own CI already looks. This repo's CI
// runs `extension/smoke-tests/test-*.ts`, and that is what these two fields now
// say. The pair is asserted exactly, not "some directory": a config that points
// the adversary at a folder nothing runs would freeze tests no CI ever executes
// — a gate that silently stops being a gate, the same shape `verify.test` had
// when it said `bun run {file}`.
const TEST_DIR_EXACT = "extension/smoke-tests";
const TEST_GLOB_EXACT = "test-*.ts";
const testDir: string | undefined = verify.testDir as string | undefined;
const testGlob: string | undefined = verify.testGlob as string | undefined;

assert(
  testDir === TEST_DIR_EXACT,
  `verify.testDir is exactly \`${TEST_DIR_EXACT}\` — the folder this project's CI runs (got: ${testDir === undefined ? "absent" : testDir})`,
);
assert(
  testGlob === TEST_GLOB_EXACT,
  `verify.testGlob is exactly \`${TEST_GLOB_EXACT}\` — the naming convention this project's tests follow (got: ${testGlob === undefined ? "absent" : testGlob})`,
);
// Imported, not re-spelled: if the loader's own validator rejects the committed
// pair, every prompt and every boundary check downstream is dead config.
assert(
  validateTestDir(TEST_DIR_EXACT) === undefined && validateTestGlob(TEST_GLOB_EXACT) === undefined,
  "the committed pair is one the loader itself accepts",
);
// The runner still resolves the frozen path: `verify.test` is `bun {file}` and
// the frozen path is repo-relative, so the file the adversary wrote in the
// configured folder is executable from the worktree root by that command alone.
assert(
  typeof test === "string" &&
    testDir !== undefined &&
    test.includes("{file}") &&
    /^bun\s+\{file\}$/.test(test),
  "verify.test still names the file, so a frozen test in testDir runs by repo-relative path",
);
// A frozen test in the configured folder must be a name the project's CI picks
// up — otherwise the pair is configured and the gate still never runs.
assert(
  typeof testDir === "string" &&
    typeof testGlob === "string" &&
    existsSync(path.join(REPO_ROOT, testDir, testGlob.replace("*", "lean-spec"))) === true,
  `an example test named by the pair (${testDir}/${testGlob?.replace("*", "lean-spec")}) exists in this repo`,
);
// ------------------------------------------- verify.fast: the whole of the local gate

/**
 * The two typecheck invocations, assembled from the single pinned launcher
 * spelling the driver itself exports (`LOCAL_TSC_CMD`, the #1414 fix) rather
 * than re-typed here. A test that re-spells `node node_modules/typescript/bin/tsc`
 * is the second source of truth this suite exists to prevent. The src project
 * is AGENTS.md §1's typecheck and the smoke tree is the one `.pi/verify-cmd`
 * adds; the pair below, with biome, is the real gate, stated once.
 */
const TYPECHECK_SRC = `${LOCAL_TSC_CMD} --noEmit -p tsconfig.json`;
const TYPECHECK_SMOKE = `${LOCAL_TSC_CMD} --noEmit -p tsconfig.smoke-tests.json`;
/** The vipune fixtures under their REQUIRED arm, the whole-suite check they replaced. */
const VIPUNE = "PI_ENSEMBLE_VIPUNE_REQUIRED=1 bun smoke-tests/test-vipune-capability.ts";

/** The one spelling the committed file must match, character for character. */
const FAST_EXACT = `cd extension && ${TYPECHECK_SRC} && ${TYPECHECK_SMOKE} && ${VIPUNE} && bun run check`;

/** `verify.full` is the roster command verbatim, so the tier's words equal the head run's. */
const FULL_EXACT = "bash extension/smoke-tests/lib/lean-roster.sh {dir} {report}";

if (typeof fast === "string") {
  // EXACT equality, not "contains": a substring check passed while the file
  // ran the three commands in a different order (biome first, so a lint
  // violation cost the whole 10-minute bound before the cheap checks answered)
  // and while it carried a fourth command nobody chose.
  assert(
    fast === FAST_EXACT,
    `verify.fast is exactly \`${FAST_EXACT}\` (got: ${fast === undefined ? "absent" : fast})`,
  );
  // #1414/#1118: a tsc routed through a launcher resolved a GLOBAL TypeScript
  // on one host, printed usage, and exited 0 — a gate that judged nothing.
  assert(
    !/\b(bunx|bun\s+x|npx|yarn|pnpm)\s+[^\n]*\btsc\b/.test(fast),
    "verify.fast runs every tsc through the project's own compiler, never a launcher",
  );
}

// Every `smoke-tests/<file>.ts` the pinned tiers name must exist under
// extension/. #3048 deleted test-memory-brief.ts while #3047 pinned it into
// verify.fast: the FAST_EXACT equality still passed (both sides re-spelled the
// dead path) and CI never runs verify.fast, so only this row can say a pinned
// smoke-test path is a path nothing can run. Placeholders (`{dir}`, `{report}`)
// never match the token shape; the roster script itself is checked like any
// other path it names.
{
  const tierStrings = [verify.fast, verify.full].filter((s): s is string => typeof s === "string");
  const smokePaths = new Set<string>();
  for (const s of tierStrings) {
    for (const m of s.matchAll(/smoke-tests\/[^\s"'&;|]+\.ts/g)) smokePaths.add(m[0]);
  }
  const missing = [...smokePaths].filter((p) => !existsSync(path.join(REPO_ROOT, "extension", p)));
  assert(
    missing.length === 0 && smokePaths.size > 0,
    `every smoke-tests path named by verify.fast / verify.full exists under extension/ (${String(smokePaths.size)} named${missing.length > 0 ? `; missing: ${missing.join(", ")}` : ""})`,
  );
}

const full = verify.full;
assert(
  full === FULL_EXACT,
  `verify.full is exactly \`${FULL_EXACT}\` — the roster run standing in for the whole-suite tier (got: ${full === undefined ? "absent" : full})`,
);

// ─── the roster head run IS the full tier, and its list is the suite ─────────
//
// `verify.full` is the roster command verbatim, so the predicate's word-for-word
// comparison is what makes a green roster head stand in for the tier. Asked of the
// OLD compound tier it answers false, which is the difference this config change is.
// With the operand switch off the answer is false even for the new string, so the
// arm is pinned rather than left ambient.
{
  const WT = path.join(os.tmpdir(), "pi-rukas-lean-full-tier-pin");
  const rosterCmd =
    typeof verify.roster === "string" ? verify.roster : "undefined-not-a-roster";
  await withEnv({ PI_ENSEMBLE_LEAN_FULL_TIER_OPERAND: "1" }, async () => {
    const rendered = renderRosterCommand(verify, WT);
    assert(!("reason" in rendered), "the committed roster config renders a command");
    if ("reason" in rendered) return;
    assert(
      fullTierSatisfiedBy(typeof full === "string" ? full : undefined, rendered, { failed: [] }, WT),
      "the real predicate: a green roster head run satisfies the committed verify.full",
    );
    assert(
      !fullTierSatisfiedBy(typeof full === "string" ? full : undefined, rendered, { failed: ["x"] }, WT),
      "the real predicate: a roster head that failed a test satisfies nothing",
    );
    // The tier this config replaced is NOT satisfied: the roster's word list is not the
    // old compound command's, so an un-migrated config still pays for the full suite.
    const COMPOUND = `cd extension && ${TYPECHECK_SRC} && cd .. && bun run check && cd extension && ${VIPUNE} && { files=$(ls "$PWD"/smoke-tests/test-*.ts | grep -v -- '-live[.]ts$'); [ -n "$files" ] || { echo "verify-cmd-full: no offline smoke tests enumerated, refusing to pass an empty suite" >&2; exit 1; }; } && bash smoke-tests/lib/verify-loop.sh --jobs-from-host $files`;
    assert(
      !fullTierSatisfiedBy(COMPOUND, rendered, { failed: [] }, WT),
      "the compound tier this config replaced is not satisfied by the roster's head run",
    );
    // The roster script enumerates its files by a literal `ls … | grep …` line of its own;
    // that line is extracted from its bytes and executed, so the gate judges the command the
    // script would run, not a copy of it. The comparison is with the full-suite enumeration
    // the driver's old tier ran, by sorted basenames — names, not a count: the suite grows
    // every PR and a pinned number rots on the first one.
    const scriptText = readFileSync(
      path.join(REPO_ROOT, "extension", "smoke-tests", "lib", "lean-roster.sh"),
      "utf8",
    );
    const enumeration =
      "ls smoke-tests/test-*.ts | grep -v -- '-live[.]ts$'";
    assert(
      scriptText.includes(enumeration),
      "lean-roster.sh carries its own offline-suite enumeration, verbatim",
    );
    const list = (cmd: string): string[] => {
      const ran = spawnSync("bash", ["-c", cmd], {
        cwd: path.join(REPO_ROOT, "extension"),
        encoding: "utf8",
        timeout: 30_000,
      });
      return ran.status === 0 ? ran.stdout.split("\n").filter((l) => l !== "").sort() : [];
    };
    const basenames = (l: string[]): string[] => l.map((f) => path.basename(f));
    const fullList = list(`ls smoke-tests/test-*.ts | grep -v -- '-live[.]ts$'`);
    assert(
      scriptText.includes(enumeration) &&
        basenames(fullList).length > 0 &&
        JSON.stringify(basenames(list(enumeration))) === JSON.stringify(basenames(fullList)),
      `lean-roster.sh's own enumeration is today's full-suite offline smoke tests (${String(basenames(fullList).length)} files)`,
    );
    assert(rosterCmd.includes("lean-roster.sh"), "verify.roster names the roster script");
  });
}

// ------------------------------------------------------- canaries: the gate can fail

/**
 * How many rules a candidate text breaks. `-1` says the text never reached the
 * rules because it is not JSON: a mutation that breaks the syntax would
 * otherwise "pass" every canary by breaking the gate's own input, and the
 * loop below refuses that answer rather than counting it as a rule failure.
 */
function check(text: string): number {
  let obj: WorkJson;
  try {
    obj = JSON.parse(text) as WorkJson;
  } catch {
    return -1;
  }
  const v = obj.verify ?? {};
  const f = v.fast;
  const t = v.test;
  const td = v.testDir;
  const tg = v.testGlob;
  const fu = v.full;
  let n = 0;
  if (obj.version !== 1) n++;
  // The rot direction is "the grant went missing", not "the grant was made":
  // this project granted the merge, and `land` reads the field. A config that
  // lost `true` (or dropped the field to the false default) is the failure this
  // rule catches.
  if (obj.autoMerge !== true) n++;
  if (typeof f !== "string" || f.length === 0) n++;
  else if (f !== FAST_EXACT) n++;
  if (typeof fu !== "string" || fu.length === 0) n++;
  else if (fu !== FULL_EXACT) n++;
  if (typeof t !== "string" || t.length === 0) n++;
  else if (/\bbun\s+run\s+\{file\}/.test(t) || validateTestRunner(t) !== undefined) n++;
  // #1883 — the pair the adversary is aimed at. Absent, or pointing at a folder
  // outside the project's own test convention, is a rule no CI enforces.
  if (typeof td !== "string" || td !== TEST_DIR_EXACT) n++;
  if (typeof tg !== "string" || tg !== TEST_GLOB_EXACT) n++;
  return n;
}

const GOOD = JSON.stringify({
  version: 1,
  autoMerge: true,
  verify: {
    fast: FAST_EXACT,
    full: FULL_EXACT,
    test: "bun {file}",
    testDir: TEST_DIR_EXACT,
    testGlob: TEST_GLOB_EXACT,
  },
});

/**
 * The three shapes #1907 found, plus the two the exact-equality assert exists
 * for: the lint step moving ahead of the typechecks (a substring check let it
 * through), and `autoMerge` flipping true (nothing reads it today, so nothing
 * else would say so).
 */
const SWAPPED = GOOD.replace(
  `"${FAST_EXACT}"`,
  `"cd extension && bun run check && ${TYPECHECK_SRC} && ${TYPECHECK_SMOKE}"`,
);
const MUTATIONS: Array<[string, string]> = [
  ["verify.test back to `bun run {file}`", GOOD.replace('"bun {file}"', '"bun run {file}"')],
  ["verify.fast without the smoke-tree typecheck", GOOD.replace(` && ${TYPECHECK_SMOKE}`, "")],
  [
    "verify.fast without the required vipune fixtures",
    GOOD.replace(` && ${VIPUNE}`, ""),
  ],
  [
    "verify.full back to the compound full-suite command",
    GOOD.replace(`"${FULL_EXACT}"`, `"cd extension && ${TYPECHECK_SRC} && cd .. && bun run check"`),
  ],
  ["version bumped to 2", GOOD.replace('"version":1', '"version":2')],
  ["autoMerge flipped to false", GOOD.replace('"autoMerge":true', '"autoMerge":false')],
  ["verify.fast with biome moved first", SWAPPED],
  // #1883: the adversary writes wherever the config says, so a config that lost
  // the pair (or points at a folder this project's CI never runs) freezes tests
  // nothing executes — invisible rot, exactly the class this file exists for.
  ["verify.testDir removed", GOOD.replace(',"testDir":"extension/smoke-tests"', "")],
  ["verify.testGlob removed", GOOD.replace(',"testGlob":"test-*.ts"', "")],
  [
    "verify.testDir pointed outside the project's test folder",
    GOOD.replace('"testDir":"extension/smoke-tests"', '"testDir":"tests"'),
  ],
  [
    "verify.testGlob a name CI would skip",
    GOOD.replace('"testGlob":"test-*.ts"', '"testGlob":"spec-*.ts"'),
  ],
];

if (check(GOOD) !== 0) {
  console.error(`✗ GATE-BROKEN: the fixed shape reported ${check(GOOD)} failure(s), expected 0`);
  exit = 1;
} else console.log("✓ canary the fixed shape: 0 failure(s)");

for (const [label, text] of MUTATIONS) {
  // A mutation that did not change the text tests nothing: the replace that
  // silently missed its target would report "0 failures, expected 1" and read
  // as a broken rule rather than a canary that never mutated anything.
  if (text === GOOD) {
    console.error(`✗ GATE-BROKEN: canary ${label} did not change the text (mutation missed)`);
    exit = 1;
    continue;
  }
  const n = check(text);
  if (n === -1) {
    console.error(`✗ GATE-BROKEN: canary ${label} produced text that is not JSON`);
    exit = 1;
    continue;
  }
  if (n === 1) console.log(`✓ canary ${label}: ${n} failure(s)`);
  else {
    console.error(`✗ GATE-BROKEN: canary ${label} expected 1 failure, got ${n}`);
    exit = 1;
  }
}

// The invalid-JSON path answers -1 so a canary cannot pass on unreadable bytes.
const unparseable = check("{ not json");
if (unparseable === -1)
  console.log("✓ canary unparseable text is reported as -1, not a rule count");
else {
  console.error(`✗ GATE-BROKEN: unparseable text reported ${unparseable} instead of -1`);
  exit = 1;
}

console.log(exit === 0 ? "\nCommitted lean work config is pinned." : "\nFAILED");
process.exit(exit);
