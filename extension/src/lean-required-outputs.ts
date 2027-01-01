/** Shared required-output tracking for the lean direct developer children. */
import { enforceRequiredOutputs } from "./required-outputs-dispatch.ts";
import {
  checkRequiredOutputs,
  normaliseRequiredOutputs,
  withRequiredOutputs,
} from "./required-outputs.ts";
import type { RequiredOutputDeclaration } from "./required-outputs.ts";
import type { DispatchResult, DispatchSpec } from "./types.ts";

/** Collects report failures across all children of one direct step. */
export class RequiredOutputTracker {
  readonly declaration: readonly RequiredOutputDeclaration[] | undefined;
  private readonly missing = new Set<string>();
  private failed = false;
  private truncated = false;

  constructor(declaration: readonly RequiredOutputDeclaration[] | undefined) {
    if (declaration !== undefined) normaliseRequiredOutputs(declaration);
    this.declaration = declaration;
  }

  /** Add the declaration and fixed contract to a child spec. */
  prepare<T extends DispatchSpec>(spec: T): T {
    if (this.declaration === undefined) return spec;
    return withRequiredOutputs({ ...spec, requiredOutputs: this.declaration });
  }

  /** Enforce a stubbed/real result if necessary and record its report outcome. */
  async inspect(result: DispatchResult, spec: DispatchSpec, cwd: string): Promise<DispatchResult> {
    if (this.declaration === undefined) return result;
    const brief = this.prepare(spec);
    const settled = await enforceRequiredOutputs(result, brief, { cwd });
    const report = settled.requiredOutputs ?? checkRequiredOutputs(settled, this.declaration);
    if (report !== undefined) {
      if (report.status === "truncated") {
        this.truncated = true;
        const explicitCut =
          settled.stopReason === "length" ||
          settled.stopReason === "error" ||
          settled.stopReason === "aborted" ||
          settled.killCause !== undefined ||
          settled.errorStop !== undefined ||
          (settled.exitCode !== undefined && settled.exitCode !== null && settled.exitCode !== 0);
        // A short report can be cut off and missing labels at once. Keep the
        // names, but do not invent them for an explicit bound/provider cut.
        if (!explicitCut) for (const name of report.missing) this.missing.add(name);
      } else if (report.status !== "complete" || report.failed.length > 0) {
        this.failed = true;
        for (const name of [...report.missing, ...report.failed]) this.missing.add(name);
      }
    }
    return settled;
  }

  get failedReport(): boolean {
    return this.failed || this.truncated;
  }

  get missingNames(): string[] {
    return [...this.missing];
  }

  get fellReason(): string {
    return this.failed
      ? "the developer report did not satisfy the required outputs"
      : "the developer report was cut off before completion";
  }
}
