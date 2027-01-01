/**
 * lib/lean-direct-fix-mutants — the fix round's four load-bearing decisions, each removed from a COPY
 * of the source and observed (#2989).
 *
 * The rows in `test-lean-direct-own-gate-fix-round.ts` show the shipped step doing the right thing. A
 * passing test proves the guard is reachable, not that anything behind it was stopped, so each mutant
 * removes ONE decision from a copy of `extension/src` and reports what the unguarded step did:
 *
 *   - `accept-tier-only` — `directGateFixSkip` gutted, so a red that names no test the base passed (a
 *     linter leg, an unexplained failure) buys a round anyway. The report is the brief the seat was
 *     handed: with the rule gone the ids are empty, which is the round nobody can justify.
 *   - `skip-the-round` — the bound forced to zero, so the run's own red ships with no round bought.
 *   - `keep-stale-record` — the re-gate after the fold rebound to the PRE-round reading, so the record
 *     the certificate, publish and review act on is the verdict of a commit the branch no longer holds.
 *   - `drop-tier-disjunct` — the tier half of the skip's test removed, so a tier the base passed no
 *     longer buys the round: the run's own tier break ships unbriefed.
 *
 * The mutants are edits to a copy: `extension/src` is loaded by jiti straight from disk and there is no
 * build to mutate, so the copy is `extension/src` (plus `package.json`, `tsconfig.json`, symlinked
 * `node_modules`) under the row's scratch dir, and the harness libs the copy drives through are copied
 * beside it. Same convention as `lib/lean-direct-branch-mutants.ts`.
 *
 * Each copy is driven by a CHILD process through a runner script written into the copy, never by an
 * `import(variable)` in this file — a non-literal specifier would make this file unlexable to the
 * changed-paths selector and cost the whole suite a fallback run.
 */
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIRECT_GATE_FIX_ROUNDS } from "../../src/lean-direct-step.ts";
import { gitTestEnv } from "./git-test-env.ts";
import type { makeAssert } from "./lean-engine-fixtures.ts";

const EXTENSION = join(fileURLToPath(new URL("..", import.meta.url)), "..");

/** The gate's record: where the roster's own newly-failing set is attached, or withheld. */
const RECORD_TAKEAWAY = "          newlyFailing: own.slice(0, NEWLY_FAILING_MAX),";
const RECORD_TAKEAWAY_TO = "          newlyFailing: [],";
/** The rule that says which red buys nobody, gutted so the step asks no question of the record. It names
 *  both oracles the round can be bought on — the roster's own newly-failing set, and the one tier the
 *  base passed — so the mutant removes the whole decision, not half of it. */
const FIX_RULE =
  '  if ((verify.newlyFailing?.length ?? 0) === 0 && verify.tierRed === undefined)\n    return "its red gate names no test the base commit passed";';
const FIX_RULE_TO = "  // mutant: the round is bought on any red";
/** The tier half of that test removed, so a tier the base passed is no oracle — the round the tier rows
 *  (#3001) buy is refused, in the shipped words, on a red the run genuinely broke. */
const FIX_RULE_TIER_ONLY_TO =
  '  if ((verify.newlyFailing?.length ?? 0) === 0)\n    return "its red gate names no test the base commit passed";';

/** Where each mutant's edit lands, as a path inside the copy. */
const MUTATION_FILE: Record<string, string> = {
  "accept-tier-only": "src/lean-direct-gate-fix-prompt.ts",
  "skip-the-round": "src/lean-direct-step.ts",
  "keep-stale-record": "src/lean-direct-step.ts",
  "drop-tier-disjunct": "src/lean-direct-gate-fix-prompt.ts",
};

/** The harness modules a copied driver imports, copied beside the copy so its specifiers resolve. The
 *  whole `smoke-tests/lib` directory: a hand-list goes stale the first time a driver gains an import, and
 *  a stale entry fails the child with a module error that reads like a mutant failure. */
const HARNESS_LIB_DIR = join(EXTENSION, "smoke-tests", "lib");

/** The shipped source's decision points, as they read today. Each mutant replaces exactly one. */
const SKIP_THE_ROUND = "  for (let round = 0; round < DIRECT_GATE_FIX_ROUNDS; round++) {";
const KEEP_STALE_RECORD =
  "      head = at;\n      verify = await askGate();\n      trace(\n        `lean/direct: fix round delivered";

/** What each mutant does to that source. */
const MUTATIONS: Record<string, { from: string; to: string }> = {
  // The record's own set and the rule that reads it are edited together, in `copyExtension`, because
  // that red has to be one the roster cannot charge the run — AC4's refusal. See that function.
  "accept-tier-only": {
    from: FIX_RULE,
    to: FIX_RULE_TO,
  },
  // The round is never bought: the shipped code still decides, and then buys nothing.
  "skip-the-round": {
    from: SKIP_THE_ROUND,
    to: "  for (let round = 0; round < 0; round++) {\n  void DIRECT_GATE_FIX_ROUNDS;",
  },
  // The re-gate after the fold is gone: the reading the return carries stays the PRE-round one, so the
  // certificate, publish and review act on the verdict of a commit the branch no longer holds.
  "keep-stale-record": {
    from: KEEP_STALE_RECORD,
    to: "      head = at;\n      trace(\n        `lean/direct: fix round delivered",
  },
  // The tier rows' round is gone: the step still refuses, still in the shipped words, on the one red the
  // tier rows stage. Same rig as `tier-buys-nothing` below, opposite verdict to the shipped row.
  "drop-tier-disjunct": {
    from: FIX_RULE,
    to: FIX_RULE_TIER_ONLY_TO,
  },
};

/** What one mutant drive read out of the run — the fields a row asserts on. */
export interface MutantRun {
  kind?: string;
  dispatches: number;
  verdict?: string;
  newlyFailing?: string[];
  prompts: string[];
  head?: string;
  /** What the state file's direct row recorded for the delivered head. */
  recordVerdict?: string;
  recordNewlyFailing?: string[];
  /** The tier the gate attributed the red to, when one decided it. */
  tierRed?: { name: string; reason: string };
  /** The child's own account when it died before answering: a mutant row's evidence IS the failure. */
  report?: string;
}

/**
 * The runners written at each copy's root — the only modules the children import.
 *
 * Every specifier in them is a literal that resolves INSIDE the copy, so the copy's step is the mutated
 * one; the driver they call is the copied harness, which imports `../../src/...` and lands in the copy too.
 * The `accept-tier-only` runner drives the project's own test GREEN — it leaves the source as the base
 * held it, with an extra file the run authored — because that row's red must be one the roster cannot
 * name: a leg that ran and failed, with no test that changed colour.
 */
const RUNNER: Record<string, string> = {
  "skip-the-round": runnerFor("{ writes: REPAIRED }"),
  "keep-stale-record": runnerFor("{ writes: REPAIRED }"), // The same red the shipped row (4a) stages — a tier leg red at head and clean at base, with the
  // per-test roster seeing no test change colour — driven through the SAME stub the shipped row uses
  // (`lib/lean-direct-gate-harness.ts`). Shipped, that red buys nobody; with the skip rule gone the
  // step buys a round on an empty list. Same rig, opposite verdict: the pair is the evidence.
  "accept-tier-only": runnerFor("{ writes: SOURCE_WRITE }", true),
  // The tier rows' rig: a tier red at head whose base probe comes back green, so the gate charges the
  // red to this run. Shipped, that red buys the round; with the tier half of the skip gone the step
  // refuses it. Same rig, opposite verdict — the pair is the evidence.
  "drop-tier-disjunct": runnerFor("{ writes: REPAIRED }", false, true),
};

/** One child's script: the build attempt breaks the project's own test, the named hand answers the round. */
function runnerFor(fixHand: string, tierOnly = false, tierRed = false): string {
  // Each name is only referenced by the hands that name it; an import no line uses would not parse.
  const imports = ['import { driveMutant } from "./smoke-tests/lib/lean-direct-gate-driver.ts";'];
  if (fixHand.includes("REPAIRED"))
    imports.push('import { REPAIRED } from "./smoke-tests/lib/lean-direct-greped-suite.ts";');
  if (tierOnly)
    imports.push('import { SOURCE_WRITE } from "./smoke-tests/lib/lean-direct-rows.ts";');
  return `${imports.join("\n")}\nconst r = await driveMutant({ turns: [${fixHand}]${tierOnly ? ", tierOnly: true" : ""}${
    tierRed ? ", tierRed: true" : ""
  } });\nprocess.stdout.write("\\u0000REPLY\\u0000" + JSON.stringify(r));\n`;
}

/**
 * Drive one mutant in a child over its own copy: the build attempt breaks the project's own test, the
 * fix round's hand repairs it, and the row reads what the mutated step made of that.
 */
export async function runMutant(name: string, dir: string): Promise<MutantRun> {
  const ext = copyExtension(dir, name);
  mkdirSync(join(ext, "smoke-tests"), { recursive: true });
  cpSync(HARNESS_LIB_DIR, join(ext, "smoke-tests", "lib"), { recursive: true });
  const runner = join(ext, "mutant-runner.ts");
  writeFileSync(runner, RUNNER[name] ?? "", "utf8");
  const r = spawnSync(process.execPath, [runner], {
    cwd: ext,
    encoding: "utf8",
    timeout: 300_000,
    env: mutantEnv(),
  });
  const out = r.stdout ?? "";
  const at = out.lastIndexOf("\u0000REPLY\u0000");
  if (at < 0) {
    const why = (r.stderr ?? "").trim() || `child exited ${String(r.status ?? -1)}`;
    return {
      report: `mutant child produced no reply: ${why.slice(0, 400)}`,
      dispatches: 0,
      prompts: [],
    };
  }
  try {
    return JSON.parse(out.slice(at + "\u0000REPLY\u0000".length)) as MutantRun;
  } catch (err) {
    return {
      report: `mutant child replied unreadably: ${String((err as Error).message)}`,
      dispatches: 0,
      prompts: [],
    };
  }
}

/**
 * Drive all three mutants, each in its own child over its own copy, and tear the scratch tree down.
 *
 * The copies live under the system temp dir, never inside a worktree: a fixture that writes into the
 * tree it is judging can be judged by its own leftovers.
 */
export async function runAllMutants(): Promise<Record<string, MutantRun>> {
  const dir = mkdtempSync(join(tmpdir(), "lean-fix-mutants-"));
  try {
    const reports: Record<string, MutantRun> = {};
    for (const name of Object.keys(MUTATIONS)) {
      reports[name] = await runMutant(name, dir);
    }
    return reports;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The env a mutant child runs under: the isolated git view, and no ambient ensemble role. */
function mutantEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env, ...gitTestEnv() } as NodeJS.ProcessEnv;
  for (const k of [
    "PI_ENSEMBLE_ROLE",
    "PI_ENSEMBLE_TRUST_MODE",
    "PI_ENSEMBLE_FORGE_READ_SOCKET",
    "PI_ENSEMBLE_CHILD_TMP",
    "PI_ENSEMBLE_REVIEW_LEDGER_FILE",
  ]) {
    delete env[k];
  }
  return env;
}

/** Copy `extension/src` (and what a child needs to load it) under `dir`, with the named mutation. */
function copyExtension(dir: string, name: string): string {
  const ext = join(dir, `ext-${name}`);
  mkdirSync(ext, { recursive: true });
  cpSync(join(EXTENSION, "src"), join(ext, "src"), { recursive: true });
  for (const f of ["package.json", "tsconfig.json"]) {
    cpSync(join(EXTENSION, f), join(ext, f));
  }
  // `realpathSync` because a relative symlink inside a tree bun resolves as a module root lands the
  // copy's imports outside the copy.
  symlinkSync(realpathSync(join(EXTENSION, "node_modules")), join(ext, "node_modules"), "dir");
  const mutation = MUTATIONS[name];
  if (mutation === undefined) throw new Error(`unknown mutant ${name}`);
  const target = MUTATION_FILE[name] ?? "src/lean-direct-step.ts";
  const file = join(ext, target);
  const src = readFileSync(file, "utf8");
  if (!src.includes(mutation.from)) {
    throw new Error(`mutant ${name}: ${target} no longer holds ${JSON.stringify(mutation.from)}`);
  }
  writeFileSync(file, src.replace(mutation.from, mutation.to), "utf8");
  if (name === "accept-tier-only") {
    const step = join(ext, "src/lean-direct-verify.ts");
    const before = readFileSync(step, "utf8");
    // Every refusal is a THROW or a BINDING in front of the call that would otherwise have run, so a
    // row that only shows the shipped path passing proves the site is reachable, not that it stopped
    // anything. Two edits, one per half of the decision: the RECORD loses its own-change set (so the
    // red is one the roster cannot charge the run — what AC4 refuses), and the RULE that reads it away
    // (so the step's own test of the red is the only thing left). Shipped, that red buys nobody; with
    // both gone the step buys a round, briefed on an empty list. A single-site edit cannot show this:
    // deleting only the rule keeps the roster's ids, and the round it then buys is a justifiable one.
    const stepOut = before.replace(RECORD_TAKEAWAY, RECORD_TAKEAWAY_TO);
    if (stepOut === before)
      throw new Error(`mutant ${name}: lean-direct-verify.ts no longer holds the record's own set`);
    writeFileSync(step, stepOut);
  }
  return ext;
}

/** The children an attempt buys; and with the round, one more. */
const ATTEMPT_CHILDREN = 2;
const WITH_ROUND = ATTEMPT_CHILDREN + DIRECT_GATE_FIX_ROUNDS;

/** The assertions the three mutant rows make, so the caller's runner reports failures its own way. */
export function assertMutantsBehave(
  reports: Record<string, MutantRun>,
  assert: ReturnType<typeof makeAssert>["assert"],
): void {
  const tier = reports["accept-tier-only"];
  if (tier === undefined) throw new Error("missing accept-tier-only mutant report");
  assert(
    tier.dispatches === WITH_ROUND &&
      (tier.newlyFailing?.length ?? 0) === 0 &&
      (tier.prompts[ATTEMPT_CHILDREN] ?? "").includes("## The failing tests"),
    `(m1) without the skip rule a tier-only red buys a round, briefed on an empty list (${String(tier.dispatches)} dispatches, ${JSON.stringify(tier.newlyFailing)}, ${String(tier.prompts.length)} brief(s))`,
  );
  const skip = reports["skip-the-round"];
  if (skip === undefined) throw new Error("missing skip-the-round mutant report");
  assert(
    skip.dispatches === ATTEMPT_CHILDREN && skip.verdict === "red",
    `(m2) without the round the run's own red ships unexamined, on the attempt's head alone (${String(skip.dispatches)} dispatches, ${String(skip.verdict)})`,
  );
  const stale = reports["keep-stale-record"];
  if (stale === undefined) throw new Error("missing keep-stale-record mutant report");
  assert(
    stale.dispatches === WITH_ROUND &&
      stale.recordVerdict === "red" &&
      (stale.recordNewlyFailing?.length ?? 0) > 0,
    `(m3) without the re-gate the record keeps the PRE-round verdict for a head the branch no longer holds (${String(stale.recordVerdict)}, ids ${JSON.stringify(stale.recordNewlyFailing)})`,
  );
  const dropped = reports["drop-tier-disjunct"];
  if (dropped === undefined) throw new Error("missing drop-tier-disjunct mutant report");
  // The rig is the tier row's own red — the gate attributed it to `fast`, and shipped that buys the round
  // and leads its brief with this tail (`test-lean-direct-own-gate-fix-tier.ts` (1)–(2)). With the tier
  // half of the skip gone the round is never dispatched: the second brief, the tier's, is what is missing.
  assert(
    dropped.dispatches === ATTEMPT_CHILDREN &&
      dropped.verdict === "red" &&
      dropped.tierRed?.name === "fast" &&
      dropped.prompts.length === ATTEMPT_CHILDREN,
    `(m4) without the tier half of the skip, the tier's own break ships unbriefed (${String(dropped.dispatches)} dispatch, tier ${JSON.stringify(dropped.tierRed?.name)}, ${String(dropped.prompts.length)} brief)`,
  );
}

/** The report lines for the console, so a run shows its evidence rather than a bare pass. */
export function reportLines(reports: Record<string, MutantRun>): string[] {
  return Object.entries(reports).map(
    ([k, v]) =>
      `  · ${k}: ${String(v.dispatches)} dispatch(es), gate ${String(v.verdict)}, record ${String(v.recordVerdict)}, ${String(v.prompts.length)} brief(s)${v.report === undefined ? "" : ` [${v.report}]`}`,
  );
}
