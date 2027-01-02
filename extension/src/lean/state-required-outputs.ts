import { labelKey } from "../required-output-sections.ts";
import type { RequiredOutputCheck } from "../required-output-types.ts";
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

/** Validate the selected report evidence before a durable direct outcome trusts it. */
export function requiredOutputEvidenceProblem(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome requiredOutputEvidence must be an object";
  const check = value as Record<string, unknown>;
  if (!["complete", "missing", "truncated"].includes(String(check.status)))
    return "outcome requiredOutputEvidence.status is invalid";
  for (const field of ["present", "missing", "empty", "failed"] as const) {
    const entries = check[field];
    if (
      !Array.isArray(entries) ||
      entries.some((name) => typeof name !== "string" || !isLine(name, 200))
    )
      return `outcome requiredOutputEvidence.${field} must be a string[] of names`;
  }
  if (check.reportFailed !== undefined && typeof check.reportFailed !== "boolean")
    return "outcome requiredOutputEvidence.reportFailed must be a boolean";
  if (check.finalizationError !== undefined && typeof check.finalizationError !== "string")
    return "outcome requiredOutputEvidence.finalizationError must be a string";
  if (
    check.status === "complete" &&
    (["missing", "empty", "failed"] as const).some(
      (field) => (check[field] as unknown[]).length > 0,
    )
  )
    return "outcome requiredOutputEvidence complete status contradicts its item rows";
  if (check.verification !== undefined) {
    if (!Array.isArray(check.verification))
      return "outcome requiredOutputEvidence.verification must be an array";
    for (const raw of check.verification) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw))
        return "outcome requiredOutputEvidence.verification rows must be objects";
      const row = raw as Record<string, unknown>;
      if (typeof row.name !== "string" || !isLine(row.name, 200))
        return "outcome requiredOutputEvidence.verification names are invalid";
      if (!["changed-files", "line-count"].includes(String(row.kind)))
        return "outcome requiredOutputEvidence.verification.kind is invalid";
      if (!["verified", "failed"].includes(String(row.status)))
        return "outcome requiredOutputEvidence.verification.status is invalid";
      if (typeof row.detail !== "string")
        return "outcome requiredOutputEvidence.verification.detail must be a string";
    }
  }
  if (check.checks !== undefined) {
    if (!Array.isArray(check.checks))
      return "outcome requiredOutputEvidence.checks must be an array";
    for (const raw of check.checks) {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw))
        return "outcome requiredOutputEvidence.checks rows must be objects";
      const row = raw as Record<string, unknown>;
      if (typeof row.name !== "string" || !isLine(row.name, 200))
        return "outcome requiredOutputEvidence.checks names are invalid";
      if (!["present", "missing", "empty"].includes(String(row.section)))
        return "outcome requiredOutputEvidence.checks.section is invalid";
      if (!["claimed", "verified", "not-verified"].includes(String(row.verification)))
        return "outcome requiredOutputEvidence.checks.verification is invalid";
    }
  }
  return undefined;
}

export function requiredOutputEvidenceField(value: unknown): {
  requiredOutputEvidence?: RequiredOutputCheck;
} {
  if (requiredOutputEvidenceProblem(value) !== undefined) return {};
  // The validator above establishes the complete wire shape; this rebuild is
  // the same field-by-field trust boundary used by the other outcome fields.
  return value === undefined ? {} : { requiredOutputEvidence: value as RequiredOutputCheck };
}
