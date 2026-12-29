#!/usr/bin/env bun
/**
 * test-lean-ci-blocked — a GitHub `BLOCKED` over passing checks is no red only when every check the target
 * branch requires is among those checks.
 *
 * GitHub says `BLOCKED` for a missing approval and for a required check that never reported alike. The rows
 * drive the production poll over a recorded `gh`: the two reads that name the required checks answer in the
 * shapes GitHub's REST API answers in, and one half of the evidence is taken away per row.
 */
import type { CiDeps } from "../src/lean/ci-deps.ts";
import type { GlForge } from "../src/lean/ci-forge-gl.ts";
import { checksRedReason } from "../src/lean/ci-tier.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";

let exit = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const HEAD = "a".repeat(40);
const PASS = { name: "ci", state: "SUCCESS", bucket: "pass" };
/** `GET /repos/{owner}/{repo}/branches/{branch}`: classic protection, with the checks it requires. */
const classic = (...contexts: string[]) => ({
  protected: true,
  protection: { enabled: true, required_status_checks: { enforcement_level: "off", contexts } },
});
/** One rule of `GET /repos/{owner}/{repo}/rules/branches/{branch}`. */
const requires = (...names: string[]) => ({
  type: "required_status_checks",
  parameters: { required_status_checks: names.map((context) => ({ context })) },
});
const APPROVAL = { type: "pull_request", parameters: { required_approving_review_count: 1 } };

interface Case {
  view?: Record<string, unknown>;
  checks?: unknown;
  /** The two reads of what the branch requires; `null` makes the read fail. */
  branch?: unknown;
  rules?: unknown;
}

/** What the poll answered, or `threw: <why>`, and the commands it ran. */
async function verdict(c: Case): Promise<{ said: string | undefined; cmds: string[] }> {
  let clock = 0;
  const cmds: string[] = [];
  const answer = (cmd: string): unknown => {
    if (cmd.startsWith("gh pr view "))
      return {
        state: "OPEN",
        mergeStateStatus: "BLOCKED",
        headRefOid: HEAD,
        baseRefName: "release/1",
        ...c.view,
      };
    if (cmd.startsWith("gh pr checks ")) return c.checks ?? [PASS];
    if (cmd === "gh api 'repos/{owner}/{repo}/branches/release%2F1'")
      return c.branch === undefined ? classic() : c.branch;
    if (cmd === "gh api 'repos/{owner}/{repo}/rules/branches/release%2F1?per_page=100'")
      return c.rules === undefined ? [APPROVAL] : c.rules;
    return null;
  };
  const deps = {
    exec: async (cmd: string) => {
      cmds.push(cmd);
      const got = answer(cmd);
      if (got === null) throw new Error("gh: HTTP 403");
      return { stdout: JSON.stringify(got) };
    },
    now: () => clock,
    sleep: async (ms: number) => {
      clock += ms;
    },
  } as unknown as CiDeps;
  const ctx = { run: {}, now: () => clock } as unknown as HandlerCtx;
  const said = await checksRedReason(deps, ctx, "/r", 77, HEAD, 2, false, {} as GlForge).catch(
    (err: unknown) => `threw: ${(err as Error).message}`,
  );
  return { said, cmds };
}

for (const [name, c] of [
  ["only an approval is asked for", {}],
  ["no protection in the answer for an unprotected branch", { branch: { protected: false } }],
  ["null branch protection", { branch: { protection: null } }],
  ["no classic required status checks", { branch: { protection: {} } }],
  [
    "null classic required status checks",
    { branch: { protection: { required_status_checks: null } } },
  ],
  ["classic protection requires a check that passed", { branch: classic("ci") }],
  ["a ruleset requires a check that passed", { rules: [APPROVAL, requires("ci")] }],
] as [string, Case][]) {
  const { said } = await verdict(c);
  assert(said === undefined, `${name}: no check stands against the head (${String(said)})`);
}

for (const [name, c, why] of [
  ["a classic check never reported", { branch: classic("ci", "scan") }, /not reported: scan\)$/],
  ["a ruleset check never reported", { rules: [requires("scan")] }, /not reported: scan\)$/],
  [
    "rulesets still judged without classic protection",
    { branch: { protected: false }, rules: [requires("scan")] },
    /not reported: scan\)$/,
  ],
  ["a required workflow", { rules: [{ type: "workflows" }] }, /the rule workflows may want/],
  ["a rule never seen before", { rules: [{ type: "new_gate" }] }, /the rule new_gate may want/],
  ["classic protection unreadable", { branch: null }, /BLOCKED \(the checks release\/1 requires/],
  ["rulesets unreadable", { rules: null }, /BLOCKED \(the checks release\/1 requires could not/],
  ["protected by what the answer leaves out", { branch: { protected: true } }, /not be read\)$/],
  ["branch reply is not an object", { branch: "not an object" }, /could not be read\)$/],
  [
    "contexts are not a list",
    { branch: { protection: { required_status_checks: { contexts: "ci" } } } },
    /could not be read\)$/,
  ],
  [
    "required status checks have unknown form",
    { branch: { protection: { required_status_checks: "ci" } } },
    /could not be read\)$/,
  ],
  ["rules that are no list", { rules: { message: "?" } }, /could not be read\)$/],
  ["a full page of rules", { rules: Array(100).fill(APPROVAL) }, /could not be read\)$/],
  [
    "a checks rule without its list",
    { rules: [{ type: "required_status_checks" }] },
    /not be read/,
  ],
  ["a required check without a name", { rules: [requires(null as never)] }, /not reported: null/],
  ["no target branch", { view: { baseRefName: undefined } }, /named no target branch/],
  ["zero checks", { checks: [] }, /^no checks reported/],
  ["a failed check", { checks: [PASS, { name: "x", bucket: "fail" }] }, /not passing: x$/],
  ["a skipped check", { checks: [PASS, { name: "x", bucket: "skipping" }] }, /not passing: x$/],
  ["a neutral check", { checks: [PASS, { name: "x", state: "NEUTRAL" }] }, /not passing: x$/],
  ["a pending check", { checks: [PASS, { name: "x", bucket: "pending" }] }, /^threw: .*pending.*x/],
  ["another head", { view: { headRefOid: "b".repeat(40) } }, /is not the verified head/],
  ["a closed PR", { view: { state: "CLOSED" } }, /^the PR is CLOSED/],
] as [string, Case, RegExp][]) {
  const { said } = await verdict(c);
  assert(said !== undefined && why.test(said), `${name}: BLOCKED is refused (${String(said)})`);
}

for (const status of ["DIRTY", "BEHIND", "UNSTABLE", "UNKNOWN", "HAS_HOOKS"]) {
  const { said, cmds } = await verdict({ view: { mergeStateStatus: status } });
  assert(
    said === `mergeStateStatus is ${status}` && !cmds.some((cmd) => cmd.startsWith("gh api")),
    `${status} over passing checks stays red, and asks nothing more (${String(said)})`,
  );
}
{
  const { said } = await verdict({ view: { mergeStateStatus: undefined } });
  assert(said === "mergeStateStatus is unreadable", `no status stays red (${String(said)})`);
}

if (exit === 0) console.log("✓ test-lean-ci-blocked");
process.exit(exit);
