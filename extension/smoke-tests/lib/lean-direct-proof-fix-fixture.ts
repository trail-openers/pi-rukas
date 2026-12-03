/**
 * lib/lean-direct-proof-fix-fixture — the stubbed children and checks the proof-fix suites share
 * (#2751): the reviewer first, then each fixer in turn, on the proof-review fixture's run.
 */
import type { BuildDispatch } from "../../src/lean/build-types.ts";
import { type DispatchSpec, git, result } from "./lean-review-fixtures.ts";

/** The fix loop on, the roster off so the direct gate grades the fixture's tiers. */
export const ON = {
  PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: undefined,
  PI_ENSEMBLE_LEAN_PROJECT_ROSTER: "0",
};
export const ISSUE =
  "Make add() add its two numbers.\n\nThe value of a must stay 1 for every caller.\n";

/** Green at the head (`a.ts` says 2 there): an unproven finding whose check guards the head. */
export const GUARD_CHECK =
  'grep -q "a = 2" a.ts || { echo "AssertionError: a is not 2"; exit 1; }\n';
/** The forward fix of `SUBTRACT_CHECK`. */
export const ADD = "export const add = (a: number, b: number) => a + b;\n";

/** A forward fix of `REGRESSION_CHECK`: a is 1 again, and `a.ts` still differs from the base. */
export const KEEP_A = "export const a = 1;\nexport const two = 2;\n";

export const A_FINDING = "FINDING: HIGH | proof-checks/a.sh | sh proof-checks/a.sh | a changed";
export const B_FINDING = "FINDING: HIGH | proof-checks/b.sh | sh proof-checks/b.sh | add subtracts";
/** The red-at-base finding: `NEW_BEHAVIOUR_CHECK` laid at `n.sh`. */
export const N_FINDING = "FINDING: HIGH | proof-checks/n.sh | sh proof-checks/n.sh | add is new";
export const G_FINDING = "FINDING: LOW | proof-checks/g.sh | sh proof-checks/g.sh | a is 2";

type DispatchOpts = Parameters<BuildDispatch>[1];
type Child = (spec: DispatchSpec, o?: DispatchOpts) => Promise<ReturnType<typeof result>>;

/** The reviewer first, then each fixer in turn; a fixer past the list replies with nothing. */
export function children(
  review: Child,
  fixers: ((wt: string) => string)[],
  seen: (DispatchOpts | undefined)[] = [],
): Child {
  let n = 0;
  return async (spec, o) => {
    if (/-proof-/.test(spec.cwd as string)) return review(spec, o);
    seen.push(o);
    const fix = fixers[n++];
    return result({ role: "developer", text: fix === undefined ? "" : fix(spec.cwd as string) });
  };
}

/** A file at a commit, or `undefined` when it is not there. */
export function at(repoRoot: string, rev: string, file: string): string | undefined {
  try {
    return git(repoRoot, "show", `${rev}:${file}`);
  } catch {
    return undefined;
  }
}
