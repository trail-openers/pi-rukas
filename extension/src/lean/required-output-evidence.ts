import { nameOf } from "../required-output-sections.ts";
import type { RequiredOutputCheck, RequiredOutputItem } from "../required-output-types.ts";
/** Render required-output declarations without turning child claims into evidence. */
import { harnessVerified } from "../required-output-verification.ts";
import { oneLine } from "./text-fence.ts";

/** The PR/hand-off rows for one run's declaration and its selected report check. */
export function requiredOutputEvidenceLines(
  declaration: readonly RequiredOutputItem[] | undefined,
  check: RequiredOutputCheck | undefined,
): string[] {
  if (declaration === undefined) return [];
  const lines = [
    "### Required outputs",
    "",
    "Child-claimed items are presence/non-empty checks only; the harness does not judge their truth. Harness-derived items are read by the harness itself.",
    "",
  ];
  for (const item of declaration) {
    const name = nameOf(item);
    const derived = harnessVerified(item);
    const row = check?.checks?.find((candidate) => candidate.name === name);
    const evidence = derived
      ? row?.verification === "verified"
        ? "harness-verified"
        : "harness-derived, not verified"
      : "child-claimed (presence only)";
    const section = row === undefined ? "no report row" : row.section;
    lines.push(`- ${oneLine(name, 200)}: ${evidence}; ${section}`);
  }
  return lines;
}
