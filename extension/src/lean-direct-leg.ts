/** One leg's answer: `undefined` passed, `judged` failed the work, `refused` declined to grade. */
export type Leg = { name: string; disclosure?: string } & (
  | { kind: "pass"; reason?: string }
  | { kind: "judged"; reason: string }
  | { kind: "refused"; reason: string }
);

/** Why a leg declined to grade, in its own words. */
export function refused(name: string, reason: string, disclosure?: string): Leg {
  return { name, kind: "refused", reason, ...(disclosure === undefined ? {} : { disclosure }) };
}
