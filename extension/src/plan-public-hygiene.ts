/**
 * plan-public-hygiene — the deterministic public-text gate for plan inputs.
 *
 * Descriptors and context can be copied into a public issue. Check both with
 * the same synchronous matcher as the publish path, without its forge
 * visibility lookup. Refusals are data and never include the rejected text.
 */
import { type DenylistRead, genericCategoryOf, readPublicDenylist } from "./public-denylist.ts";
import { publicTextRefusal } from "./public-hygiene-text.ts";

/** The discriminated filing failure shared by every plan entry point. */
export const PLAN_PUBLIC_HYGIENE_REASON = "public-hygiene-refused" as const;

export interface PlanPublicTextRefusal {
  surface: "descriptor" | "context";
  refusal: string;
}

const GENERIC_ONLY: DenylistRead = { state: "absent" };

function contextText(context: unknown): string | undefined {
  if (context === undefined) return undefined;
  if (typeof context === "string") return context;
  try {
    return JSON.stringify(context) ?? String(context);
  } catch {
    return String(context);
  }
}

/**
 * Check descriptor first, then context. The built-in address rule gets a
 * first pass over every target so an unreadable list, a denylist hit, or a
 * home path on another target cannot hide a private IPv4 address.
 */
export function planPublicTextRefusal(
  descriptor: string,
  context: unknown,
  deny?: DenylistRead,
): PlanPublicTextRefusal | undefined {
  const text = contextText(context);
  const targets: readonly (readonly ["descriptor" | "context", string])[] = [
    ["descriptor", descriptor],
    ...(text === undefined ? [] : [["context", text] as const]),
  ];
  const denylist = deny ?? readPublicDenylist();
  for (const [surface, value] of targets) {
    if (genericCategoryOf(value) === "private-ipv4") {
      const refusal = publicTextRefusal(surface, value, GENERIC_ONLY);
      if (refusal !== undefined) return { surface, refusal };
    }
  }
  for (const [surface, value] of targets) {
    const refusal = publicTextRefusal(surface, value, denylist);
    if (refusal !== undefined) return { surface, refusal };
  }
  return undefined;
}

/** The immediate, pre-launch refusal shape used by start_plan_driver. */
export function planPublicHygieneToolRefusal(descriptor: string, context: unknown) {
  const refusal = planPublicTextRefusal(descriptor, context);
  if (refusal === undefined) return undefined;
  return {
    content: [
      {
        type: "text" as const,
        text: `start_plan_driver refused: ${refusal.refusal}`,
      },
    ],
    details: {
      started: false,
      error: PLAN_PUBLIC_HYGIENE_REASON,
      failure: {
        reason: PLAN_PUBLIC_HYGIENE_REASON,
        detail: refusal.refusal,
      },
    },
  };
}
