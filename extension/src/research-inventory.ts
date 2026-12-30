/** Inventory retrieval for /research: vipune keywords plus operator context. */
import { VIPUNE_PRIOR_SOURCE } from "./plan-draft.ts";
import { OPERATOR_SOURCE } from "./plan-prior-context.ts";
import type { ResearchDeps } from "./research-driver-deps.ts";

/** Build the prior-context block for the retrieval children. */
export async function researchPriorContext(
  searchFn: NonNullable<ResearchDeps["vipuneSearchFn"]>,
  topic: string,
  context: string | undefined,
  repoRoot: string,
  timed: <T>(phase: string, fn: () => Promise<T>) => Promise<T>,
) {
  // Phase 1 — inventory (vipune keywords + context param), briefing only:
  // children are told what is already established so they dive deeper
  // instead of re-walking known ground.
  return timed("inventory", async () => {
    const keywords = topic
      .replace(/[()]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4)
      .slice(0, 4);
    const terms = keywords.length > 0 ? keywords.join(" ") : topic.slice(0, 60);
    const res = await searchFn(terms, { cwd: repoRoot, limit: 5 });
    const prior: { source: string; fact: string }[] =
      res.kind === "hits"
        ? res.hits.map((h) => ({ source: VIPUNE_PRIOR_SOURCE, fact: h.content.slice(0, 200) }))
        : [];
    if (context?.trim()) {
      for (const line of context.trim().split("\n")) {
        if (line.trim()) prior.push({ source: OPERATOR_SOURCE, fact: line.trim() });
      }
    }
    return prior;
  });
}
