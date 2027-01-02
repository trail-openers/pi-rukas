import { labelKey } from "../required-output-sections.ts";
import { isLine } from "./state-dispatches.ts";

/** Shape of the direct step's required-output miss record. */
export function missingRequiredOutputsProblem(value: unknown, kind?: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0)
    return "outcome missingRequiredOutputs must be a non-empty string[] of names";
  const seen = new Set<string>();
  for (const name of value) {
    if (typeof name !== "string" || !isLine(name, 200) || /[\u2028\u2029]/u.test(name))
      return "outcome missingRequiredOutputs must be a non-empty string[] of names";
    const key = labelKey(name);
    if (seen.has(key)) return `outcome missingRequiredOutputs contains duplicate ${name}`;
    seen.add(key);
  }
  if (kind === "delivered")
    return "outcome missingRequiredOutputs is only carried by a fell-through direct verdict";
  return undefined;
}

export function missingRequiredOutputsField(value: unknown): {
  missingRequiredOutputs?: string[];
} {
  return Array.isArray(value) ? { missingRequiredOutputs: [...value] as string[] } : {};
}
