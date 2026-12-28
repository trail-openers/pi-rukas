/** Pure verdict logic for the six merge-check facts. */
import { FACT_NAMES, type Fact, type MergeVerdict } from "./types.ts";

export interface Judgement {
  verdict: MergeVerdict;
  reasons: string[];
}

/** A hold is considered only after every missing/failed fact has been accounted for. */
export function judge(facts: readonly Fact[]): Judgement {
  const byName = new Map(facts.map((fact) => [fact.name, fact]));
  const duplicates = new Set(
    facts.map((fact) => fact.name).filter((name, index, names) => names.indexOf(name) !== index),
  );
  const reasons: string[] = [];
  let blocked = false;
  let held = false;
  for (const name of FACT_NAMES) {
    const fact = byName.get(name);
    if (fact === undefined || duplicates.has(name)) {
      blocked = true;
      reasons.push(`${name}: ${fact === undefined ? "fact is unavailable" : "duplicate fact"}`);
    } else if (fact.state === "failed" || fact.state === "unavailable") {
      blocked = true;
      reasons.push(`${name}: ${fact.why}`);
    } else if (fact.state === "hold") {
      held = true;
      reasons.push(`${name}: ${fact.why}`);
    } else if (fact.state !== "ok" && fact.state !== "notNeeded") {
      blocked = true;
      reasons.push(`${name}: unknown state ${String(fact.state)}`);
    }
  }
  const verdict: MergeVerdict = blocked ? "no" : held ? "hold" : "pass";
  return { verdict, reasons };
}
