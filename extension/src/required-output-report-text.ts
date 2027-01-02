/** Remove fixed-contract echoes before reading a child's required sections. */
import { scanReportMarkdown } from "./report-markdown.ts";
import { labelKey } from "./required-output-sections.ts";
import type { RequiredOutputItem } from "./required-output-types.ts";

export function withoutRequiredOutputContract(
  text: string,
  _items: readonly RequiredOutputItem[],
): string {
  const normalized = text.replace(/\r\n|\r/g, "\n");
  const boilerplate = [
    "your final report must contain one top-level heading",
    "for other items, the section is a claim",
    "harness-verified items (derived from git or the filesystem",
  ];
  if (
    scanReportMarkdown(normalized).some(
      (line) =>
        line.visible !== "" &&
        boilerplate.some((phrase) => line.visible.toLocaleLowerCase().includes(phrase)),
    )
  )
    return "";
  const lines = normalized.split("\n");
  const contractAt = scanReportMarkdown(normalized).findIndex(
    (line) =>
      line.heading !== undefined &&
      line.heading.level >= 2 &&
      labelKey(line.heading.name) === "required report sections",
  );
  // A contract echo is not deliverable content. Truncating at its structural
  // heading works after whitespace/case edits and cannot synthesize a heading
  // by joining text around an exact substring.
  return contractAt < 0 ? normalized : lines.slice(0, contractAt).join("\n");
}
