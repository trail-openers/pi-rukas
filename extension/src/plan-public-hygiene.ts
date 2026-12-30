/**
 * plan-public-hygiene — the deterministic public-text gate for plan inputs.
 *
 * Plan descriptors and context are operator text that can be copied into a
 * public issue. Check them with the same synchronous text matcher and operator
 * denylist as the publish path, without its forge visibility lookup. The
 * refusal is returned as data and never includes the input text.
 */
import { publicTextRefusal } from "./public-hygiene-text.ts";

/** The discriminated filing failure used by every plan entry point. */
export const PLAN_PUBLIC_HYGIENE_REASON = "public-hygiene-refused" as const;

export interface PlanPublicTextRefusal {
  surface: "descriptor" | "context";
  refusal: string;
}

/**
 * Check descriptor first, then context. The default denylist read is
 * synchronous; no forge visibility lookup or network request is involved.
 */
export function planPublicTextRefusal(
  descriptor: string,
  context: unknown,
): PlanPublicTextRefusal | undefined {
  const targets: readonly (readonly ["descriptor" | "context", string])[] = [
    ["descriptor", descriptor],
    ...(typeof context === "string" ? [["context", context] as const] : []),
  ];
  for (const [surface, text] of targets) {
    const refusal = publicTextRefusal(surface, text);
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
