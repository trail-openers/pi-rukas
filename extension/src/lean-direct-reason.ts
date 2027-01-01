import { DIRECT_VERIFY_REASON_CAP } from "./lean-direct-fields.ts";

/**
 * The direct gate's reason, bounded to the cap its OWN record reader enforces. The gate joins the
 * legs' raw tier and roster output, which runs to thousands of characters, and the loader of the
 * record this lands in refuses a reason over {@link DIRECT_VERIFY_REASON_CAP}: clipped here, at that
 * cap, no answer the gate gives can become the record that ends the run after its PR was opened.
 * The TAIL is the larger half, as everywhere a reason is clipped: a runner prints what it died of
 * last; a cap-skip marker keeps its complete roster leg instead.
 */
export function directReason(reason: string): string {
  if (reason.length <= DIRECT_VERIFY_REASON_CAP) return reason;
  const marker = "base skipped: head failures reach the names cap";
  const at = reason.indexOf(marker);
  const tail = Math.min(DIRECT_REASON_TAIL, DIRECT_VERIFY_REASON_CAP - 1);
  const head = DIRECT_VERIFY_REASON_CAP - tail - 1;
  if (at < 0) return `${reason.slice(0, head)}…${reason.slice(reason.length - tail)}`;
  const end = reason.indexOf(" | ", at + marker.length);
  const keep = reason.slice(0, end < 0 ? reason.length : end);
  return keep.length <= DIRECT_VERIFY_REASON_CAP
    ? keep + reason.slice(keep.length, DIRECT_VERIFY_REASON_CAP)
    : `${keep.slice(0, head)}…${marker}`;
}

/** How much TAIL one leg's words may hold inside the record's cap. */
const DIRECT_REASON_TAIL = 800;
