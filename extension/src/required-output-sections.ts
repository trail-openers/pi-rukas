import type { RequiredOutputItem } from "./types.ts";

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

interface Fence {
  char: "`" | "~";
  length: number;
}

function fenceOpening(line: string): Fence | undefined {
  const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
  if (marker === undefined) return undefined;
  return { char: marker[0] as "`" | "~", length: marker.length };
}

function fenceClosing(line: string, fence: Fence): boolean {
  const marker = /^ {0,3}(`+|~+)[ \t]*$/.exec(line)?.[1];
  return marker !== undefined && marker[0] === fence.char && marker.length >= fence.length;
}

/** Read only real top-level `##` headings, ignoring forged lookalikes. */
function sections(text: string): Section[] {
  const out: Section[] = [];
  let current: Section | undefined;
  let fence: Fence | undefined;
  let comment = false;
  for (const line of text.split(/\r\n|\n|\r/)) {
    if (fence !== undefined) {
      current?.content.push(line);
      if (fenceClosing(line, fence)) fence = undefined;
      continue;
    }
    if (comment) {
      if (line.includes("-->")) comment = false;
      continue;
    }
    // Indented code can contain comment lookalikes; it is content, not an
    // HTML comment that could hide the following real section.
    if (/^(?: {4}|\t)/.test(line)) {
      current?.content.push(line);
      continue;
    }
    const commentAt = line.indexOf("<!--");
    if (commentAt >= 0) {
      const before = line.slice(0, commentAt);
      if (before.trim() !== "") current?.content.push(before);
      if (!line.includes("-->", commentAt + 4)) comment = true;
      continue;
    }
    const opening = fenceOpening(line);
    if (opening !== undefined) {
      current?.content.push(line);
      fence = opening;
      continue;
    }
    const heading = /^(#{1,6})[ \t]+(.*?)[ \t]*$/.exec(line);
    if (heading !== null) {
      const level = heading[1]?.length ?? 1;
      if (level === 1) {
        current = undefined;
      } else if (level === 2) {
        current = { name: heading[2] ?? "", level, content: [] };
        out.push(current);
      } else {
        current?.content.push(line);
      }
      continue;
    }
    current?.content.push(line);
  }
  return out;
}

export interface RequiredOutputSection {
  present: boolean;
  empty: boolean;
}

/** Return the last matching section's content, or undefined when its label is absent. */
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

/** Compatibility reader returning all sections and their content. */
export function readRequiredOutputSections(
  text: string,
): Array<{ name: string; level: number; content: string }> {
  return sections(text).map((section) => ({
    ...section,
    content: section.content.join("\n"),
  }));
}
