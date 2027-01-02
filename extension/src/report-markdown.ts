/** The small Markdown scanner shared by required-output labels and completion markers.
 *
 * Only lines which are visible Markdown can become structure or completion. Fenced
 * code, indented code, HTML comments and raw HTML blocks cannot forge either;
 * fenced code still counts as content of an already declared section.
 */

export interface ReportMarkdownLine {
  /** Original line, retained for diagnostics. */
  raw: string;
  /** Visible top-level Markdown text, or "" when the line is inert. */
  visible: string;
  /** Text which may make a required section non-empty. */
  content: string;
  /** A real ATX heading, when this is one. */
  heading?: { level: number; name: string };
}

interface Fence {
  char: "`" | "~";
  length: number;
}

const COMPLETION_LINE = /^(?:task complete\b|status\s*:|all tests pass(?:ed)?\b|offline gate\b)/i;
const HTML_BLOCK_TAG =
  /<(pre|script|style|div|table|blockquote|details|summary|iframe|object|textarea)\b/i;
const HTML_TAG =
  /<(\/?)(pre|script|style|div|table|blockquote|details|summary|iframe|object|textarea)\b[^>]*>/gi;

function fenceOpening(line: string): Fence | undefined {
  const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
  if (marker === undefined) return undefined;
  return { char: marker[0] as "`" | "~", length: marker.length };
}

function fenceClosing(line: string, fence: Fence): boolean {
  const marker = /^ {0,3}(`+|~+)[ \t]*$/.exec(line)?.[1];
  return marker !== undefined && marker[0] === fence.char && marker.length >= fence.length;
}

function inert(raw: string, content = ""): ReportMarkdownLine {
  return { raw, visible: "", content };
}

/** Walk every comment delimiter, including close/reopen pairs on one line. */
function commentState(line: string, initial: boolean): boolean {
  let state = initial;
  let at = 0;
  while (at < line.length) {
    const open = line.indexOf("<!--", at);
    const close = line.indexOf("-->", at);
    if (state) {
      if (close < 0) break;
      state = false;
      at = close + 3;
    } else {
      if (open < 0 || (close >= 0 && close < open)) {
        if (close < 0) break;
        at = close + 3;
      } else {
        state = true;
        at = open + 4;
      }
    }
  }
  return state;
}

/** Walk raw HTML block delimiters with the same close/reopen rule. */
function htmlState(line: string, initial: string | undefined): string | undefined {
  let state = initial;
  for (const match of line.matchAll(HTML_TAG)) {
    const tag = match[2]?.toLowerCase();
    if (tag === undefined) continue;
    if (match[1] === "/") {
      if (state === tag) state = undefined;
    } else state = tag;
  }
  return state;
}

/** Scan without interpreting comment, fence or HTML contents as Markdown. */
export function scanReportMarkdown(text: string): ReportMarkdownLine[] {
  const out: ReportMarkdownLine[] = [];
  let fence: Fence | undefined;
  let comment = false;
  let htmlBlock: string | undefined;
  for (const raw of text.split(/\r\n|\n|\r/)) {
    if (fence !== undefined) {
      const closing = fenceClosing(raw, fence);
      if (closing) fence = undefined;
      // Code is content for a declared section, but never a visible heading or
      // completion marker. Delimiters alone do not make an empty section full.
      out.push(inert(raw, closing ? "" : raw));
      continue;
    }
    if (htmlBlock !== undefined) {
      htmlBlock = htmlState(raw, htmlBlock);
      out.push(inert(raw));
      continue;
    }
    if (comment) {
      comment = commentState(raw, true);
      out.push(inert(raw));
      continue;
    }

    // A fence opener wins over an HTML-looking info string. Thus a fence whose
    // info field contains a comment cannot expose the following heading.
    const opening = fenceOpening(raw);
    if (opening !== undefined) {
      fence = opening;
      out.push(inert(raw));
      continue;
    }
    if (/^(?: {4}|\t)/.test(raw)) {
      out.push(inert(raw));
      continue;
    }
    if (HTML_BLOCK_TAG.test(raw)) {
      htmlBlock = htmlState(raw, undefined);
      out.push(inert(raw));
      continue;
    }
    if (raw.includes("<!--") || raw.includes("-->")) {
      const commentAt = raw.indexOf("<!--");
      const before = commentAt >= 0 ? raw.slice(0, commentAt) : "";
      comment = commentState(raw, false);
      // Visible prose before an inline comment may be content, but the line can
      // never become a heading or completion marker.
      out.push(inert(raw, before));
      continue;
    }
    const heading = /^(#{1,6})[ \t]+(.*?)[ \t]*$/.exec(raw);
    if (heading !== null) {
      out.push({
        raw,
        visible: raw,
        content: "",
        heading: { level: heading[1]?.length ?? 1, name: heading[2] ?? "" },
      });
      continue;
    }
    out.push({
      raw,
      visible: raw,
      content: COMPLETION_LINE.test(raw.trim()) ? "" : raw,
    });
  }
  return out;
}
