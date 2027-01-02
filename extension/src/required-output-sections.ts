import { scanReportMarkdown } from "./report-markdown.ts";
import type { RequiredOutputItem } from "./required-output-types.ts";

/** The registry token for the fixed required-output heading contract. */
export const REQUIRED_OUTPUT_MARKER = "Required report sections";

export function nameOf(item: RequiredOutputItem): string {
  return typeof item === "string" ? item : item.name;
}

export function labelKey(name: string): string {
  return name.trim().replace(/:$/, "").replace(/\s+/gu, " ").toLocaleLowerCase();
}

interface Section {
  name: string;
  level: number;
  content: string[];
}

/** Read real top-level `##` headings, ignoring fenced and lookalike lines. */
function sections(text: string): Section[] {
  const out: Section[] = [];
  let current: Section | undefined;
  for (const line of scanReportMarkdown(text)) {
    if (line.heading !== undefined) {
      const level = line.heading.level;
      if (level === 2) {
        current = { name: line.heading.name, level, content: [] };
        out.push(current);
      } else {
        // A different heading ends the preceding section; its body cannot
        // make an otherwise empty declared section non-empty.
        current = undefined;
      }
      continue;
    }
    if (current !== undefined && line.content !== "") current.content.push(line.content);
  }
  return out;
}

export interface RequiredOutputSection {
  present: boolean;
  empty: boolean;
}

export function readRequiredOutputSectionContent(
  text: string,
  item: RequiredOutputItem,
): string | undefined {
  const wanted = labelKey(nameOf(item));
  const matches = sections(text).filter(
    (section) => section.level === 2 && labelKey(section.name) === wanted,
  );
  return matches.at(-1)?.content.join("\n");
}

/** Read one declared label, never free prose. The last real section wins. */
export function readRequiredOutputSection(
  text: string,
  item: RequiredOutputItem,
): RequiredOutputSection {
  const wanted = labelKey(nameOf(item));
  const matches = sections(text).filter(
    (section) => section.level === 2 && labelKey(section.name) === wanted,
  );
  const section = matches.at(-1);
  return {
    present: section !== undefined,
    empty: section === undefined || section.content.every((line) => !line.trim()),
  };
}

export function readRequiredOutputSections(
  text: string,
): Array<{ name: string; level: number; content: string }> {
  return sections(text).map((section) => ({
    ...section,
    content: section.content.join("\n"),
  }));
}
