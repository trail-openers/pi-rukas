/**
 * lean/recorded-pr: the pull request that `publish` recorded, as a hand-back may use it.
 *
 * The one place a hand-back gets it from. The label and the address go by this answer, which says `ours` only
 * once `mustBeFromHere` has passed.
 */
import { parsePrNumberFromResponse } from "../forge-mapping.ts";
import type { Forge } from "../forge.ts";
import { mustBeFromHere } from "./own-pr.ts";
import { validPrUrl } from "./state-outcome.ts";
import type { Step } from "./state.ts";

export type RecordedPr =
  | { kind: "none" }
  | { kind: "ours"; url: string; number: number }
  | { kind: "elsewhere" }
  /** The forge was not asked, could not be read, or did not say which repository it is from. */
  | { kind: "unsaid"; url: string };

/** What the record alone says: no pull request, or one whose repository nobody has asked about yet. */
export function unaskedPr(
  steps: readonly Step[],
): { kind: "none" } | { kind: "unsaid"; url: string } {
  for (let i = steps.length - 1; i >= 0; i--) {
    const step = steps[i];
    // `state.ts` refuses to load a URL that is not https text. Re-checked here rather than trusted.
    const url = step?.state === "publish" ? validPrUrl(step.outcome?.prUrl) : undefined;
    if (url !== undefined) return { kind: "unsaid", url };
  }
  return { kind: "none" };
}

/** The recorded pull request, asked of the forge. Never throws; a forge is looked up only when there is one. */
export async function recordedPr(
  steps: readonly Step[],
  forge: () => Promise<Pick<Forge, "prView"> | undefined>,
): Promise<RecordedPr> {
  const recorded = unaskedPr(steps);
  if (recorded.kind === "none") return recorded;
  const number = parsePrNumberFromResponse(recorded.url)?.number;
  if (number === undefined) return recorded;
  const pr = await forge()
    .then((f) => f?.prView(number))
    .catch(() => undefined);
  if (pr === undefined) return recorded;
  try {
    mustBeFromHere(pr);
    return { kind: "ours", url: recorded.url, number };
  } catch {
    return pr.crossRepository === true ? { kind: "elsewhere" } : recorded;
  }
}

/** The line of the hand-back that says where the pull request is. */
export function recordedPrLine(pr: RecordedPr): string {
  if (pr.kind === "none") return "PR: no PR yet";
  if (pr.kind === "elsewhere") return "PR: the recorded PR is not this run's";
  return `PR: ${pr.url}${pr.kind === "ours" ? "" : " (the forge did not say which repository it is from)"}`;
}
