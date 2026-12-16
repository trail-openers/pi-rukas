/**
 * work-driver-state-guards — the leaf shape a start that will not run carries.
 *
 * The pre-loop guards produce a `StartRefusal`, the headless projection reads
 * one; the leaf lets both name the shape without importing each other.
 */

/** A start that will not run, refused before any step is dispatched. `reason`
 *  is the prose the driver returns on `{started:false}` and what the notify
 *  quotes. */
export interface StartRefusal {
  reason: string;
}

/** Outcome of a driver run call: `{started: true}`, or a refusal. */
export type DriverOutcome = { started: true } | ({ started: false } & StartRefusal);
