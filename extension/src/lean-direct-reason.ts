import { DIRECT_VERIFY_REASON_CAP } from "./lean-direct-fields.ts";

/**
 * The direct gate's reason, bounded to the cap its OWN record reader enforces. The gate joins the
 * legs' raw tier and roster output, which runs to thousands of characters, and the loader of the
 * record this lands in refuses a reason over {@link DIRECT_VERIFY_REASON_CAP}: clipped here, at that
 * cap, no answer the gate gives can become the record that ends the run after its PR was opened.
 * The TAIL is the larger half, as everywhere a reason is clipped: a runner prints what it died of
 * last.
 */
export function directReason(reason: string, required?: string, capSentence?: string): string {
  if (reason.length <= DIRECT_VERIFY_REASON_CAP) return reason;
  const tail = Math.min(DIRECT_REASON_TAIL, DIRECT_VERIFY_REASON_CAP - 1);
  const head = DIRECT_VERIFY_REASON_CAP - tail - 1;
  const clipped = `${reason.slice(0, head)}…${reason.slice(reason.length - tail)}`;
  if (required === undefined || clipped.includes(required)) return clipped;
  // A later tier can fill the tail and clip the roster leg out altogether. Keep that leg whole
  // when it fits: its cap explanation is the judgement the persisted record must retain.
  const prefix = "direct verify (telemetry only): ";
  if (required.length + prefix.length <= DIRECT_VERIFY_REASON_CAP) return `${prefix}${required}`;
  // An unusually long list of names cannot keep the whole leg inside the record cap. Preserve the
  // exact cap sentence as the suffix rather than losing the skip explanation with the list.
  if (capSentence !== undefined && !clipped.includes(capSentence)) {
    const suffix = ` ${capSentence}`;
    return `${clipped.slice(0, DIRECT_VERIFY_REASON_CAP - suffix.length).trimEnd()}${suffix}`;
  }
  return clipped;
}

/** How much TAIL one leg's words may hold inside the record's cap. */
const DIRECT_REASON_TAIL = 800;
