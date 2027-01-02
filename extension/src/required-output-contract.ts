/** Declaration validation and the fixed final-report contract rendered into a brief. */
import { labelKey, nameOf } from "./required-output-sections.ts";
import {
  harnessVerified,
  requiredOutputState,
  verificationOf,
} from "./required-output-verification.ts";
import type { DispatchSpec, RequiredOutputItem } from "./types.ts";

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
    const item: RequiredOutputItem =
      typeof raw === "string"
        ? raw
        : typeof raw === "object" && raw !== null && !Array.isArray(raw)
          ? ({
              ...(raw as Record<string, unknown>),
            } as unknown as RequiredOutputItem)
          : (() => {
              throw new Error("requiredOutputs items must be names or declaration objects");
            })();
    const name = nameOf(item);
    if (typeof name !== "string" || name.trim() === "")
      throw new Error("requiredOutputs item names must be non-empty strings");
    if (
      name !== name.trim() ||
      name.length > MAX_NAME ||
      /[\p{Cc}]/u.test(name) ||
      name.startsWith("#")
    )
      throw new Error(`requiredOutputs item name is invalid: ${JSON.stringify(name)}`);
    const key = labelKey(name);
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
      (!Array.isArray(item.paths) || item.paths.some((p) => typeof p !== "string" || p === ""))
    )
      throw new Error(`requiredOutputs item ${JSON.stringify(name)} paths must be strings`);
    const kind = verificationOf(item);
    if (kind === "line-count") {
      if (typeof item.path !== "string" || item.path === "")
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
        if (!Array.isArray(item.expected) || item.expected.some((p) => typeof p !== "string"))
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
    ...claimed.map((item) => `## ${nameOf(item)}`),
    ...(verified.length === 0
      ? []
      : [
          "",
          `Harness-verified items (derived from git or the filesystem, never from your report): ${verified.map(nameOf).join(", ")}.`,
        ]),
    "",
    "Finish with `Task complete: required outputs delivered.`",
    "",
    "For other items, the section is a claim about your work, not a harness-verified result.",
  ].join("\n");
}

/** Add the contract and capture the verification base without changing an undeclared brief. */
export function withRequiredOutputContract(spec: DispatchSpec): DispatchSpec {
  const declaration = validateRequiredOutputs(spec.requiredOutputs);
  if (declaration === undefined) return spec;
  const contract = requiredOutputContract(declaration);
  return {
    ...spec,
    requiredOutputs: declaration,
    ...requiredOutputState(spec),
    prompt: spec.prompt.includes(contract) ? spec.prompt : `${spec.prompt}\n\n${contract}`,
  };
}

/** Compatibility spelling for callers that use the shorter helper name. */
export function withRequiredOutputs<T extends DispatchSpec>(spec: T): T {
  return withRequiredOutputContract(spec) as T;
}

/** Render only the contract block, or return the original brief byte-for-byte. */
export function requiredOutputsPrompt(prompt: string, declaration: unknown): string {
  if (declaration === undefined) return prompt;
  const contract = requiredOutputContract(validateRequiredOutputs(declaration) ?? []);
  return prompt.endsWith(contract) ? prompt : `${prompt}\n\n${contract}`;
}

/** Compatibility spelling for declaration validation. */
export function normaliseRequiredOutputs(value: unknown): RequiredOutputItem[] {
  return validateRequiredOutputs(value) ?? [];
}
