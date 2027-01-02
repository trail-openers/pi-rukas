/**
 * Required final-report sections for dispatches.
 *
 * The declaration is data on `DispatchSpec`, never prose mined from a brief.
 * A child satisfies a child-claimed item with a top-level `## <name>` heading
 * followed by non-empty content. Fenced, indented, quoted, bulleted, table and
 * nested-heading lookalikes do not count. Content is never judged for truth.
 */
import {
  isExplicitReportCut,
  isTruncatedNarration,
  looksLikeCompletion,
} from "./report-completeness.ts";
import { requiredOutputReask } from "./required-output-reask.ts";
import { labelKey, nameOf, readRequiredOutputSection } from "./required-output-sections.ts";
import {
  captureRequiredOutputBase,
  harnessVerified,
  verificationOf,
  verifyRequiredOutputs,
} from "./required-output-verification.ts";
import type {
  DispatchResult,
  DispatchSpec,
  RequiredOutputCheck,
  RequiredOutputCheckRow,
  RequiredOutputItem,
  RequiredOutputReaskResult,
} from "./types.ts";

export { requiredOutputParams } from "./required-output-schema.ts";
export { requiredOutputReask } from "./required-output-reask.ts";
export type { RequiredOutputReaskOptions } from "./required-output-reask.ts";
export {
  captureRequiredOutputBase,
  verifyRequiredOutputs,
} from "./required-output-verification.ts";
export {
  readRequiredOutputSection,
  readRequiredOutputSections,
} from "./required-output-sections.ts";
export type { RequiredOutputSection } from "./required-output-sections.ts";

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
  const base =
    spec.requiredOutputBase === undefined
      ? captureRequiredOutputBase(spec)
      : spec.requiredOutputBase;
  return {
    ...spec,
    requiredOutputs: declaration,
    ...(base === undefined ? {} : { requiredOutputBase: base }),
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

function cutOff(
  result: Pick<
    DispatchResult,
    "text" | "ok" | "stopReason" | "killCause" | "errorStop" | "exitCode" | "usage"
  >,
): boolean {
  if (isExplicitReportCut(result)) return true;
  const text = result.text ?? "";
  // Labels alone do not prove completion, even on a short report.
  if (!looksLikeCompletion(text)) return true;
  return isTruncatedNarration(text, result.usage?.turns ?? 0);
}

/** Check presence and report shape without judging the content of a section. */
export function checkRequiredOutputs(
  result: Pick<
    DispatchResult,
    "text" | "ok" | "stopReason" | "killCause" | "errorStop" | "exitCode" | "usage"
  >,
  declaration: readonly RequiredOutputItem[],
): RequiredOutputCheck {
  const items = validateRequiredOutputs([...declaration]) ?? [];
  const present: string[] = [];
  const missing: string[] = [];
  const empty: string[] = [];
  const checks: RequiredOutputCheckRow[] = [];
  for (const item of items) {
    const name = nameOf(item);
    const verified = harnessVerified(item);
    const section = verified
      ? { present: true, empty: false }
      : readRequiredOutputSection(result.text ?? "", item);
    if (!section.present) missing.push(name);
    else if (section.empty) {
      empty.push(name);
      missing.push(name);
    } else present.push(name);
    checks.push({
      name,
      section: !section.present ? "missing" : section.empty ? "empty" : "present",
      verification: verified ? "not-verified" : "claimed",
    });
  }
  return {
    status: cutOff(result) ? "truncated" : missing.length > 0 ? "missing" : "complete",
    present,
    missing,
    empty,
    failed: [],
    checks,
  };
}

function unique(names: readonly string[]): string[] {
  return [...new Set(names)];
}

function failedNames(check: RequiredOutputCheck): string[] {
  return unique([...check.missing, ...check.empty, ...check.failed]);
}

/** A single report line shared by single and batch renderers. */
export function requiredOutputReportLine(
  result: Pick<DispatchResult, "requiredOutputCheck" | "requiredOutputs">,
): string {
  const check = result.requiredOutputCheck ?? result.requiredOutputs;
  if (!check) return "";
  const names = failedNames(check);
  const suffix = names.length > 0 ? ` — ${names.join(", ")}` : "";
  const reask =
    check.reasked === true
      ? `; re-ask attempted${check.reaskFailure === undefined ? "" : ` (${check.reaskFailure})`}`
      : "";
  if (check.status === "truncated") return `REQUIRED OUTPUTS: cut off${suffix}${reask}`;
  if (check.status === "missing") {
    if (check.missing.length === 0 && check.failed.length > 0)
      return `REQUIRED OUTPUTS: complete report, not verified — ${check.failed.join(", ")}${reask}`;
    const failed = check.failed.length > 0 ? `; not verified: ${check.failed.join(", ")}` : "";
    return `REQUIRED OUTPUTS: complete report, missing or empty${suffix}${failed}${reask}`;
  }
  const verified =
    check.checks?.filter((row) => row.verification === "verified").map((row) => row.name) ?? [];
  const claimed =
    check.checks?.filter((row) => row.verification === "claimed").map((row) => row.name) ?? [];
  const evidence = [
    verified.length > 0 ? `harness-verified: ${verified.join(", ")}` : "",
    claimed.length > 0 ? `child-claimed: ${claimed.join(", ")}` : "",
  ]
    .filter((part) => part !== "")
    .join("; ");
  return `REQUIRED OUTPUTS: complete — all declared items satisfied${evidence === "" ? "" : ` (${evidence})`}${reask}`;
}

function mergedUsage(
  before: DispatchResult["usage"],
  after: RequiredOutputReaskResult["usage"],
): DispatchResult["usage"] {
  if (!before) return after;
  if (!after) return before;
  const sum = (
    key:
      | "input"
      | "output"
      | "cacheRead"
      | "cacheWrite"
      | "cost"
      | "turns"
      | "toolCalls"
      | "toolErrors",
  ) => (before?.[key] ?? 0) + (after?.[key] ?? 0);
  return {
    input: sum("input"),
    output: sum("output"),
    cacheRead: sum("cacheRead"),
    cacheWrite: sum("cacheWrite"),
    cost: sum("cost"),
    turns: sum("turns"),
    ...(before.toolCalls === undefined && after.toolCalls === undefined
      ? {}
      : { toolCalls: sum("toolCalls") }),
    ...(before.toolErrors === undefined && after.toolErrors === undefined
      ? {}
      : { toolErrors: sum("toolErrors") }),
    ...(before.costFromProvider === undefined && after.costFromProvider === undefined
      ? {}
      : {
          costFromProvider: before.costFromProvider === true && after.costFromProvider === true,
        }),
  };
}

function continuationText(
  original: string,
  continued: string,
  items: readonly RequiredOutputItem[],
): string {
  const claimed = items.filter((item) => !harnessVerified(item));
  const full = claimed.every((item) => {
    const section = readRequiredOutputSection(continued, item);
    return section.present && !section.empty;
  });
  return full ? continued : `${original}\n\n${continued}`;
}

/** Finish a dispatch's required-output contract, with at most one continuation. */
export async function finalizeRequiredOutputs(
  declaration: readonly RequiredOutputItem[] | undefined,
  original: DispatchResult,
  opts: {
    cwd?: string;
    base?: string | null;
    reask?: import("./types.ts").RequiredOutputReask;
  } = {},
): Promise<DispatchResult> {
  const items = validateRequiredOutputs(declaration);
  if (items === undefined) return original;
  const previous = original.requiredOutputCheck ?? original.requiredOutputs;
  const alreadyReasked = previous?.reask?.attempted === true || previous?.reasked === true;
  const result: DispatchResult = {
    ...original,
    requiredOutputCheck: undefined,
    requiredOutputs: undefined,
  };
  let check = checkRequiredOutputs(result, items);
  let reask = previous?.reask;
  let reaskFailure = previous?.reaskFailure;
  const canReask =
    !alreadyReasked &&
    opts.reask !== undefined &&
    result.role === "developer" &&
    result.ok === true &&
    result.killCause === undefined &&
    result.errorStop === undefined &&
    (check.status === "missing" || (check.status === "truncated" && check.missing.length > 0));
  if (canReask && opts.reask !== undefined) {
    let outcome: RequiredOutputReaskResult;
    try {
      outcome = await opts.reask(result, items);
    } catch (err) {
      outcome = { ok: false, reason: (err as Error).message };
    }
    reask = {
      attempted: true,
      ok: outcome.ok,
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
    };
    reaskFailure = outcome.reason;
    if (outcome.ok && outcome.text !== undefined) {
      const text = continuationText(result.text, outcome.text, items);
      Object.assign(result, {
        text,
        ok: true,
        exitCode: outcome.exitCode === undefined ? 0 : outcome.exitCode,
        stopReason: outcome.stopReason,
        killCause: outcome.killCause,
        errorStop: outcome.errorStop,
        ms: result.ms + (outcome.ms ?? 0),
        usage: mergedUsage(result.usage, outcome.usage),
        transcriptPath: outcome.transcriptPath ?? result.transcriptPath,
      });
      check = checkRequiredOutputs(result, items);
    } else if (!outcome.ok) {
      result.ok = false;
      result.exitCode = outcome.exitCode ?? result.exitCode ?? 1;
      result.killCause = outcome.killCause;
      result.errorStop = outcome.errorStop;
      check = checkRequiredOutputs(result, items);
    }
  }
  const verification = verifyRequiredOutputs(items, opts.cwd ?? process.cwd(), {
    base: opts.base === undefined ? result.requiredOutputBase : opts.base,
  });
  const failed = verification.filter((row) => row.status === "failed").map((row) => row.name);
  check.failed = failed;
  if (verification.length > 0) check.verification = verification;
  check.checks = check.checks?.map((row) => {
    const verified = verification.find((candidate) => candidate.name === row.name);
    return verified === undefined
      ? row
      : {
          ...row,
          verification: verified.status === "verified" ? "verified" : "not-verified",
          ...(verified.value === undefined ? {} : { value: verified.value }),
          ...(verified.status === "failed" ? { problem: verified.detail } : {}),
        };
  });
  if (failed.length > 0 && check.status !== "truncated") check.status = "missing";
  if (reask !== undefined) {
    check.reask = reask;
    check.reasked = true;
  }
  if (reaskFailure !== undefined) check.reaskFailure = reaskFailure;
  return {
    ...result,
    ok: check.status === "complete" && failed.length === 0 ? result.ok : false,
    requiredOutputCheck: check,
    requiredOutputs: check,
    ...(result.requiredOutputBase === undefined
      ? {}
      : { requiredOutputBase: result.requiredOutputBase }),
  };
}

/** The synthetic result used when an aborted dispatch never spawns a child. */
export function abortedDispatch(
  spec: DispatchSpec,
  reask?: import("./types.ts").RequiredOutputReask,
): Promise<DispatchResult> {
  return finalizeRequiredOutputs(
    spec.requiredOutputs,
    {
      role: spec.role,
      ok: false,
      text: "",
      toolUses: [],
      ms: 0,
      exitCode: 137,
      killCause: "abort",
    },
    { cwd: spec.cwd, base: spec.requiredOutputBase, reask },
  );
}

/** Fields shared by PM, batch and driver job inputs. Absent declarations add no keys. */
export function requiredOutputJobFields(
  spec: DispatchSpec,
  opts: import("./required-output-reask.ts").RequiredOutputReaskOptions = {},
): {
  requiredOutputs?: RequiredOutputItem[];
  reask?: import("./types.ts").RequiredOutputReask;
  requiredOutputBase?: string | null;
} {
  const declaration = validateRequiredOutputs(spec.requiredOutputs);
  if (declaration === undefined) return {};
  const reask = opts.writeFence === undefined ? undefined : requiredOutputReask(spec, opts);
  const base =
    spec.requiredOutputBase === undefined
      ? captureRequiredOutputBase(spec)
      : spec.requiredOutputBase;
  return {
    requiredOutputs: declaration,
    ...(reask === undefined ? {} : { reask }),
    ...(base === undefined ? {} : { requiredOutputBase: base }),
  };
}
