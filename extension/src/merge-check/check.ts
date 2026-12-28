/** Orchestrate merge-check facts and persist their complete evidence. */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { type MergeCheckCiInput, ciFact } from "./ci.ts";
import { fullFact } from "./full.ts";
import { judge } from "./judge.ts";
import { closeScratchTree, makeMergedTree, openScratchTree } from "./merge.ts";
import { personFact } from "./person.ts";
import {
  FACT_NAMES,
  type Fact,
  type FactName,
  type MergeCheckInput,
  type MergeVerdict,
  type MergedTree,
} from "./types.ts";

export type FactRunner = (input: MergeCheckInput, tree: MergedTree) => Promise<Fact>;

export interface MergeCheckDeps {
  run: FactRunner;
  review: FactRunner;
  makeMergedTree?: typeof makeMergedTree;
  personFact?: typeof personFact;
  ciFact?: typeof ciFact;
  fullFact?: typeof fullFact;
  openScratchTree?: typeof openScratchTree;
}

export interface MergeCheckResult {
  verdict: MergeVerdict;
  reasons: string[];
  facts: Fact[];
}

function unavailable(name: FactName, why: string): Fact {
  return { name, state: "unavailable", why, seconds: 0, detail: { output: why } };
}

function errorFact(name: FactName, err: unknown): Fact {
  const why = err instanceof Error ? err.message : String(err);
  return unavailable(name, why);
}

function continues(fact: Fact): boolean {
  return fact.state === "ok" || fact.state === "notNeeded" || fact.state === "hold";
}

async function evidenceOutput(fact: Fact): Promise<string> {
  const output = fact.detail?.output;
  const chunks: string[] = [];
  if (typeof output === "string") chunks.push(output);
  else if (output !== undefined) chunks.push(JSON.stringify(output, null, 2));
  if (Array.isArray(fact.detail?.attempts)) {
    for (const attempt of fact.detail.attempts) {
      if (typeof attempt !== "object" || attempt === null) continue;
      const value = attempt as { tree?: unknown; attempt?: unknown; output?: unknown };
      const attemptOutput = value.output;
      if (typeof attemptOutput !== "string") continue;
      if (chunks.some((chunk) => chunk.includes(attemptOutput))) continue;
      chunks.push(
        `[${String(value.tree ?? "attempt")} ${String(value.attempt ?? "")}]\n${attemptOutput}`,
      );
    }
  }
  return chunks.length > 0 ? chunks.join("\n") : fact.why;
}

function withoutOutput(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "output"));
}

export function publicFact(fact: Fact): Fact {
  if (fact.detail === undefined) return fact;
  const detail = withoutOutput(fact.detail);
  if (Array.isArray(detail.attempts))
    detail.attempts = detail.attempts.map((attempt) => {
      if (typeof attempt !== "object" || attempt === null || Array.isArray(attempt)) return attempt;
      return withoutOutput(attempt as Record<string, unknown>);
    });
  // A matched line of the change may hold the very secret that made the rule fire: it stays in the log.
  if (Array.isArray(detail.hits))
    detail.hits = detail.hits.map((hit: Record<string, unknown>) => ({ ...hit, line: undefined }));
  return { ...fact, detail };
}

function publicResult(result: MergeCheckResult): MergeCheckResult {
  return { ...result, facts: result.facts.map(publicFact) };
}

/** Write logs from the raw facts, but serialize only their public, output-free form. */
export async function writeEvidence(
  dir: string,
  result: MergeCheckResult,
): Promise<MergeCheckResult> {
  await mkdir(dir, { recursive: true });
  const publicResultValue = publicResult(result);
  for (const fact of result.facts) {
    const clean = publicFact(fact);
    await writeFile(path.join(dir, `${fact.name}.json`), `${JSON.stringify(clean, null, 2)}\n`);
    await writeFile(path.join(dir, `${fact.name}.log`), await evidenceOutput(fact));
  }
  await writeFile(path.join(dir, "result.json"), `${JSON.stringify(publicResultValue, null, 2)}\n`);
  return publicResultValue;
}

async function finish(input: MergeCheckInput, facts: Fact[]): Promise<MergeCheckResult> {
  const result = {
    ...judge(facts),
    facts: FACT_NAMES.map(
      (name) =>
        facts.find((fact) => fact.name === name) ?? unavailable(name, "fact is unavailable"),
    ),
  };
  if (input.evidenceDir !== undefined) return await writeEvidence(input.evidenceDir, result);
  return publicResult(result);
}

function notReached(facts: Fact[]): Fact[] {
  return [
    ...facts,
    ...FACT_NAMES.filter((name) => !facts.some((f) => f.name === name)).map((name) =>
      unavailable(name, "not reached"),
    ),
  ];
}

/** Merge/person/ci are sequential; full/run/review each get their own clone. */
export async function runMergeCheck(
  input: MergeCheckCiInput,
  deps: MergeCheckDeps,
): Promise<MergeCheckResult> {
  const facts: Fact[] = [];
  const merged = await (deps.makeMergedTree ?? makeMergedTree)(input);
  try {
    facts.push(merged.fact);
    if (merged.tree === undefined || !continues(merged.fact))
      return await finish(input, notReached(facts));
    const tree = merged.tree;
    const person = await (deps.personFact ?? personFact)(tree).catch((err: unknown) =>
      errorFact("person", err),
    );
    facts.push(person);
    if (!continues(person)) return await finish(input, notReached(facts));
    const ci = await (deps.ciFact ?? ciFact)(input, tree).catch((err: unknown) =>
      errorFact("ci", err),
    );
    facts.push(ci);
    if (!continues(ci)) return await finish(input, notReached(facts));

    const later: { name: FactName; run: FactRunner }[] = [
      { name: "full", run: (i, t) => (deps.fullFact ?? fullFact)(i, t) },
      { name: "run", run: deps.run },
      { name: "review", run: deps.review },
    ];
    const opened = await Promise.all(
      later.map(async ({ name, run }) => {
        let own: MergedTree | undefined;
        try {
          own = await (deps.openScratchTree ?? openScratchTree)(
            tree,
            name,
            tree.mergedSha,
            input.repoRoot,
          );
          return await run(input, own);
        } catch (err) {
          return errorFact(name, err);
        } finally {
          if (own !== undefined) closeScratchTree(own);
        }
      }),
    );
    facts.push(...opened);
    return await finish(input, facts);
  } finally {
    if (merged.tree !== undefined) closeScratchTree(merged.tree);
  }
}
