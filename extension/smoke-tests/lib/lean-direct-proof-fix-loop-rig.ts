/** lib/lean-direct-proof-fix-loop-rig — the findings and scripted fixers of the proof-fix loop rows (#2751). */
import { put } from "./lean-build-fixture.ts";
import { A_FINDING, B_FINDING, ISSUE, ON, children } from "./lean-direct-proof-fix-fixture.ts";
import { REGRESSION_CHECK, SUBTRACT_CHECK, direct, reviewer } from "./lean-direct-proof-fixture.ts";

export const A = { "proof-checks/a.sh": REGRESSION_CHECK };
export const B = { "proof-checks/b.sh": SUBTRACT_CHECK };
export const DISPUTE_B = "DISPUTE: proof-checks/b.sh | Make add() add its two numbers.";
export type Fixer = (wt: string) => string;
export const edit =
  (files: Record<string, string>, say = "edited"): Fixer =>
  (wt) => {
    for (const [name, body] of Object.entries(files)) put(wt, name, body);
    return say;
  };

export const both = (fixers: Fixer[], over: Parameters<typeof direct>[2] = {}) =>
  direct(
    children(reviewer({ ...A, ...B }, `${A_FINDING}\n${B_FINDING}\nREVIEW: DONE`), fixers),
    undefined,
    { fetchIssueBody: async () => ISSUE, ...over },
    () => {},
    () => {},
    ON,
  );
