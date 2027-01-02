/** Turn a recognised pre-process dispatch rejection into a durable lean row. */
import { dispatchResultForFailure } from "./dispatch-empty-cause.ts";
import { type DispatchUsageRow, dispatchUsageRow } from "./lean/step-budget.ts";

export function dispatchRefusalRow(
  error: unknown,
  role: string,
  startedAt: number,
  aborted: boolean,
): DispatchUsageRow | undefined {
  const refusal = dispatchResultForFailure(error, role, Date.now() - startedAt, aborted);
  return refusal === undefined ? undefined : dispatchUsageRow(refusal);
}
