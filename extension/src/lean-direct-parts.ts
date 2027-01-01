/**
 * lean-direct-parts — the parts of the issue the proof reviewer broke on purpose, and the record of
 * what became of each break.
 *
 * Beside its findings the reviewer may split each criterion into its parts and break one part in the
 * code, the smallest change that makes that part alone wrong: a PLANT line names the criterion, the
 * part in the issue's words, and a new JSON file that holds the break and its probe (a test that is
 * green at the head and red with the break). The lines are never findings. The files are read from
 * the scratch tree before it is reset, beside the checks, under the same path rule.
 *
 * Each break ends as one {@link PartRow} on the review's outcome (`directParts`): `held` (a test of
 * the package goes red with it), `unseen` (no test does), `not-judged` or `refused`, with why. What
 * is refused is decided here, before anything runs: an unreadable plant, a criterion the spec does
 * not have, a part named in code words the issue does not use, a break that is not once in the head
 * or changes only comments or spacing, a break in a test, a document or `.pi/`, a break inside test
 * code, a probe that is not one test module. Only Rust is judged; a break in any other language is
 * not judged. The judge of the accepted breaks is `ReviewDeps.judgeParts`; without one, every
 * accepted break is recorded as not judged.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { directSourceRoots, directTestFileProblem, isDocument } from "./lean-direct-fold.ts";
import { plantsOf, readPlantLine } from "./lean-direct-parts-line.ts";
import { type PartRow, type PartsFields, partsField } from "./lean-direct-parts-record.ts";
import {
  loadsAsTest,
  moduleParents,
  probeProblem,
  rustTokens,
  spanAt,
} from "./lean-direct-parts-rust.ts";
import { checkPathProblem } from "./lean-direct-proof-review-checks.ts";
import { trackedAt } from "./lean-direct-proof-review-tree.ts";
import type { TestRoundFields } from "./lean-direct-test-round-record.ts";
import { type RoundToJudge, roundAfterField, roundToJudge } from "./lean-direct-test-round.ts";
import type { HandlerCtx } from "./lean/engine.ts";
import type { ReviewDeps } from "./lean/review-args.ts";
import { specFor } from "./lean/spec-for.ts";
import type { Criterion } from "./lean/spec.ts";
import { gitQuiet } from "./lean/specify-reset.ts";

/** A break the rules accepted, for the judge. */
export interface PartPlant {
  row: PartRow;
  file: string;
  old: string;
  new: string;
  probeFile: string;
  probe: string;
  probeBefore?: string;
}

/** An accepted break's row until the judge gives its word. */
const PENDING = { class: "not-judged", why: "not judged yet" } as const;

/** How many PLANT lines a review reads; the rest are refused. */
export const PLANTS_MAX = 6;
/**
 * Words of code that a part in the issue's words does not hold, unless the issue itself uses them: a
 * backtick, a path, a call, a field or file name, a generic type, snake or camel case. Each word is
 * read as written, so a call's `()` and a type's `<>` are seen.
 */
const CODE_WORD = /`|::|\(\)|\/|\w\.\w|[<>]|\w_\w|[a-z][A-Z]/;
/** Words that look like code and are not: "e.g.", "i.e.", "and/or", a number. */
const PLAIN_WORD = /^(?:e\.g\.?|i\.e\.?|and\/or|\d+(?:\.\d+)*)[,;:.]?$/i;

/** Why `part` is not in the issue's words, or `undefined`. A word the issue text holds is its word. */
export function partWordsProblem(part: string, issueText: string): string | undefined {
  const bare = (w: string) => w.replace(/^["'(]+|["',.;:)]+$/g, "");
  const code = part
    .split(/\s+/)
    .find(
      (w) =>
        !PLAIN_WORD.test(w) &&
        CODE_WORD.test(w) &&
        !issueText.includes(w) &&
        !issueText.includes(bare(w)),
    );
  return code === undefined ? undefined : `the part names code, not the issue's words: ${code}`;
}

/** What a review's PLANT lines give: the breaks to judge, and the rows already decided. */
export interface ReadParts {
  plants: PartPlant[];
  rows: PartRow[];
  /** The judge's rows of `plants`, in their order, once it ran. */
  judged?: PartRow[];
  /** The test round this review judges again (`lean-direct-test-round.ts`), and the judge's rows of it. */
  round?: RoundToJudge;
  roundJudged?: PartRow[];
}

/**
 * `readParts` of a review's PLANT lines: its first reply's, then the ones a re-ask added; with the test
 * round this review judges again, if any. What was read is left on `facts`.
 */
export async function partsOfReply(
  deps: ReviewDeps,
  ctx: Pick<HandlerCtx, "run" | "steps" | "now">,
  facts: { head?: string; issueBody?: string; parts?: ReadParts },
  scratch: string,
  first: { text?: string },
  again: { plants?: readonly string[] },
  verify: Parameters<typeof directSourceRoots>[3],
): Promise<ReadParts> {
  const lines = plantsOf(first.text ?? "", again.plants);
  const read = await readParts(deps, ctx, facts, scratch, lines, verify);
  const round = roundToJudge(ctx.steps, facts.head, ctx.now);
  facts.parts = round === undefined ? read : { ...read, round };
  return facts.parts;
}

/**
 * Read the PLANT lines and their files from `scratch`, before the tree is reset. Every line becomes
 * either an accepted break or a decided row.
 */
export async function readParts(
  deps: ReviewDeps,
  ctx: Pick<HandlerCtx, "run">,
  facts: { head?: string; issueBody?: string },
  scratch: string,
  lines: readonly string[] | undefined,
  verify: Parameters<typeof directSourceRoots>[3],
): Promise<ReadParts> {
  const out: ReadParts = { plants: [], rows: [] };
  const o = { scratch, verify };
  if (lines === undefined || lines.length === 0 || facts.head === undefined) return out;
  const head = facts.head;
  const read = facts.issueBody === undefined ? undefined : specFor(facts.issueBody, ctx.run);
  const criteria = read?.ok === true ? read.spec.criteria : [];
  const issueText = [facts.issueBody ?? "", ...criteria.map((c) => c.text)].join("\n");
  const roots = await directSourceRoots(deps.exec, o.scratch, head, o.verify).catch(() => []);
  const show = async (rel: string): Promise<string | undefined> =>
    (await gitQuiet(deps.exec, o.scratch, ["show", `${head}:${rel}`]))?.stdout;
  const env: PlantEnv = { deps, scratch: o.scratch, head, base: ctx.run.baseSha, show };
  for (const [i, line] of lines.entries()) {
    const said = readPlantLine(line);
    const c = criteria.find((x) => x.id === said?.criterion);
    const row: PartRow = {
      criterion: said?.criterion ?? "",
      text: c?.text ?? "",
      part: said?.part ?? "",
      class: "refused",
      why: "",
    };
    const refuse = (why: string): void => {
      out.rows.push({ ...row, why });
    };
    if (said === undefined) refuse("the PLANT line is not in the grammar");
    else if (i >= PLANTS_MAX) refuse(`more than ${String(PLANTS_MAX)} breaks`);
    else if (c === undefined) refuse("the criterion is not in the spec");
    else {
      const words = partWordsProblem(said.part, issueText);
      if (words !== undefined) refuse(words);
      else {
        const got = await readPlant(env, c, said.file, o.verify, roots);
        if (typeof got === "string") refuse(got);
        else if (got.notJudged !== undefined)
          out.rows.push({ ...row, class: "not-judged", why: got.notJudged, file: got.file });
        else
          out.plants.push({
            ...got.plant,
            row: { ...row, ...PENDING, file: got.plant.file, probe: got.plant.probe },
          });
      }
    }
  }
  return out;
}

interface PlantEnv {
  deps: ReviewDeps;
  scratch: string;
  head: string;
  base: string;
  show: (rel: string) => Promise<string | undefined>;
}

type Plant = Omit<PartPlant, "row">;

/** A new file of the scratch tree, as text, or why it is not one. */
async function newFile(env: PlantEnv, rel: string, what: string): Promise<string> {
  const bad = checkPathProblem(env.scratch, rel);
  if (bad !== undefined) throw new Error(`the ${what} file: ${bad}`);
  if (await trackedAt(env.deps, env.scratch, [env.head, env.base], rel))
    throw new Error(`the ${what} file is tracked; it must be a new file`);
  return readFileSync(path.resolve(env.scratch, rel), "utf8");
}

/** Why a source path may not be broken, or `undefined`. */
function placeProblem(
  rel: string,
  verify: Parameters<typeof directTestFileProblem>[1],
  roots: readonly string[],
): string | undefined {
  if (path.isAbsolute(rel) || rel.split("/").includes("..")) return "the path leaves the tree";
  if (rel === ".pi" || rel.startsWith(".pi/")) return "the file is under .pi/";
  if (isDocument(rel)) return "the file is a document";
  const test = directTestFileProblem(rel, verify, roots);
  return test === undefined ? undefined : `the file is a test: ${test}`;
}

/** The plant file `rel` read and held to the rules: the break, a not-judged reason, or why refused. */
async function readPlant(
  env: PlantEnv,
  c: Criterion,
  rel: string,
  verify: Parameters<typeof directTestFileProblem>[1],
  roots: readonly string[],
): Promise<string | { plant: Plant; notJudged?: undefined } | { notJudged: string; file: string }> {
  let raw: Record<string, unknown>;
  let probe: string;
  try {
    const json: unknown = JSON.parse(await newFile(env, rel, "plant"));
    if (typeof json !== "object" || json === null) return "the plant file is not a JSON object";
    raw = json as Record<string, unknown>;
    const fields = ["criterion", "file", "old", "new", "probe_file", "probe"];
    const missing = fields.find((f) => typeof raw[f] !== "string" || raw[f] === "");
    if (missing !== undefined) return `the plant file has no ${missing}`;
    probe = await newFile(env, raw.probe as string, "probe");
  } catch (err) {
    return (err as Error).message.startsWith("the ")
      ? (err as Error).message
      : "the plant file is not JSON";
  }
  if (raw.criterion !== c.id) return "the plant file names another criterion";
  const file = path.posix.normalize(raw.file as string);
  const probeFile = path.posix.normalize(raw.probe_file as string);
  const place = placeProblem(file, verify, roots) ?? placeProblem(probeFile, verify, roots);
  if (place !== undefined) return place;
  if (!file.endsWith(".rs")) return { notJudged: "only breaks in Rust are judged", file };
  if (!probeFile.endsWith(".rs")) return "the probe file is not a Rust file";
  const [text, probeText] = [await env.show(file), await env.show(probeFile)];
  if (text === undefined || probeText === undefined) return "the file is not in the head";
  const old = raw.old as string;
  const broken = raw.new as string;
  if (text.split(old).length !== 2) return "the text to break is not in the file exactly once";
  if (rustTokens(old) === rustTokens(broken)) return "the break changes only comments or spacing";
  const span = spanAt(text, text.indexOf(old));
  if (span?.kind === "test") return "the break is inside test code";
  if (span?.kind === "not-test") return "the break is in code the tests never compile";
  if (await isTestModule(env, file)) return "the break is in a test module's file";
  const probeBad = probeProblem(probe);
  if (probeBad !== undefined) return probeBad;
  const before = raw.probe_before;
  if (before !== undefined && (typeof before !== "string" || probeText.split(before).length !== 2))
    return "the probe's anchor is not in its file exactly once";
  const plant: Plant = { file, old, new: broken, probeFile, probe };
  return { plant: typeof before === "string" ? { ...plant, probeBefore: before } : plant };
}

/** Whether a file the head holds is loaded only as a test module. */
async function isTestModule(env: PlantEnv, file: string): Promise<boolean> {
  for (const parent of moduleParents(file)?.parents ?? []) {
    const text = await env.show(parent);
    if (text !== undefined && loadsAsTest(parent, text, file)) return true;
  }
  return false;
}

/** The rows of a review's breaks: the decided ones, then the judge's word on the accepted ones. */
export async function judgeParts(
  deps: ReviewDeps,
  read: ReadParts,
  at: Parameters<NonNullable<ReviewDeps["judgeParts"]>>[1],
): Promise<PartRow[]> {
  // The round's breaks go to the same judge in the same call, after the review's own.
  const all = [...read.plants, ...(read.round?.plants ?? [])];
  if (all.length === 0) return read.rows;
  const unjudged = (why: string): PartRow[] =>
    all.map((p) => ({ ...p.row, class: "not-judged", why }));
  let rows: PartRow[];
  if (deps.judgeParts === undefined) rows = unjudged("no judge ran the package's tests");
  else
    try {
      rows = await deps.judgeParts(all, at);
    } catch (err) {
      rows = unjudged(`the judge failed: ${String((err as Error)?.message ?? err)}`);
    }
  read.judged = rows.slice(0, read.plants.length);
  read.roundJudged = rows.slice(read.plants.length);
  // The judged rows first: the record's cap keeps them before any refused row.
  return [...read.judged, ...read.rows];
}

/** A review's parts field: `judgeParts` as the run's outcome carries it. */
export async function judgedParts(
  deps: ReviewDeps,
  read: ReadParts,
  at: Parameters<typeof judgeParts>[2],
): Promise<PartsFields & Pick<TestRoundFields, "directTestRoundParts">> {
  const rows = await judgeParts(deps, read, at);
  return { ...partsField(rows), ...roundAfterField(read.round, read.roundJudged ?? []) };
}
