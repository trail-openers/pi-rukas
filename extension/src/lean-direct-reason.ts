import { DIRECT_VERIFY_REASON_CAP } from "./lean-direct-fields.ts";

/**
 * The direct gate's reason, bounded to the cap its OWN record reader enforces. The gate joins the
 * legs' raw tier and roster output, which runs to thousands of characters, and the loader of the
 * record this lands in refuses a reason over {@link DIRECT_VERIFY_REASON_CAP}, unless a complete
 * pre-existing disclosure names every failure. Otherwise clipping here keeps the record loadable.
 * The TAIL is the larger half, as everywhere a reason is clipped: a runner prints what it died of
 * last; a cap-skip marker keeps its complete roster leg instead.
 */
export function directReason(reason: string, preserveDisclosure = false): string {
  // A complete pre-existing disclosure is evidence, not prose to clip away.
  if (reason.length <= DIRECT_VERIFY_REASON_CAP || preserveDisclosure) return reason;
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

/** A judgement outranks a refusal, and any answer outranks silence. */
export function directVerdictOf(
  legs: readonly { kind: "pass" | "judged" | "refused" }[],
): "green" | "red" | "unknown" {
  if (legs.some((l) => l.kind === "judged")) return "red";
  return legs.some((l) => l.kind === "refused") ? "unknown" : "green";
}

/** What the reason says, first so no clip cuts it, when `verify.full` was not run. */
const FULL_SKIPPED = {
  identical: "verify.full was not run: the roster's green head run was the same command; ",
  covering:
    "verify.full was not run: the roster's green head run, a different command over the whole tree, covered its tests; ",
};

/** The legs' own words, each named by the leg that spoke, after the skip of `full` if there was one. */
export function directLegReason(
  legs: readonly {
    name: string;
    kind: "pass" | "judged" | "refused";
    reason?: string;
  }[],
  head: string,
  unstable: string,
  skipped?: keyof typeof FULL_SKIPPED,
): string {
  const note = unstable + (skipped === undefined ? "" : FULL_SKIPPED[skipped]);
  const said = legs
    .filter((l) => l.kind !== "pass")
    .map((l) => `${l.name}: ${l.reason}`)
    .join(" | ");
  const disclosed = legs.flatMap((l) =>
    l.kind === "pass" && l.reason !== undefined ? [`${l.name}: ${l.reason}`] : [],
  );
  const base =
    said === ""
      ? disclosed.length === 0
        ? `no frozen contract, and every leg that ran passed at ${head}`
        : `no frozen contract; all non-excused legs passed at ${head}`
      : said;
  return `direct verify (telemetry only): ${note}${base}${disclosed.length === 0 ? "" : ` | ${disclosed.join(" | ")}`}`;
}
