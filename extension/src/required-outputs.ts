/**
 * Required report outputs — a structured dispatch declaration and a label-only
 * reader for the child's final report.
 *
 * The declaration is data on `DispatchSpec`, never text mined from the brief.
 * A child answers it with level-two (`##`) Markdown headings whose text is the
 * declared name and whose section has non-whitespace content. Headings in fences, quoted
 * text, bullets, tables and indented lines are not evidence. The reader returns
 * presence, not truth: gate results and other child-supplied content remain
 * claims unless a separate harness-derived verifier says otherwise.
 */
import { isTruncatedNarration, looksLikeCompletion } from "./report-truncation.ts";

export const REQUIRED_OUTPUTS_PROMPT_HEADING = "## Harness-required report sections";
export const REQUIRED_OUTPUT_NAME_MAX = 160;
export const REQUIRED_OUTPUTS_MAX = 32;

export type RequiredOutputVerification = "changed-files" | "line-count";

export interface RequiredOutputItem {
  name: string;
  /** A harness-derived check. Absent means the section is a child claim only. */
  verify?: RequiredOutputVerification;
  /** The file for `line-count`; repo-relative to the dispatch cwd. */
  path?: string;
  /** Optional harness-side expectation. Child section text is never compared to it. */
  expected?: string[] | number;
}

export type RequiredOutputDeclaration = string | RequiredOutputItem;

export type RequiredOutputSectionState = "present" | "missing" | "empty";
export type RequiredOutputVerificationState = "claimed" | "verified" | "not-verified";

export interface RequiredOutputCheck {
  name: string;
  section: RequiredOutputSectionState;
  verification: RequiredOutputVerificationState;
  value?: string[] | number;
  problem?: string;
}

export type RequiredOutputStatus = "complete" | "missing" | "truncated";

export interface RequiredOutputReport {
  status: RequiredOutputStatus;
  /** Declared names whose heading is absent or empty. */
  missing: string[];
  /** The subset of `missing` whose heading exists but has no content. */
  empty: string[];
  /** Declared names with a non-empty heading section. */
  present: string[];
  /** Harness-derived checks that could not be verified or did not match. */
  failed: string[];
  checks: RequiredOutputCheck[];
  /** True only when this dispatch actually asked the same session once more. */
  reasked?: boolean;
  reaskFailure?: string;
}

export interface RequiredOutputResult {
  text?: string;
  ok?: boolean;
  stopReason?: string;
  killCause?: string;
  errorStop?: unknown;
  exitCode?: number | null;
  usage?: { turns?: number };
}

function nameProblem(value: unknown): string | undefined {
  if (typeof value !== "string") return "required output name must be a string";
  if (value === "" || value !== value.trim())
    return "required output name must be non-empty and trimmed";
  if (value.length > REQUIRED_OUTPUT_NAME_MAX)
    return `required output name must be at most ${String(REQUIRED_OUTPUT_NAME_MAX)} characters`;
  if (/\p{Cc}/u.test(value) || value.includes("\n") || value.includes("\r"))
    return "required output name must be one printable line";
  if (value.startsWith("#")) return "required output name must not start with #";
  return undefined;
}

/** Validate and normalise a declaration without looking at any brief prose. */
export function normaliseRequiredOutputs(value: unknown): RequiredOutputItem[] {
  if (!Array.isArray(value)) throw new Error("requiredOutputs must be an array of named items");
  if (value.length === 0) throw new Error("requiredOutputs must declare at least one item");
  if (value.length > REQUIRED_OUTPUTS_MAX)
    throw new Error(`requiredOutputs must declare at most ${String(REQUIRED_OUTPUTS_MAX)} items`);
  const seen = new Set<string>();
  return Array.from(value, (raw) => {
    const item: RequiredOutputItem =
      typeof raw === "string" ? { name: raw } : (raw as RequiredOutputItem);
    if (typeof item !== "object" || item === null || Array.isArray(item))
      throw new Error("each required output must be a name or an object with a name");
    const problem = nameProblem(item.name);
    if (problem !== undefined) throw new Error(problem);
    const key = labelKey(item.name);
    if (seen.has(key)) throw new Error(`duplicate required output name: ${item.name}`);
    seen.add(key);
    if (
      item.verify !== undefined &&
      item.verify !== "changed-files" &&
      item.verify !== "line-count"
    )
      throw new Error(`unknown required output verifier: ${String(item.verify)}`);
    if (item.verify === "line-count") {
      if (typeof item.path !== "string" || item.path === "")
        throw new Error(`line-count required output ${item.name} needs a path`);
      if (item.path.startsWith("/") || item.path.split(/[\\/]/).includes(".."))
        throw new Error(`line-count path must be repo-relative: ${item.path}`);
      if (typeof item.expected !== "number" && item.expected !== undefined)
        throw new Error(`line-count expectation for ${item.name} must be a number`);
      if (
        typeof item.expected === "number" &&
        (!Number.isSafeInteger(item.expected) || item.expected < 0)
      )
        throw new Error(`line-count expectation for ${item.name} must be a non-negative integer`);
    }
    if (
      item.verify === "changed-files" &&
      item.expected !== undefined &&
      !Array.isArray(item.expected)
    )
      throw new Error(`changed-files expectation for ${item.name} must be a string array`);
    if (
      item.expected !== undefined &&
      Array.isArray(item.expected) &&
      item.expected.some((p) => typeof p !== "string")
    )
      throw new Error(`changed-files expectation for ${item.name} must contain only strings`);
    return {
      name: item.name,
      ...(item.verify === undefined ? {} : { verify: item.verify }),
      ...(item.path === undefined ? {} : { path: item.path }),
      ...(item.expected === undefined ? {} : { expected: item.expected }),
    };
  });
}

/** The fixed prompt contract rendered from the structured declaration. */
export function requiredOutputsPrompt(prompt: string, declaration: unknown): string {
  if (declaration === undefined) return prompt;
  const items = normaliseRequiredOutputs(declaration);
  const headings = items.map((item) => `## ${item.name}`).join("\n");
  const block = [
    REQUIRED_OUTPUTS_PROMPT_HEADING,
    "",
    "Your final report must contain each of these labelled sections. Use the exact `##` heading line, followed by non-empty content:",
    headings,
    "Do not put a required heading inside a code fence, quote, bullet, table or indented block. Finish with `Task complete: required outputs delivered.`",
  ].join("\n");
  return prompt.endsWith(block) ? prompt : `${prompt}\n\n${block}`;
}

/** Add the declaration and its prompt contract; an absent declaration is a no-op. */
export function withRequiredOutputs<
  T extends {
    prompt: string;
    requiredOutputs?: readonly RequiredOutputDeclaration[];
  },
>(spec: T): T {
  if (spec.requiredOutputs === undefined) return spec;
  const items = normaliseRequiredOutputs(spec.requiredOutputs);
  return {
    ...spec,
    requiredOutputs: items,
    prompt: requiredOutputsPrompt(spec.prompt, items),
  };
}

interface Heading {
  name: string;
  level: number;
}

export interface RequiredOutputSection extends Heading {
  content: string;
}

interface SectionDraft extends Heading {
  content: string[];
}

function headingOf(line: string): Heading | undefined {
  const match = /^(#{1,6})[ \t]+(.+?)[ \t]*$/.exec(line);
  if (match === null) return undefined;
  const name = (match[2] ?? "").replace(/:$/, "").trim();
  if (name === "") return undefined;
  return { name, level: (match[1] ?? "").length };
}

interface Fence {
  char: "`" | "~";
  length: number;
}

function fenceOpening(line: string): Fence | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);
  const marker = match?.[1];
  if (marker === undefined) return undefined;
  return { char: marker[0] as "`" | "~", length: marker.length };
}

function fenceClosing(line: string, fence: Fence): boolean {
  const match = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
  const marker = match?.[1];
  return marker !== undefined && marker[0] === fence.char && marker.length >= fence.length;
}

function labelKey(name: string): string {
  return name.trim().replace(/:$/, "").replace(/\s+/gu, " ").toLocaleLowerCase();
}

/** Read sections using labels only; no free-prose keyword or value is inferred. */
export function readRequiredOutputSections(text: string): RequiredOutputSection[] {
  const sections: SectionDraft[] = [];
  let current: SectionDraft | undefined;
  let fence: Fence | undefined;
  const finish = (): void => {
    if (current !== undefined) sections.push(current);
    current = undefined;
  };
  for (const line of text.split(/\r\n|\n|\r/)) {
    if (fence !== undefined) {
      current?.content.push(line);
      if (fenceClosing(line, fence)) fence = undefined;
      continue;
    }
    const opening = fenceOpening(line);
    if (opening !== undefined) {
      current?.content.push(line);
      fence = opening;
      continue;
    }
    const heading = headingOf(line);
    if (heading !== undefined) {
      // Only level-one/two headings open sections. A level-two declared label
      // remains recognizable after a report's level-one title; deeper headings
      // stay content and can never impersonate a declared label.
      if (heading.level <= 2) {
        if (current !== undefined) finish();
        current = { ...heading, content: [] };
      } else {
        current?.content.push(line);
      }
      continue;
    }
    current?.content.push(line);
  }
  finish();
  return sections.map((section) => ({
    name: section.name,
    level: section.level,
    content: section.content.join("\n"),
  }));
}

/** The last section with this exact label wins; absence and emptiness stay distinct. */
export function readRequiredOutputSection(text: string, name: string): string | undefined {
  const wanted = labelKey(name);
  const matches = readRequiredOutputSections(text).filter(
    (section) => section.level === 2 && labelKey(section.name) === wanted,
  );
  return matches.at(-1)?.content;
}

function cutOff(result: RequiredOutputResult): boolean {
  const text = result.text ?? "";
  if (result.stopReason === "length") return true;
  if (result.stopReason === "error" || result.stopReason === "aborted") return true;
  if (result.errorStop !== undefined) return true;
  if (result.exitCode !== undefined && result.exitCode !== 0) return true;
  // A harness kill is cut off even if the child managed to write a completion
  // line before the bound fired. The bound, not the prose, owns that verdict.
  if (result.killCause !== undefined) return true;
  // A declared report has its own completion contract, including for a short
  // run: labels alone do not prove that the child finished its answer.
  if (!looksLikeCompletion(text)) return true;
  return isTruncatedNarration(text, result.usage?.turns ?? 0);
}

/** Check declared labels and classify complete, complete-but-missing, and cut off. */
export function checkRequiredOutputs(
  result: RequiredOutputResult,
  declaration: unknown,
): RequiredOutputReport | undefined {
  if (declaration === undefined) return undefined;
  const items = normaliseRequiredOutputs(declaration);
  const text = result.text ?? "";
  const checks: RequiredOutputCheck[] = items.map((item) => {
    const content = readRequiredOutputSection(text, item.name);
    const section: RequiredOutputSectionState =
      content === undefined ? "missing" : content.trim() === "" ? "empty" : "present";
    return {
      name: item.name,
      section,
      verification: item.verify === undefined ? "claimed" : "not-verified",
    };
  });
  const missing = checks.filter((check) => check.section !== "present").map((check) => check.name);
  const empty = checks.filter((check) => check.section === "empty").map((check) => check.name);
  const present = checks.filter((check) => check.section === "present").map((check) => check.name);
  const truncated = cutOff(result);
  return {
    status: truncated ? "truncated" : missing.length > 0 ? "missing" : "complete",
    missing,
    empty,
    present,
    failed: [],
    checks,
  };
}

function names(values: readonly string[]): string {
  return values.join(", ");
}

/** The one report line shared by single, batch and driver-facing readers. */
export function requiredOutputReportLine(report: RequiredOutputReport): string {
  const missing = report.missing.length > 0 ? `missing: ${names(report.missing)}` : "";
  const empty = report.empty.length > 0 ? `empty: ${names(report.empty)}` : "";
  const failed = report.failed.length > 0 ? `not verified: ${names(report.failed)}` : "";
  const details = [missing, empty, failed].filter((part) => part !== "").join("; ");
  const reask =
    report.reasked === true
      ? `; re-ask attempted${report.reaskFailure === undefined ? "" : ` (${report.reaskFailure})`}`
      : "";
  if (report.status === "truncated")
    return `REQUIRED OUTPUTS: CUT OFF — no completion summary${details === "" ? "" : `; ${details}`}${reask}`;
  if (report.status === "missing")
    return `REQUIRED OUTPUTS: MISSING${details === "" ? "" : ` — ${details}`}${reask}`;
  const verified = report.checks
    .filter((check) => check.verification === "verified")
    .map((check) => check.name);
  const claimed = report.checks
    .filter((check) => check.verification === "claimed")
    .map((check) => check.name);
  const verification = [
    verified.length > 0 ? `harness-verified: ${names(verified)}` : "",
    claimed.length > 0 ? `child-claimed: ${names(claimed)}` : "",
  ]
    .filter((part) => part !== "")
    .join("; ");
  return `REQUIRED OUTPUTS: COMPLETE — all declared items present${verification === "" ? "" : ` (${verification})`}${reask}`;
}
