/**
 * lean-direct-parts-judge — runs the package's tests on each Rust break a proof review made of the
 * issue's parts, and gives each its row: `held`, `unseen` or `not-judged` (`lean-direct-parts.ts`
 * reads the breaks, `lean-direct-parts-cargo.ts` holds the argv and the verdict).
 *
 * The runs happen in a plant tree of their own at one fixed path per issue (`lean-<issue>-plant`),
 * opened at the reviewed head and removed at the end; the review's sweep removes one a crash left.
 * One review of an issue at a time owns that tree: the engine runs one step of a run at a time.
 * The tree builds into its OWN target directory inside it, so no build with a break or a probe in it
 * can reach the run worktree's target, where the next gate would take it as fresh.
 *
 * Per package, at most two per review:
 *  - every file a break or a probe touches gets a laid copy (`lean-direct-parts-laid.ts`): the head's
 *    bytes with each probe of the package laid in; the laid copies are written, and the clean run runs;
 *  - per break: the break is applied to the laid copy of its file, a run with the break runs, and the
 *    laid copy is written back; twice, since a red counts only when the same test is red in both;
 *  - when the package is done its files get the head's bytes back, so the next package's build (the
 *    whole workspace) never holds its probes; the workspace's nextest config stays laid to the close.
 * A break whose file the clean build did not compile is not judged, nor one in another language.
 * Which files it compiled is cargo's word, asked once after the clean run (`locateArgv`, and
 * `rootArgv` for the folder the files are relative to): each artifact's dep-info file lies where that
 * cargo puts it, and the files it lists are compared by their real paths. A build that left no record
 * the judge can read leaves every break not judged as a fault of the judge (`JUDGE_FAULT`).
 * A held row writes down every test red in both runs (capped).
 *
 * Two rules of the counted judge are the proof's judge's, not this one's: the fault is written again
 * once after a compile error, and the whole workspace runs once when a hole alone loses a run. Here a
 * break that does not compile, and a run that lost tests, are not judged.
 *
 * Time: the judge takes at most {@link PLANT_WALL_MS}, and never more than the review has left
 * (`JudgeAt.left`). A run starts only when the slowest run so far fits in what is left, and each
 * runs in its own process group under a timeout that ends at the judge's end, killed whole on it.
 * With the land switch off the production judge runs nothing: a shadow run judges no break.
 */
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { execp } from "./exec.ts";
import { leanDirectLandEnabled } from "./lean-direct-land-switch.ts";
import {
  type CargoPackage,
  type CargoRun,
  type SuiteRead,
  brokenProblem,
  brokenVerdict,
  cargoPackageOf,
  cleanProblem,
  compiledFrom,
  docTestArgv,
  locateArgv,
  nextestArgv,
  readSuite,
  realOf,
  redBy,
  rootArgv,
  withJUnit,
} from "./lean-direct-parts-cargo.ts";
import { Laid } from "./lean-direct-parts-laid.ts";
import type { PartRow } from "./lean-direct-parts-record.ts";
import { probeName } from "./lean-direct-parts-rust.ts";
import type { PartPlant } from "./lean-direct-parts.ts";
import { proofCheckEnv } from "./lean-direct-proof-review-checks.ts";
import { closeScratch, openScratch } from "./lean-direct-proof-review-tree.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { worktreePath } from "./worktree.ts";

/** The most a review's breaks may take of its clock. */
export const PLANT_WALL_MS = 20 * 60_000;
/** The packages one review judges; the breaks of a third are not judged. */
export const PLANT_PACKAGES_MAX = 2;
/** The plant tree's own target directory, inside the tree. */
export const PLANT_TARGET = ".lean-plant-target";
/** The floor of a run's timeout, and the multiple of the clean run's wall it may take. */
const RUN_FLOOR_MS = 90_000;

/** Everything outside the judge: time, cargo, the tree, the check env. Production is {@link rustJudgeIo}. */
export interface JudgeIo {
  now: () => number;
  cargo: (
    argv: string[],
    o: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
  ) => Promise<CargoRun>;
  open: (repoRoot: string, tree: string, head: string) => Promise<boolean>;
  close: (tree: string) => void;
  env: () => { env: NodeJS.ProcessEnv; dispose: () => void };
}

export interface JudgeAt {
  repoRoot: string;
  head: string;
  issue: number;
  stop: () => string | undefined;
  /** The ms the review has left before `stop` says stop. */
  left: () => number;
}

/** The plant tree of an issue: one fixed path, so reviews never pile up copies. */
export const plantTree = (repoRoot: string, issue: number): string =>
  worktreePath(repoRoot, `lean-${String(issue)}-plant`);

type Row = Pick<PartRow, "class" | "why" | "package">;

/** The rows of `plants`, in their order: each judged, or not judged with why. */
export async function judgeRustParts(
  plants: readonly PartPlant[],
  at: JudgeAt,
  io: JudgeIo,
): Promise<PartRow[]> {
  const rows = new Map<PartPlant, Row>();
  const out = () =>
    plants.map((p) => ({ ...p.row, ...(rows.get(p) ?? notJudged("the judge stopped")) }));
  for (const p of plants)
    if (!p.file.endsWith(".rs")) rows.set(p, notJudged("only breaks in Rust are judged"));
  const rust = plants.filter((p) => !rows.has(p));
  const early = at.stop();
  if (early !== undefined) for (const p of rust) rows.set(p, notJudged(`plant time: ${early}`));
  if (rust.length === 0 || early !== undefined) return out();
  const tree = plantTree(at.repoRoot, at.issue);
  if (!(await io.open(at.repoRoot, tree, at.head))) {
    for (const p of rust) rows.set(p, notJudged("the plant tree could not be made"));
    return out();
  }
  const check = io.env();
  const files = new Laid(tree);
  try {
    const groups = new Map<string, { pkg: CargoPackage; plants: PartPlant[] }>();
    for (const p of rust) {
      const pkg = cargoPackageOf(tree, p.file);
      if (pkg === undefined) rows.set(p, notJudged("no Cargo package holds the file"));
      else if (cargoPackageOf(tree, p.probeFile)?.dir !== pkg.dir)
        rows.set(p, notJudged("the probe is not in the package of the break"));
      else {
        const g = groups.get(pkg.dir) ?? { pkg, plants: [] };
        groups.set(pkg.dir, { ...g, plants: [...g.plants, p] });
      }
    }
    const clock = { end: io.now() + Math.min(PLANT_WALL_MS, at.left()), slowest: 0 };
    for (const [i, g] of [...groups.values()].entries()) {
      if (i >= PLANT_PACKAGES_MAX) {
        for (const p of g.plants) rows.set(p, notJudged("a third package"));
        continue;
      }
      const env = {
        ...check.env,
        CARGO_TARGET_DIR: path.join(tree, PLANT_TARGET),
        CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS ?? "8",
        ...(process.env.NEXTEST_TEST_THREADS === undefined
          ? {}
          : { NEXTEST_TEST_THREADS: process.env.NEXTEST_TEST_THREADS }),
      };
      await judgePackage({ io, at, tree, files, clock, env, rows }, g.pkg, g.plants);
    }
  } finally {
    files.close();
    check.dispose();
    io.close(tree);
  }
  return out();
}

const notJudged = (why: string, pkg?: string): Row => ({
  class: "not-judged",
  why,
  ...(pkg === undefined ? {} : { package: pkg }),
});

interface Judging {
  io: JudgeIo;
  at: JudgeAt;
  tree: string;
  files: Laid;
  clock: { end: number; slowest: number };
  env: NodeJS.ProcessEnv;
  rows: Map<PartPlant, Row>;
}

/** The clean run and the runs with each break, for one package; its files get the head back after. */
async function judgePackage(j: Judging, pkg: CargoPackage, plants: readonly PartPlant[]) {
  const touched = new Set<string>();
  try {
    await judgeLaid(j, pkg, plants, touched);
  } finally {
    j.files.restore(touched);
  }
}

async function judgeLaid(
  j: Judging,
  pkg: CargoPackage,
  plants: readonly PartPlant[],
  touched: Set<string>,
) {
  const { io, files, rows } = j;
  const say = (p: PartPlant, r: Row) => rows.set(p, { ...r, package: pkg.name });
  const laid: PartPlant[] = [];
  const names = new Set<string>();
  for (const p of plants) {
    const probe = probeName(p.probe);
    const head = files.headOf(p.probeFile);
    const anchor = p.probeBefore;
    if (head === undefined || files.get(p.file) === undefined)
      say(p, notJudged("the file is not a plain file of the tree"));
    else if (names.has(probe)) say(p, notJudged("two probes of the package share one name"));
    else if (anchor !== undefined && head.split(anchor).length !== 2)
      say(p, notJudged("the probe's anchor is not once in its file"));
    else {
      touched.add(p.file).add(p.probeFile);
      const body = p.probe.endsWith("\n") ? p.probe : `${p.probe}\n`;
      files.insert(p.probeFile, anchor === undefined ? head.length : head.indexOf(anchor), body);
      names.add(probe);
      laid.push(p);
    }
  }
  if (laid.length === 0) return;
  const config = path.posix.join(pkg.workspace, ".config", "nextest.toml");
  const junit = withJUnit(files.get(config));
  files.lay(config, junit.text);
  const cwd = path.join(j.tree, pkg.workspace);
  /** With no `[store] dir` nextest's store is `<workspace root>/target/nextest`, never `CARGO_TARGET_DIR`. */
  const report = path.resolve(cwd, junit.store ?? path.join("target", "nextest"), junit.report);
  const suite = async (timeoutMs: number): Promise<SuiteRead & { ms: number }> => {
    rmSync(report, { force: true });
    const t0 = io.now();
    const o = { cwd, env: j.env, timeoutMs };
    const nextest = await io.cargo(nextestArgv(pkg.name), o);
    let xml: string | undefined;
    try {
      xml = readFileSync(report, "utf8");
    } catch {
      xml = undefined;
    }
    const left = Math.max(1, timeoutMs - (io.now() - t0));
    const doc =
      nextest.timedOut || xml === undefined
        ? undefined
        : await io.cargo(docTestArgv(pkg.name), { ...o, timeoutMs: left });
    const ms = io.now() - t0;
    j.clock.slowest = Math.max(j.clock.slowest, ms);
    return { ...readSuite(nextest, doc, xml), ms };
  };
  /** A timeout at the judge's end is the judge's time, not the run's. */
  const ended = (r: SuiteRead): string | undefined =>
    !r.ran && r.why === "timeout" && io.now() >= j.clock.end
      ? "plant time: the judge's time ended during a run"
      : undefined;
  const late = timeLeft(j, 0);
  if (late !== undefined) {
    for (const p of laid) say(p, notJudged(late));
    return;
  }
  const clean = await suite(j.clock.end - io.now());
  if (!clean.ran) {
    const why =
      ended(clean) ??
      (clean.why === "compile"
        ? "the head with the probes laid in does not compile"
        : clean.why === "timeout"
          ? "the clean run timed out"
          : clean.said);
    for (const p of laid) say(p, notJudged(why));
    return;
  }
  const compiled = await compiledOf(j, cwd);
  if (typeof compiled === "string") {
    for (const p of laid) say(p, notJudged(compiled));
    return;
  }
  const probes = laid.map((p) => probeName(p.probe));
  for (const p of laid) {
    const probe = probeName(p.probe);
    const text = files.get(p.file) ?? "";
    const at = files.abs(p.file);
    const abs = at === undefined ? undefined : realOf(at);
    const broken = files.broken(p.file, p.old, p.new);
    const before =
      abs === undefined || !compiled.has(abs)
        ? "the build did not compile the file of the break"
        : (cleanProblem(clean, probe) ?? (typeof broken === "string" ? broken : undefined));
    if (before !== undefined || typeof broken === "string") {
      say(p, notJudged(before ?? "the break could not be laid"));
      continue;
    }
    const reds: Set<string>[] = [];
    for (const k of [0, 1]) {
      const stop = timeLeft(j, j.clock.slowest);
      if (stop !== undefined) {
        say(p, notJudged(stop));
        break;
      }
      const left = j.clock.end - io.now();
      files.write(p.file, broken.text);
      let run: SuiteRead;
      try {
        run = await suite(Math.min(left, Math.max(RUN_FLOOR_MS, 2 * clean.ms)));
      } finally {
        files.write(p.file, text);
      }
      const bad = ended(run) ?? brokenProblem(clean, run, probe, k);
      if (bad !== undefined || !run.ran) {
        say(p, notJudged(bad ?? "the run gave no result"));
        break;
      }
      reds.push(redBy(clean, run, probes));
    }
    const [one, two] = reds;
    if (one !== undefined && two !== undefined)
      say(p, brokenVerdict(clean, [one, two], probes, pkg.name));
  }
}

/** The files the clean run's build compiled, as cargo names them, or the judge's fault. */
async function compiledOf(j: Judging, cwd: string): Promise<Set<string> | string> {
  const o = () => ({ cwd, env: j.env, timeoutMs: Math.max(1, j.clock.end - j.io.now()) });
  const root = await j.io.cargo(rootArgv(), o());
  return compiledFrom(root, await j.io.cargo(locateArgv(), o()));
}

/** Why no run estimated at `estimateMs` may start now: the review's clock, or the plant time left. */
function timeLeft(j: Judging, estimateMs: number): string | undefined {
  const stop = j.at.stop();
  if (stop !== undefined) return `plant time: ${stop}`;
  const left = j.clock.end - j.io.now();
  if (left <= 0 || estimateMs > left)
    return "plant time: the next run does not fit in what is left";
  return undefined;
}

/** The production judge: with the land switch off it runs nothing, and every break is not judged. */
export function wiredJudge(exec: ReviewDeps["exec"]): NonNullable<ReviewDeps["judgeParts"]> {
  return async (plants, at) =>
    leanDirectLandEnabled()
      ? judgeRustParts(plants, at, rustJudgeIo(exec))
      : plants.map((p) => ({
          ...p.row,
          ...notJudged("the land switch is off: no break is judged"),
        }));
}

/** The judge's io in production: real time, cargo in its own process group, the review's tree helpers. */
export function rustJudgeIo(exec: ReviewDeps["exec"]): JudgeIo {
  return {
    now: Date.now,
    cargo: async (argv, o) => {
      try {
        const r = await execp("cargo", {
          argv,
          cwd: o.cwd,
          env: o.env,
          timeout: o.timeoutMs,
          killGroup: true,
          maxBuffer: 64 * 1024 * 1024,
        });
        return { code: 0, timedOut: false, out: `${r.stdout}\n${r.stderr}` };
      } catch (err) {
        const e = err as {
          code?: unknown;
          timedOutKill?: boolean;
          stdout?: string;
          stderr?: string;
        };
        return {
          code: typeof e.code === "number" ? e.code : null,
          timedOut: e.timedOutKill === true,
          out: `${e.stdout ?? ""}\n${e.stderr ?? ""}`,
        };
      }
    },
    open: (repoRoot, tree, head) => openScratch({ exec }, repoRoot, tree, head),
    close: closeScratch,
    env: proofCheckEnv,
  };
}
