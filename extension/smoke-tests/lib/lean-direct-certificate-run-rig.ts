/** lib/lean-direct-certificate-run-rig — one real review step, and the certificate it recorded (#2676). */
import type { DirectCertificate } from "../../src/lean-direct-certificate.ts";
import { defaultConfig } from "../../src/lean/config.ts";
import { type Criterion, renderPiSpec } from "../../src/lean/spec.ts";
import { put } from "./lean-build-fixture.ts";
import { ADD, GUARD_CHECK, ON, children } from "./lean-direct-proof-fix-fixture.ts";
import { REGRESSION_CHECK, SUBTRACT_CHECK, direct, reviewer } from "./lean-direct-proof-fixture.ts";
import { makeAssert } from "./lean-engine-fixtures.ts";

export type Ctx = Parameters<NonNullable<Parameters<typeof direct>[4]>>[0];
export type Step = NonNullable<Parameters<typeof direct>[6]>;
export type Over = NonNullable<Parameters<typeof direct>[2]>;
export type Fixer = (wt: string) => string;

export const DONE = "REVIEW: DONE";
export const A = { "proof-checks/a.sh": REGRESSION_CHECK };
export const B = { "proof-checks/b.sh": SUBTRACT_CHECK };
export const G = { "proof-checks/g.sh": GUARD_CHECK };
export const issue = (criteria: Criterion[]): string =>
  `Make add() add its two numbers.\n\nThe value of a must stay 1 for every caller.\n\n${renderPiSpec({ problem: "add() adds", criteria, size: "S" })}\n`;
export const TEST_ONLY = issue([{ id: "AC1", text: "adds", verify: "test" }]);
export const fixAdd: Fixer = (wt) => {
  put(wt, "feature.ts", ADD);
  return "fixed";
};

/** The direct step's record as the gate would have written it for the head `direct()` delivered. */
export const gated =
  (over: object = {}) =>
  (ctx: Ctx): void => {
    const oc = ctx.steps.find((s) => s.state === "direct")?.outcome;
    if (oc?.directHead === undefined) throw new Error("no direct head");
    oc.directVerify = {
      verdict: "green",
      verifiedHead: oc.directHead,
      reason: "green",
      roster: { total: 3, failed: 0, baseVersionRed: 0, editedFiles: [] },
      ...over,
    };
  };

export interface Case {
  checks?: Record<string, string>;
  findings?: string;
  fixers?: Fixer[];
  witnesses?: Fixer[];
  over?: Over;
  onCtx?: (ctx: Ctx) => void;
  body?: string;
  env?: string;
  fix?: boolean;
  reply?: object;
  step?: Step;
}
export const run = (c: Case = {}) =>
  direct(
    children(
      reviewer(c.checks ?? {}, [c.findings, DONE].filter(Boolean).join("\n"), c.reply),
      c.fixers ?? [],
      [],
      c.witnesses,
    ),
    c.env,
    {
      fetchIssueBody: async () => c.body ?? TEST_ONLY,
      loadConfig: async () => ({ ...defaultConfig(), autoMerge: true }),
      ...c.over,
    },
    () => {},
    c.onCtx ?? gated(),
    c.fix === false ? { PI_ENSEMBLE_LEAN_DIRECT_PROOF_FIX: "0" } : ON,
    c.step,
  );
export const certOf = (r: Awaited<ReturnType<typeof run>>): DirectCertificate | undefined =>
  r.outcome?.directCertificate;
/** One row: the causes, and whatever else the case pins. */
export async function row(
  assert: ReturnType<typeof makeAssert>["assert"],
  tag: string,
  c: Case,
  causes: string,
  also: (d: DirectCertificate, r: Awaited<ReturnType<typeof run>>) => boolean = () => true,
) {
  const r = await run(c);
  const d = certOf(r);
  assert(
    d !== undefined && d.causes.join() === causes && also(d, r),
    `(${tag}) causes ${causes || "none"} (${JSON.stringify(d) ?? "no certificate"}; ${r.outcome?.reason ?? r.threw?.message})`,
  );
}
