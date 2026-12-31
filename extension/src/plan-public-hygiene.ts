/**
 * plan-public-hygiene — the deterministic public-text gate for plan inputs.
 *
 * Plan descriptors and context can be copied into a public issue. Check both
 * with the same synchronous text matcher as the publish path, without its
 * forge visibility lookup. The refusal is returned as data and never includes
 * the input text.
 */
import { type DenylistRead, genericCategoryOf, readPublicDenylist } from "./public-denylist.ts";
import { publicTextRefusal } from "./public-hygiene-text.ts";

/** The discriminated filing failure used by every plan entry point. */
export const PLAN_PUBLIC_HYGIENE_REASON = "public-hygiene-refused" as const;

export interface PlanPublicTextRefusal {
  surface: "descriptor" | "context";
  refusal: string;
}

const GENERIC_ONLY: DenylistRead = { state: "absent" };

/**
 * Check descriptor first, then context. The denylist read is synchronous; no
 * forge visibility lookup or network request is involved. Tests can supply a
 * denylist read so they never depend on the operator's real file.
 */
export function planPublicTextRefusal(
  descriptor: string,
  context: unknown,
  deny?: DenylistRead,
): PlanPublicTextRefusal | undefined {
  const targets: readonly (readonly ["descriptor" | "context", string])[] = [
    ["descriptor", descriptor],
    ...(typeof context === "string" ? [["context", context] as const] : []),
  ];
  const denylist = deny ?? readPublicDenylist();
  for (const [surface, text] of targets) {
    // A denylist hit or an unreadable list must not obscure the built-in
    // private-IPv4 rule that this precheck promises to name.
    if (genericCategoryOf(text) === "private-ipv4") {
      const refusal = publicTextRefusal(surface, text, GENERIC_ONLY);
      if (refusal !== undefined) return { surface, refusal };
    }
    const refusal = publicTextRefusal(surface, text, denylist);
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
