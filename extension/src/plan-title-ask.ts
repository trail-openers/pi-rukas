/**
 * plan-title-ask — the one follow-up a /plan issue title gets.
 *
 * The caller of `start_plan_driver` writes the title. When a given `title`
 * would not fit {@link TOTAL_TITLE_BUDGET} (prefix included), the launch is refused
 * ONCE per descriptor with a request for a shorter one; the next launch for
 * that descriptor files the bounded title derivation. A call with no `title`
 * is never refused: its title comes from the descriptor's first sentence or clause.
 * A refused launch costs one tool call and dispatches nothing.
 */

import {
  TITLE_PREFIX,
  TOTAL_TITLE_BUDGET,
  classifyPlanType,
  planTitle,
  stripTitlePrefix,
} from "./plan-types.ts";
import type { PlanType } from "./plan-types.ts";
import { fitsTitle } from "./work-title.ts";

/** Descriptors already asked for a shorter title, oldest first, bounded. */
const asked: string[] = [];
const ASKED_LIMIT = 64;

/** `undefined` when the launch may go ahead, else the refusal text to return. */
export function planTitleAsk(
  descriptor: string,
  type: PlanType | undefined,
  title: string | undefined,
): string | undefined {
  if (title === undefined) return undefined;
  const resolvedType = classifyPlanType(descriptor, type);
  const filed = planTitle(descriptor, resolvedType, title);
  const prefix = TITLE_PREFIX[resolvedType] ?? "";
  const summary = stripTitlePrefix(title.trim().replace(/\s+/g, " "));
  const prospective = `${prefix}${summary}`;
  const shown = `${prospective.length} characters (${JSON.stringify(prospective)})`;
  const tooLong = prospective.length > TOTAL_TITLE_BUDGET;
  if (!tooLong && fitsTitle(filed, TOTAL_TITLE_BUDGET)) return undefined;
  const key = descriptor.trim();
  if (asked.includes(key)) return undefined;
  asked.push(key);
  if (asked.length > ASKED_LIMIT) asked.shift();
  return `start_plan_driver: the issue title would be ${shown}. Re-call with the same descriptor and a \`title\`: one complete phrase saying what the change does, at most ${TOTAL_TITLE_BUDGET} characters including the type prefix. The driver derives a bounded title; this is the only time it asks for a shorter caller title.`;
}
