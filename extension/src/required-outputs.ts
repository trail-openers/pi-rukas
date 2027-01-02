import path from "node:path";
import { dispatchReportDone, requiredOutputReportIncomplete } from "./dispatch-report-done.ts";
import {
  hasExplicitRequiredOutputFailure,
  isExplicitReportCut,
  isTruncatedNarration,
  looksLikeRequiredOutputCompletion,
} from "./report-completeness.ts";
import { validateRequiredOutputs } from "./required-output-contract.ts";
import { requiredOutputReask } from "./required-output-reask.ts";
import type { RequiredOutputReaskOptions } from "./required-output-reask.ts";
import { withoutRequiredOutputContract } from "./required-output-report-text.ts";
import { nameOf, readRequiredOutputSection } from "./required-output-sections.ts";
import type {
  RequiredOutputBaseline,
  RequiredOutputCheck,
  RequiredOutputCheckRow,
  RequiredOutputItem,
  RequiredOutputReaskResult,
} from "./required-output-types.ts";
import {
  captureRequiredOutputBase,
  captureRequiredOutputBaseline,
  harnessVerified,
  requiredOutputState,
  verifyRequiredOutputs,
} from "./required-output-verification.ts";
import type { DispatchResult, DispatchSpec } from "./types.ts";

export { requiredOutputParams } from "./required-output-schema.ts";
export {
  requiredOutputReask,
  requiredOutputReaskForDispatch,
} from "./required-output-reask.ts";
export type { RequiredOutputReaskOptions } from "./required-output-reask.ts";
export {
  captureRequiredOutputBase,
  captureRequiredOutputBaseline,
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

type ReportResult = Pick<
  DispatchResult,
  | "text"
  | "ok"
  | "stopReason"
  | "killCause"
  | "errorStop"
  | "exitCode"
  | "usage"
  | "textFromStderr"
  | "requiredOutputCheck"
>;

/** A declared report that could not be finalized still names every item it owes. */
export function requiredOutputFinalizationFailure(
  declaration: readonly RequiredOutputItem[],
  original: DispatchResult,
  err: unknown,
  role?: string,
): DispatchResult {
  const entries = declaration.map((item) => ({
    name: typeof item === "string" ? item : item.name,
    derived: harnessVerified(item),
  }));
  const check: NonNullable<DispatchResult["requiredOutputCheck"]> = {
    status: "missing",
    present: entries.filter((entry) => entry.derived).map((entry) => entry.name),
    missing: entries.filter((entry) => !entry.derived).map((entry) => entry.name),
    empty: [],
    failed: [],
    finalizationError: String(err),
    checks: entries.map((entry) => ({
      name: entry.name,
      section: entry.derived ? "present" : "missing",
      verification: entry.derived ? "not-verified" : "claimed",
      problem: String(err),
    })),
  };
  let preserved: DispatchResult;
  try {
    preserved = { ...original };
  } catch {
    preserved = {
      role: role ?? original?.role ?? "developer",
      ok: false,
      text: "",
      toolUses: [],
      ms: 0,
      exitCode: null,
    };
  }
  return {
    ...preserved,
    role: role ?? original?.role ?? "developer",
    ok: false,
    requiredOutputCheck: check,
    requiredOutputs: check,
  };
}

function cutOff(result: ReportResult): boolean {
  if (result.textFromStderr === true || isExplicitReportCut(result)) return true;
  if (result.requiredOutputCheck?.finalizationError !== undefined) return false;
  const text = result.text ?? "";
  if (hasExplicitRequiredOutputFailure(text)) return false;
  return (
    !looksLikeRequiredOutputCompletion(text) || isTruncatedNarration(text, result.usage?.turns ?? 0)
  );
}

/** Check presence and report shape without judging the content of a section. */
export function checkRequiredOutputs(
  result: ReportResult,
  declaration: readonly RequiredOutputItem[],
): RequiredOutputCheck {
  const items = validateRequiredOutputs([...declaration]) ?? [];
  const reportText = withoutRequiredOutputContract(result.text ?? "", items);
  const present: string[] = [];
  const missing: string[] = [];
  const empty: string[] = [];
  const checks: RequiredOutputCheckRow[] = [];
  for (const item of items) {
    const name = nameOf(item);
    const verified = harnessVerified(item);
    const declaredSection = readRequiredOutputSection(reportText, item);
    const section = verified ? { present: true, empty: false } : declaredSection;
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
  const cut = cutOff(result);
  const reportFailed = hasExplicitRequiredOutputFailure(result.text ?? "");
  return {
    status: cut ? "truncated" : reportFailed || missing.length > 0 ? "missing" : "complete",
    present,
    missing,
    empty,
    failed: [],
    ...(reportFailed ? { reportFailed: true } : {}),
    checks,
  };
}

function unique(names: readonly string[]): string[] {
  return [...new Set(names)];
}

function failedNames(check: RequiredOutputCheck): string[] {
  return unique([
    ...check.missing,
    ...check.empty,
    ...check.failed,
    ...(check.reportFailed === true ? (check.checks ?? []).map((row) => row.name) : []),
    ...(check.verification ?? []).filter((row) => row.status === "failed").map((row) => row.name),
    ...(check.checks ?? [])
      .filter((row) => row.section !== "present" || row.verification === "not-verified")
      .map((row) => row.name),
  ]);
}

function reaskSuffix(check: RequiredOutputCheck): string {
  if (check.reask?.attempted !== true && check.reasked !== true) return "";
  return `; re-ask attempted${check.reaskFailure === undefined ? "" : ` (${check.reaskFailure})`}`;
}

/** A single report line shared by single and batch renderers. */
export function requiredOutputReportLine(result: DispatchResult): string {
  const check = result.requiredOutputCheck ?? result.requiredOutputs;
  if (!check) return "";
  const suffix = failedNames(check).length > 0 ? ` — ${failedNames(check).join(", ")}` : "";
  const reask = reaskSuffix(check);
  if (check.finalizationError !== undefined)
    return `REQUIRED OUTPUTS: finalization failed${suffix}${reask}`;
  if (check.reportFailed === true)
    return `REQUIRED OUTPUTS: complete report, not delivered${suffix}${reask}`;
  if (check.status === "truncated" || cutOff(result))
    return `REQUIRED OUTPUTS: cut off${suffix}${reask}`;
  if (requiredOutputReportIncomplete(check) || failedNames(check).length > 0) {
    if (
      check.missing.length === 0 &&
      check.empty.length === 0 &&
      (check.failed.length > 0 ||
        check.verification?.some((row) => row.status === "failed") === true ||
        check.checks?.some((row) => row.verification === "not-verified") === true)
    )
      return `REQUIRED OUTPUTS: complete report, not verified — ${failedNames(check).join(", ")}${reask}`;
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

function continuationRan(outcome: RequiredOutputReaskResult): boolean {
  if (outcome.ran !== undefined) return outcome.ran;
  return (
    outcome.ok ||
    !["no-session", "no-write-fence", "unverified-role", "spawn-failed", "aborted"].includes(
      outcome.reason ?? "",
    )
  );
}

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

function reaskEligible(result: DispatchResult): boolean {
  return (
    result.role === "developer" &&
    result.ok === true &&
    result.killCause === undefined &&
    result.errorStop === undefined &&
    result.textFromStderr !== true &&
    (result.exitCode === undefined || result.exitCode === 0) &&
    result.stopReason !== "aborted" &&
    result.stopReason !== "error"
  );
}

/** Finish a dispatch's required-output contract, with at most one continuation. */
export async function finalizeRequiredOutputs(
  declaration: readonly RequiredOutputItem[] | undefined,
  original: DispatchResult,
  opts: {
    cwd?: string;
    base?: string | null;
    baseline?: RequiredOutputBaseline | null;
    reask?: import("./types.ts").RequiredOutputReask;
    signal?: AbortSignal;
  } = {},
): Promise<DispatchResult> {
  const items = validateRequiredOutputs(declaration);
  if (items === undefined) return original;
  try {
    return await finalizeRequiredOutputsValidated(items, original, opts);
  } catch (err) {
    return requiredOutputFinalizationFailure(items, original, err);
  }
}

async function finalizeRequiredOutputsValidated(
  items: readonly RequiredOutputItem[],
  original: DispatchResult,
  opts: {
    cwd?: string;
    base?: string | null;
    baseline?: RequiredOutputBaseline | null;
    reask?: import("./types.ts").RequiredOutputReask;
    signal?: AbortSignal;
  },
): Promise<DispatchResult> {
  const previous = original.requiredOutputCheck ?? original.requiredOutputs;
  const alreadyReasked = previous?.reask?.attempted === true || previous?.reasked === true;
  const cwd = path.resolve(opts.cwd ?? process.cwd());
  const base = opts.base === undefined ? original.requiredOutputBase : opts.base;
  const baseline = opts.baseline === undefined ? original.requiredOutputBaseline : opts.baseline;
  const declarationKey = JSON.stringify(items);
  const report = reportKey(original);
  const finalization = previous?.finalization;
  const previousMayReask =
    opts.reask !== undefined &&
    !alreadyReasked &&
    reaskEligible(original) &&
    (previous?.status === "missing" || previous?.status === "truncated");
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
  if (
    opts.signal?.aborted &&
    opts.reask !== undefined &&
    (check.status === "missing" || check.status === "truncated")
  ) {
    result.ok = false;
    result.killCause = "abort";
    result.stopReason = "aborted";
    check = checkRequiredOutputs(result, items);
  }
  const canReask =
    !alreadyReasked &&
    opts.reask !== undefined &&
    !opts.signal?.aborted &&
    reaskEligible(result) &&
    (check.status === "missing" || check.status === "truncated");
  if (canReask && opts.reask !== undefined) {
    let outcome: RequiredOutputReaskResult;
    try {
      outcome = await opts.reask(result, items, opts.signal);
      if (opts.signal?.aborted) outcome = { ...outcome, ok: false, reason: "aborted" };
    } catch (err) {
      outcome = { ok: false, reason: (err as Error).message };
    }
    reask = {
      attempted: true,
      ok: outcome.ok,
      ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
    };
    reaskFailure = outcome.reason;
    const ran = continuationRan(outcome);
    if (ran) result.requiredOutputContinuation = { ...outcome, ran };
    if (outcome.ok && outcome.text !== undefined) {
      Object.assign(result, {
        // A continuation is a new final report, not an append to the first.
        // Merging a partial reply with the original would let the original
        // completion marker and sections hide omitted declared items.
        text: outcome.text,
        ok: outcome.exitCode === undefined || outcome.exitCode === 0,
        exitCode: outcome.exitCode === undefined ? 0 : outcome.exitCode,
        // The continuation is a new final turn. An absent stop reason must not
        // resurrect the first child's length-cut marker.
        stopReason: outcome.stopReason,
        ...(outcome.killCause === undefined ? {} : { killCause: outcome.killCause }),
        ...(outcome.errorStop === undefined ? {} : { errorStop: outcome.errorStop }),
        transcriptPath: outcome.transcriptPath ?? result.transcriptPath,
      });
      check = checkRequiredOutputs(result, items);
    } else if (!outcome.ok) {
      result.ok = false;
      if (ran) {
        result.exitCode = outcome.exitCode ?? outcome.exit?.exitCode ?? null;
        if (outcome.killCause !== undefined) result.killCause = outcome.killCause;
        if (outcome.stopReason !== undefined) result.stopReason = outcome.stopReason;
        else if (!["spawn-failed"].includes(outcome.reason ?? "")) result.stopReason = "length";
      }
      check = checkRequiredOutputs(result, items);
    }
    if (opts.signal?.aborted) {
      result.killCause = "abort";
      result.stopReason = "aborted";
      check = checkRequiredOutputs(result, items);
    }
  }
  const verification = verifyRequiredOutputs(items, cwd, { base, baseline });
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
  if (reask !== undefined) check.reask = reask;
  if (reask !== undefined || previous?.reasked === true) check.reasked = true;
  if (reaskFailure !== undefined) check.reaskFailure = reaskFailure;
  check.finalization = {
    declaration: declarationKey,
    report,
    cwd,
    ...(base === undefined ? {} : { base }),
    ...(baseline === undefined ? {} : { baseline }),
  };
  const done = dispatchReportDone({
    ...result,
    requiredOutputCheck: check,
    requiredOutputs: check,
  });
  return {
    ...result,
    ok: done,
    requiredOutputCheck: check,
    requiredOutputs: check,
    ...(result.requiredOutputBase === undefined
      ? {}
      : { requiredOutputBase: result.requiredOutputBase }),
    ...(result.requiredOutputBaseline === undefined
      ? {}
      : { requiredOutputBaseline: result.requiredOutputBaseline }),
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
  opts: RequiredOutputReaskOptions = {},
): {
  requiredOutputs?: RequiredOutputItem[];
  reask?: import("./types.ts").RequiredOutputReask;
  requiredOutputBase?: string | null;
  requiredOutputBaseline?: RequiredOutputBaseline | null;
} {
  const declaration = validateRequiredOutputs(spec.requiredOutputs);
  if (declaration === undefined) return {};
  const reask = opts.writeFence === undefined ? undefined : requiredOutputReask(spec, opts);
  const { requiredOutputBase: _base, requiredOutputBaseline: _baseline, ...clean } = spec;
  return {
    requiredOutputs: declaration,
    ...(reask === undefined ? {} : { reask }),
    ...requiredOutputState({ ...clean, requiredOutputs: declaration }),
  };
}
