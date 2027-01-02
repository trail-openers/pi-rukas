/** One attempts-mode developer dispatch, including its required-output finalization. */
import type { DirectStepDeps } from "./lean-direct-deps.ts";
import {
  type DispatchUsageRow,
  directDispatchSpec,
  dispatchUsageRows,
  requiredOutputErrorRow,
} from "./lean/step-budget.ts";
import type { RequiredOutputItem } from "./required-output-types.ts";
import { finalizeRequiredOutputs, requiredOutputReaskForDispatch } from "./required-outputs.ts";
import type { DispatchResult } from "./types.ts";

export interface AttemptDispatchInput {
  dispatch: DirectStepDeps["dispatch"];
  opts: Parameters<DirectStepDeps["dispatch"]>[1];
  prompt: string;
  cwd: string;
  declaration?: readonly RequiredOutputItem[];
  signal?: AbortSignal;
  workCycleTrust?: boolean;
}

/** Dispatch one attempt and record either its report rows or its error row. */
export async function dispatchAttemptReport(
  input: AttemptDispatchInput,
  record: (rows: readonly DispatchUsageRow[]) => void,
): Promise<{ result?: DispatchResult; error?: unknown }> {
  try {
    const spec = directDispatchSpec("developer", input.prompt, input.cwd, input.declaration);
    const result = await input.dispatch(spec, input.opts).then((raw) =>
      finalizeRequiredOutputs(input.declaration, raw, {
        cwd: input.cwd,
        base: spec.requiredOutputBase,
        baseline: spec.requiredOutputBaseline,
        signal: input.signal,
        reask: requiredOutputReaskForDispatch(spec, input.opts, input.workCycleTrust),
      }),
    );
    record(dispatchUsageRows(result));
    return { result };
  } catch (error) {
    record(input.declaration === undefined ? [] : [requiredOutputErrorRow(input.declaration)]);
    return { error };
  }
}
