/** Read the latest decided review's durable unproven-finding disclosure from a lean step log. */
import { unprovenDisclosure } from "./lean-direct-unproven.ts";
import { type Step, newestDecided } from "./lean/state.ts";

/** The complete disclosure for a comment or printed result, or an empty string. */
export function unprovenDisclosureFromLog(steps: readonly Step[]): string {
  const review = newestDecided([...steps], "review")?.outcome;
  return unprovenDisclosure(review?.directUnproven ?? []);
}

/** Add the disclosure to a terminal reason once, without duplicating an existing stamp. */
export function withUnprovenDisclosure(reason: string, steps: readonly Step[]): string {
  const disclosure = unprovenDisclosureFromLog(steps);
  return disclosure === "" || reason.endsWith(disclosure) ? reason : `${reason}\n${disclosure}`;
}
