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
  /** A real ATX heading, or an inert heading-like line which ends a section. */
  heading?: { level: number; name: string };
}

interface Fence {
  char: "`" | "~";
  length: number;
}

interface HtmlBlock {
  tag?: string;
  /** CommonMark block HTML ends at a blank line unless it is a raw-text element. */
  untilBlank: boolean;
}

const COMPLETION_LINE =
  /^(?:task complete\b|status\s*:|all tests pass(?:ed)?\b|offline gate\b|required outputs\s*:)/i;
const HTML_TAG = /<(\/?)([A-Za-z][A-Za-z0-9-]*)\b[^>]*>/gi;
const HTML_BLOCK_START = /^ {0,3}<\/?([A-Za-z][A-Za-z0-9-]*)\b/;
const RAW_TEXT_TAGS = new Set(["pre", "script", "style", "textarea"]);

function headingOf(raw: string): { level: number; name: string } | undefined {
  const prefix = /^(#{1,6})[ \t]+/.exec(raw);
  if (prefix === null) return undefined;
  // Parse the suffix without a lazy wildcard followed by a trailing-whitespace
  // expression: whitespace-heavy child reports must not cause quadratic
  // backtracking. ATX closing hashes are structural, not part of the label.
  let name = raw.slice(prefix[0].length);
  let end = name.length;
  const space = (at: number): boolean => name[at] === " " || name[at] === "\t";
  while (end > 0 && space(end - 1)) end--;
  let hashes = end;
  while (hashes > 0 && name[hashes - 1] === "#") hashes--;
  if (hashes < end && hashes > 0 && space(hashes - 1)) {
    end = hashes;
    while (end > 0 && space(end - 1)) end--;
  }
  name = name.slice(0, end);
  return { level: prefix[1]?.length ?? 1, name };
}

function fenceOpening(line: string): Fence | undefined {
  const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
  if (marker === undefined) return undefined;
  return { char: marker[0] as "`" | "~", length: marker.length };
}

function fenceClosing(line: string, fence: Fence): boolean {
  let at = 0;
  while (at < line.length && at < 3 && line[at] === " ") at++;
  if (line[at] !== fence.char) return false;
  let end = at;
  while (line[end] === fence.char) end++;
  if (end - at < fence.length) return false;
  while (end < line.length && (line[end] === " " || line[end] === "\t")) end++;
  return end === line.length;
}

function inert(raw: string, content = "", heading = headingOf(raw)): ReportMarkdownLine {
  return {
    raw,
    visible: "",
    content,
    ...(heading === undefined ? {} : { heading }),
  };
}

/** Walk every comment delimiter, including close/reopen pairs on one line. */
function commentState(line: string, initial: boolean): boolean {
  let state = initial;
  let at = 0;
  while (at < line.length) {
    if (state) {
      const close = line.indexOf("-->", at);
      if (close < 0) return true;
      state = false;
      at = close + 3;
    } else {
      const open = line.indexOf("<!--", at);
      if (open < 0) return false;
      state = true;
      at = open + 4;
    }
  }
  return state;
}

function htmlTag(tag: string | undefined): HtmlBlock {
  return tag !== undefined && RAW_TEXT_TAGS.has(tag)
    ? { tag, untilBlank: false }
    : { tag, untilBlank: true };
}

/** Walk raw HTML delimiters without letting tags inside comments become visible. */
function htmlState(line: string, initial: HtmlBlock | undefined): HtmlBlock | undefined {
  let state = initial;
  for (const match of line.matchAll(HTML_TAG)) {
    const tag = match[2]?.toLowerCase();
    if (tag === undefined || state?.untilBlank === true) continue;
    if (match[1] === "/") {
      if (state?.tag === tag) state = undefined;
    } else if (state === undefined) state = htmlTag(tag);
  }
  if (state?.untilBlank === true && line.trim() === "") return undefined;
  return state;
}

/** Track multiline inline code spans as well as fenced blocks. */
function inlineCodeState(line: string, initial: number | undefined): number | undefined {
  let state = initial;
  for (const match of line.matchAll(/`+/g)) {
    const length = match[0].length;
    if (state === undefined) state = length;
    else if (state === length) state = undefined;
  }
  return state;
}

/** Scan without interpreting comment, fence, HTML or code-span contents as Markdown. */
export function scanReportMarkdown(text: string): ReportMarkdownLine[] {
  const out: ReportMarkdownLine[] = [];
  let fence: Fence | undefined;
  let comment = false;
  let htmlBlock: HtmlBlock | undefined;
  let inlineCode: number | undefined;
  for (const raw of text.split(/\r\n|\n|\r/)) {
    const heading = headingOf(raw);
    if (fence !== undefined) {
      const closing = fenceClosing(raw, fence);
      if (closing) fence = undefined;
      // Code is content for a declared section, but never a visible heading or
      // completion marker. Delimiters alone do not make an empty section full.
      out.push(inert(raw, closing ? "" : raw, heading));
      continue;
    }
    if (inlineCode !== undefined) {
      inlineCode = inlineCodeState(raw, inlineCode);
      out.push(inert(raw, "", heading));
      continue;
    }
    if (comment || htmlBlock !== undefined) {
      // Keep both states: an HTML-looking tag inside a comment must not be
      // forgotten when the comment closes, and a comment inside raw HTML must
      // not expose a later heading when the HTML block ends.
      comment = commentState(raw, comment);
      htmlBlock = htmlState(raw, htmlBlock);
      out.push(inert(raw, "", heading));
      continue;
    }
    if (/^(?: {4}|\t)/.test(raw)) {
      out.push(inert(raw, "", heading));
      continue;
    }
    // A fence opener wins over an HTML-looking info string. Thus a fence whose
    // info field contains a comment cannot expose the following heading.
    const opening = fenceOpening(raw);
    if (opening !== undefined) {
      fence = opening;
      out.push(inert(raw, "", heading));
      continue;
    }
    if (raw.includes("<!--") || raw.includes("-->")) {
      comment = commentState(raw, false);
      htmlBlock = htmlState(raw, htmlBlock);
      inlineCode = inlineCodeState(raw, undefined);
      // The whole line is inert. In particular, a heading-like prefix before
      // an inline comment is structural and ends the preceding section rather
      // than becoming content which could fill an empty declared section.
      out.push(inert(raw, "", heading));
      continue;
    }
    if (HTML_BLOCK_START.test(raw)) {
      htmlBlock = htmlState(raw, undefined);
      out.push(inert(raw, "", heading));
      continue;
    }
    inlineCode = inlineCodeState(raw, undefined);
    if (inlineCode !== undefined) {
      out.push(inert(raw, "", heading));
      continue;
    }
    if (heading !== undefined) {
      out.push({ raw, visible: raw, content: "", heading });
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
