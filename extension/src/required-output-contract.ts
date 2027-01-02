/** Declaration validation and the fixed final-report contract rendered into a brief. */
import { scanReportMarkdown } from "./report-markdown.ts";
import { labelKey, nameOf } from "./required-output-sections.ts";
import type {
  RequiredOutputDeclarationObject,
  RequiredOutputItem,
} from "./required-output-types.ts";
import {
  harnessVerified,
  requiredOutputState,
  verificationOf,
} from "./required-output-verification.ts";
import type { DispatchSpec } from "./types.ts";

const MAX_NAME = 200;

/** Validate a declaration at the tool/internal-call boundary, before a job exists. */
export function validateRequiredOutputs(value: unknown): RequiredOutputItem[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0)
    throw new Error("requiredOutputs must be a non-empty array of named items");
  if (value.length > 100) throw new Error("requiredOutputs accepts at most 100 items");
  const seen = new Set<string>();
  const out: RequiredOutputItem[] = [];
  for (const raw of value) {
    if (typeof raw !== "string" && (typeof raw !== "object" || raw === null || Array.isArray(raw)))
      throw new Error("requiredOutputs items must be names or declaration objects");
    if (typeof raw !== "string") {
      const allowed = new Set(["name", "verify", "paths", "path", "maxLines", "expected"]);
      const unknown = Object.keys(raw).find((key) => !allowed.has(key));
      if (unknown !== undefined)
        throw new Error(`requiredOutputs item has an unknown field: ${unknown}`);
    }
    const item: RequiredOutputItem =
      typeof raw === "string"
        ? raw
        : ({
            ...(raw as Record<string, unknown>),
          } as unknown as RequiredOutputDeclarationObject);
    const name = nameOf(item);
    if (typeof name !== "string" || name.trim() === "")
      throw new Error("requiredOutputs item names must be non-empty strings");
    if (
      name !== name.trim() ||
      name.length > MAX_NAME ||
      /[\p{Cc}\u2028\u2029]/u.test(name) ||
      name.startsWith("#") ||
      name.includes("`")
    )
      throw new Error(`requiredOutputs item name is invalid: ${JSON.stringify(name)}`);
    const rendered = scanReportMarkdown(`## ${name}`)[0];
    if (
      rendered?.heading?.level !== 2 ||
      rendered.visible === "" ||
      labelKey(rendered.heading.name) !== labelKey(name)
    )
      throw new Error(
        `requiredOutputs item name cannot be rendered as one heading: ${JSON.stringify(name)}`,
      );
    const key = labelKey(name);
    if (key === "required report sections")
      throw new Error(
        `requiredOutputs item name is reserved for the fixed contract: ${JSON.stringify(name)}`,
      );
    if (seen.has(key))
      throw new Error(`requiredOutputs contains duplicate item ${JSON.stringify(name)}`);
    seen.add(key);
    if (typeof item === "string") {
      out.push(item);
      continue;
    }
    if (
      item.verify !== undefined &&
      item.verify !== "changed-files" &&
      item.verify !== "line-count"
    )
      throw new Error(
        `requiredOutputs item ${JSON.stringify(name)} has an unknown verification kind`,
      );
    if (
      item.paths !== undefined &&
      (!Array.isArray(item.paths) ||
        item.paths.some(
          (p) =>
            typeof p !== "string" ||
            p === "" ||
            /[\p{Cc}\u2028\u2029]/u.test(p) ||
            p.startsWith("/") ||
            p.split(/[\\/]/).includes(".."),
        ))
    )
      throw new Error(`requiredOutputs item ${JSON.stringify(name)} paths must be strings`);
    const kind = verificationOf(item);
    if (kind === "changed-files" && (item.path !== undefined || item.maxLines !== undefined))
      throw new Error(
        `requiredOutputs changed-files item ${JSON.stringify(name)} cannot carry a file or line cap`,
      );
    if (kind === "changed-files" && (item.paths === undefined) === (item.expected === undefined))
      throw new Error(
        `requiredOutputs changed-files item ${JSON.stringify(name)} needs exactly one of paths or an exact expectation`,
      );
    if (kind === "line-count" && item.paths !== undefined)
      throw new Error(`requiredOutputs line-count item ${JSON.stringify(name)} cannot carry paths`);
    if (kind === "line-count") {
      if ((item.expected === undefined) === (item.maxLines === undefined))
        throw new Error(
          `requiredOutputs line-count item ${JSON.stringify(name)} needs exactly one of expected or maxLines`,
        );
      if (
        typeof item.path !== "string" ||
        item.path === "" ||
        /[\p{Cc}\u2028\u2029]/u.test(item.path)
      )
        throw new Error(`requiredOutputs line-count item ${JSON.stringify(name)} needs a path`);
      if (item.path.startsWith("/") || item.path.split(/[\\/]/).includes(".."))
        throw new Error(`requiredOutputs line-count path must be repo-relative: ${item.path}`);
    }
    if (
      item.maxLines !== undefined &&
      (typeof item.maxLines !== "number" ||
        !Number.isSafeInteger(item.maxLines) ||
        item.maxLines < 0)
    )
      throw new Error(
        `requiredOutputs item ${JSON.stringify(name)} maxLines must be a non-negative integer`,
      );
    if (item.expected !== undefined) {
      if (kind === "changed-files") {
        if (
          !Array.isArray(item.expected) ||
          item.expected.some(
            (p) =>
              typeof p !== "string" ||
              p === "" ||
              /[\p{Cc}\u2028\u2029]/u.test(p) ||
              p.startsWith("/") ||
              p.split(/[\\/]/).includes(".."),
          )
        )
          throw new Error("requiredOutputs changed-files expectation must be a string array");
      } else if (kind === "line-count") {
        if (
          typeof item.expected !== "number" ||
          !Number.isSafeInteger(item.expected) ||
          item.expected < 0
        )
          throw new Error("requiredOutputs line-count expectation must be a non-negative integer");
      } else {
        throw new Error(
          `requiredOutputs item ${JSON.stringify(name)} has an expectation without a verifier`,
        );
      }
    }
    out.push(item);
  }
  return out;
}

/** The fixed contract rendered into a brief only when a declaration exists. */
export function requiredOutputContract(declaration: readonly RequiredOutputItem[]): string {
  const items = validateRequiredOutputs([...declaration]) ?? [];
  const claimed = items.filter((item) => !harnessVerified(item));
  const verified = items.filter(harnessVerified);
  return [
    "## Required report sections",
    "",
    claimed.length === 0
      ? "The harness derives every declared item itself; no child-supplied section is required."
      : "Your final report MUST contain one top-level heading for every child-claimed item, followed by non-empty content. Use exactly these heading lines; do not put them inside code fences, quotes, lists, tables or indented blocks:",
    "",
    // Keep the examples inert in the brief itself: an echoed contract must
    // not manufacture live headings which the report checker could count.
    ...claimed.map((item) => `- \`## ${nameOf(item)}\``),
    ...(verified.length === 0
      ? []
      : [
          "",
          `Harness-verified items (derived from git or the filesystem, never from your report): ${verified.map(nameOf).join(", ")}.`,
        ]),
    "",
    "For other items, the section is a claim about your work, not a harness-verified result.",
    "",
    "Finish with `Task complete: required outputs delivered.`",
  ].join("\n");
}

/** Add the contract and capture the verification base without changing an undeclared brief. */
export function withRequiredOutputContract(spec: DispatchSpec): DispatchSpec {
  const declaration = validateRequiredOutputs(spec.requiredOutputs);
  if (declaration === undefined) return spec;
  const contract = requiredOutputContract(declaration);
  const { requiredOutputBase: _base, requiredOutputBaseline: _baseline, ...clean } = spec;
  const fresh = { ...clean, requiredOutputs: declaration };
  return {
    ...fresh,
    ...requiredOutputState(fresh),
    prompt: spec.prompt.endsWith(contract) ? spec.prompt : `${spec.prompt}\n\n${contract}`,
  };
}

export function withRequiredOutputs<T extends DispatchSpec>(spec: T): T {
  return withRequiredOutputContract(spec) as T;
}

export function requiredOutputsPrompt(prompt: string, declaration: unknown): string {
  if (declaration === undefined) return prompt;
  const contract = requiredOutputContract(validateRequiredOutputs(declaration) ?? []);
  return prompt.endsWith(contract) ? prompt : `${prompt}\n\n${contract}`;
}

export function normaliseRequiredOutputs(value: unknown): RequiredOutputItem[] {
  return validateRequiredOutputs(value) ?? [];
}
