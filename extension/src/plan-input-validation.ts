/** Label and provenance input validation for start_plan_driver. */
import {
  type PlanProvenance,
  isLabelArray,
  isProvenanceShape,
  normalizeLabels,
  validateProvenance,
} from "./plan-provenance.ts";
import { hasPlanHomePath } from "./public-hygiene-normalise.ts";

export interface PlanFilingInput {
  labels: string[];
  provenance?: PlanProvenance;
}

export type PlanFilingInputResult =
  | ({ ok: true } & PlanFilingInput)
  | { ok: false; field: "labels" | "provenance"; problems: string[] };

/**
 * Validate caller filing data before the pipeline launches. A home-bearing
 * value that fails the ordinary shape check is passed through so the driver
 * can return its path-free home-path policy refusal instead of echoing the
 * value in a generic validation error.
 */
export function validatePlanFilingInput(raw: Record<string, unknown>): PlanFilingInputResult {
  const rawLabels = raw.labels ?? [];
  const labelCheck = normalizeLabels(rawLabels);
  const homeLabel =
    !labelCheck.ok &&
    isLabelArray(rawLabels) &&
    rawLabels.some((label) => hasPlanHomePath(label, {}));
  if (!labelCheck.ok && !homeLabel) {
    return { ok: false, field: "labels", problems: labelCheck.problems };
  }

  const rawProvenance = raw.provenance;
  const provenanceCheck =
    rawProvenance === undefined
      ? { ok: true as const, provenance: undefined }
      : validateProvenance(rawProvenance);
  const homeProvenance =
    !provenanceCheck.ok &&
    isProvenanceShape(rawProvenance) &&
    Object.values(rawProvenance.marker).some((value) => hasPlanHomePath(value, {}));
  if (!provenanceCheck.ok && !homeProvenance) {
    return { ok: false, field: "provenance", problems: provenanceCheck.problems };
  }

  return {
    ok: true,
    labels:
      homeLabel && isLabelArray(rawLabels) ? rawLabels : labelCheck.ok ? labelCheck.labels : [],
    provenance:
      homeProvenance && isProvenanceShape(rawProvenance)
        ? rawProvenance
        : provenanceCheck.ok
          ? provenanceCheck.provenance
          : undefined,
  };
}
