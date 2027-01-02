import path from "node:path";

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
import { validateRequiredOutputs } from "./required-output-contract.ts";
import { requiredOutputReask } from "./required-output-reask.ts";
import { nameOf, readRequiredOutputSection } from "./required-output-sections.ts";
import {
  captureRequiredOutputBase,
  harnessVerified,
  requiredOutputState,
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

export {
  normaliseRequiredOutputs,
  requiredOutputContract,
  requiredOutputsPrompt,
  validateRequiredOutputs,
  withRequiredOutputContract,
  withRequiredOutputs,
} from "./required-output-contract.ts";

function cutOff(
  result: Pick<
    DispatchResult,
    | "text"
    | "ok"
    | "stopReason"
    | "killCause"
    | "errorStop"
    | "exitCode"
    | "usage"
    | "textFromStderr"
  >,
): boolean {
  if (result.textFromStderr === true || isExplicitReportCut(result)) return true;
  const text = result.text ?? "";
  // Labels alone do not prove completion, even on a short report.
  if (!looksLikeCompletion(text)) return true;
  return isTruncatedNarration(text, result.usage?.turns ?? 0);
}

/** Check presence and report shape without judging the content of a section. */
export function checkRequiredOutputs(
  result: Pick<
    DispatchResult,
    | "text"
    | "ok"
    | "stopReason"
    | "killCause"
    | "errorStop"
    | "exitCode"
    | "usage"
    | "textFromStderr"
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
    const declaredSection = readRequiredOutputSection(result.text ?? "", item);
    // Harness-derived items do not require a child section, but a section the
    // child does supply is still a labelled claim and must not be empty.
    const section =
      verified && !declaredSection.present ? { present: true, empty: false } : declaredSection;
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

/** The report inputs that can change the required-output verdict. */
function reportKey(result: DispatchResult): string {
  return JSON.stringify([
    result.text,
    result.exitCode,
    result.stopReason,
    result.killCause,
    result.errorStop,
    result.textFromStderr,
    result.usage?.turns,
  ]);
}

/** Finish a dispatch's required-output contract, with at most one continuation. */
export async function finalizeRequiredOutputs(
  declaration: readonly RequiredOutputItem[] | undefined,
  original: DispatchResult,
  opts: {
    cwd?: string;
    base?: string | null;
    baseline?: import("./required-output-types.ts").RequiredOutputBaseline | null;
    reask?: import("./types.ts").RequiredOutputReask;
  } = {},
): Promise<DispatchResult> {
  const items = validateRequiredOutputs(declaration);
  if (items === undefined) return original;
  const previous = original.requiredOutputCheck ?? original.requiredOutputs;
  const alreadyReasked = previous?.reask?.attempted === true || previous?.reasked === true;
  const cwd = path.resolve(opts.cwd ?? process.cwd());
  const base = opts.base === undefined ? original.requiredOutputBase : opts.base;
  const baseline = opts.baseline === undefined ? original.requiredOutputBaseline : opts.baseline;
  const declarationKey = JSON.stringify(items);
  const report = reportKey(original);
  const previousMayReask =
    opts.reask !== undefined &&
    !alreadyReasked &&
    original.role === "developer" &&
    original.ok === true &&
    original.killCause === undefined &&
    original.errorStop === undefined &&
    (previous?.status === "missing" ||
      (previous?.status === "truncated" && previous.missing.length > 0));
  const finalization = previous?.finalization;
  if (
    finalization?.declaration === declarationKey &&
    finalization.report === report &&
    finalization.cwd === cwd &&
    finalization.base === base &&
    finalization.baseline === baseline &&
    !previousMayReask
  )
    return original;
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
  const verification = verifyRequiredOutputs(items, cwd, {
    base,
    baseline,
    report: result.text,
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
  check.finalization = {
    declaration: declarationKey,
    report,
    cwd,
    ...(base === undefined ? {} : { base }),
    ...(baseline === undefined ? {} : { baseline }),
  };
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
    {
      cwd: spec.cwd,
      base: spec.requiredOutputBase,
      baseline: spec.requiredOutputBaseline,
      reask,
    },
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
  requiredOutputBaseline?: import("./required-output-types.ts").RequiredOutputBaseline | null;
} {
  const declaration = validateRequiredOutputs(spec.requiredOutputs);
  if (declaration === undefined) return {};
  const reask = opts.writeFence === undefined ? undefined : requiredOutputReask(spec, opts);
  return {
    requiredOutputs: declaration,
    ...(reask === undefined ? {} : { reask }),
    ...requiredOutputState(spec),
  };
}
