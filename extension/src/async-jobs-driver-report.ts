/** Reports for compiled driver jobs, which are not subagent dispatches. */

/**
 * #1044 — the rendered text of a compiled driver that is NOT a subagent.
 *
 * `formatSingleReport` renders "Subagent `<label>` … N turns, …" and appends
 * the developer gate footer. Both are false for a plan / research run: there
 * is no subagent (the pipeline is in-process TypeScript that dispatches
 * children of its own), no turn count, and no hand-managed-work gate for the
 * PM to run on a spec it did not write. What must survive verbatim is the
 * rendered result the tool used to RETURN — dry-run specs and NOT-FILEABLE
 * blocks included (the #1044 acceptance criterion).
 *
 * The header keeps the two invariants every async report has: the
 * `[ensemble:async]` prefix and the `(job <id>)` token, which is what
 * `test-pending-jobs-signal.ts` pins for clients and what correlates a
 * concurrent pair of launches to its own descriptor/topic.
 */
export function formatDriverReport(
  jobId: string,
  label: string,
  subject: string,
  text: string,
  cause?: string,
): string {
  const head = `[ensemble:async] ${label} \`${subject}\` (job ${jobId}) complete`;
  const body = text?.trim() || cause || "(no output)";
  const causeLine = cause !== undefined && text?.trim() ? `\n\ncause: ${cause}` : "";
  return `${head}\n\n${body}${causeLine}\n\n---\nYou started this driver earlier. Continue the workflow.`;
}

/**
 * The stand-in for a `reportKind: "driver"` job whose run COMPLETED but whose
 * report never reached the host (#1541 review HIGH).
 *
 * Sits beside `formatDriverReport`, the text it replaces when that text could
 * not be handed over — and is deliberately NOT that function's FAILED sibling,
 * `formatFailReport`. The generic wording says FAILED and "its result is lost;
 * re-dispatch", and both are false for this branch: the work function settled,
 * its rendered text was built, and the only thing that failed was the send. An
 * operator reading FAILED re-runs a plan that already drafted — and on a filing
 * run already FILED — its spec. The truthful report says the run is done, the
 * delivery is what broke, and names where the answer still lives.
 *
 * Keeps the two invariants every async report has (`[ensemble:async]` prefix,
 * `(job <id>)` token) so a client that correlates concurrent launches to their
 * descriptors keeps working on the fallback path. Swallow-safe by its caller:
 * `deliverStandIn` owns the never-throws contract.
 *
 * `err` is flattened and clamped before it is interpolated (#1541 review round 4,
 * same shape `formatFailReport` uses — `(err.message ?? "").slice(-200)`). This
 * text is a steer message, i.e. it goes into the PM's context and then into the
 * next model turn. An unbounded `String(err)` from a formatter that threw on a
 * multi-hundred-line report would put the very text that broke the render back in
 * front of the model that has to recover from it, and its newlines would break
 * the one-line-per-report shape the session reads.
 *
 * `where` is supplied by the caller rather than guessed here: this layer renders
 * reports, it does not know what the pipeline it never ran wrote to disk, and a
 * stand-in pointing at an artifact or issue that does not exist would be a
 * second lie on top of the first.
 */
export function driverReportStandIn(
  jobId: string,
  label: string,
  subject: string,
  err: unknown,
  where: string,
): string {
  const tail = String(err).replace(/\s+/g, " ").trim().slice(0, 200);
  return (
    `[ensemble:async] Job \`${label}\` \`${subject}\` (job ${jobId}) COMPLETED \u2014 but its ` +
    `report could not be delivered: ${tail}. The run is not lost and should NOT be ` +
    `re-run blindly. Look for its result: ${where}.`
  );
}
