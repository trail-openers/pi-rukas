/**
 * lean/state-outcome-gates — the durable red-gate attribution that makes a run's gate event
 * publishable, and the rules that keep it honest.
 *
 * The compound field of the outcome record whose value is not a plain scalar: a red gate's
 * tier/criterion attribution.
 *
 * Why these are RECORD data and not reads of prose. `pi-rukas-result.json` is the host
 * contract; `.pi/lean-state/<issue>.json` is the driver's private persistence. A field
 * a host codes against has to be written by the handler that observed it, judged by
 * the loader that reads it back, and rebuilt on that load — the same rule every other
 * evidence-bearing field follows. A projection that parsed prose for these answers
 * would put a host's branch on a sentence.
 *
 * The bounds are load-bearing: each value is handler- or child-authored text that survives a
 * resume, so every map is entry-capped and every string length-bounded at BOTH the writer and
 * the validator, and the writer clips rather than throwing — a gate must not lose its verdict
 * over the length of a name it was quoting.
 */

/** How many tiers one red gate may attribute. A step has one fast and one full tier. */
export const RED_TIERS_MAX = 4;
/** How many criterion ids one red gate may attribute. */
export const RED_CRITERIA_MAX = 64;
/** How long one criterion id may be on the record — the id rule's own bound, so the
 * writer clips at the length the validator refuses past rather than at a second literal. */
export const RED_CRITERIA_MAX_CHARS = 16;
/** How long one tier name may be on the record. */
export const RED_TIER_MAX_CHARS = 64;

/** What a red `verify`/`ci` step records about the gate that failed. */
export interface RedRecord {
  /** The tier name(s) that failed — `fast`, `full`, or the frozen contract's clause. */
  tiers: string[];
  /** The criterion ids the failing checks answer for, as the gate read them. */
  criteria: string[];
}

/** A short name a host can print, from whoever authored it. */
function isName(value: unknown, max: number): value is string {
  return typeof value === "string" && value !== "" && value.length <= max;
}

/** Why this is not a red gate's attribution this run may print, or `undefined`. */
export function redRecordProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "outcome red must be an object";
  const rec = value as { tiers?: unknown; criteria?: unknown };
  if (!Array.isArray(rec.tiers)) return "outcome red.tiers must be an array";
  if (rec.tiers.length > RED_TIERS_MAX)
    return `outcome red.tiers holds more than ${String(RED_TIERS_MAX)} tiers`;
  if (!rec.tiers.every((t) => isName(t, RED_TIER_MAX_CHARS)))
    return `outcome red.tiers entries must be names of at most ${String(RED_TIER_MAX_CHARS)} chars`;
  if (!Array.isArray(rec.criteria)) return "outcome red.criteria must be an array";
  if (rec.criteria.length > RED_CRITERIA_MAX)
    return `outcome red.criteria holds more than ${String(RED_CRITERIA_MAX)} criteria`;
  if (!rec.criteria.every((c) => isName(c, RED_CRITERIA_MAX_CHARS) && /^AC\d+$/.test(c)))
    return "outcome red.criteria entries must be AC<n> criterion ids";
  return undefined;
}

/** The red attribution, rebuilt from the entries this module actually checked. */
export function buildRedRecord(value: unknown): RedRecord {
  const rec = value as { tiers: string[]; criteria: string[] };
  return { tiers: [...rec.tiers], criteria: [...rec.criteria] };
}

/** The writer's clip: keep the front, which is where the name is, and never throw. */
export function clipNames(values: readonly string[], max: number, chars: number): string[] {
  return values
    .filter((v) => typeof v === "string" && v !== "")
    .slice(0, max)
    .map((v) => v.slice(0, chars));
}
