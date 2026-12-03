#!/usr/bin/env bun
/**
 * `verify` as production builds it runs the project roster (#2802). The step under test is the one
 * `handlersFor` returns, never one a case hands a builder: a refactor that loses the roster between
 * `verifyDeps()` and the step fails here. `ready`, `verify`, `publish`, `ci` and `land` are the production
 * handlers over `lib/lean-land-review-rig.ts`; the steps that buy a model are scripted.
 */
import { handlersFor } from "../src/lean/command.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { reviewOutcome } from "../src/lean/review.ts";
import type { Outcome } from "../src/lean/state.ts";
import { verifyDeps } from "../src/lean/verify-deps.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ISSUE, type LandRig, cleanupRigs, landRig, walk } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots, depsWith } from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();
// The suite's report is the only thing that sees a break: the full tier and the frozen test pass on any head.
const BASE = {
  "t/a.check.sh": "exit 0\n",
  "t/one.sh": "exit 0\n",
  "t/suite.sh": `if [ -e broken ]; then c='<testcase name="a"><failure/></testcase>'; else c='<testcase name="a"/>'; fi
printf '<testsuite>%s<testcase name="b"/></testsuite>' "$c" > "$1"
[ ! -e broken ] || { echo "FAILED a"; exit 1; }
`,
};
const work = (roster: object): string =>
  JSON.stringify({
    version: 1,
    autoMerge: true,
    verify: { full: "true", test: "sh t/one.sh {file}", ...roster },
  });
const ROSTER = { roster: "sh t/suite.sh {report}", testDir: "t", testGlob: "*.check.sh" };

async function drive(
  forge: "github" | "gitlab",
  opts: { change?: Record<string, string>; noRoster?: boolean; roster?: object } = {},
) {
  const rig: LandRig = await landRig({
    forge,
    review: (ctx: HandlerCtx): Promise<Outcome> => reviewOutcome(ctx, depsWith({})),
    workJson: work(opts.roster ?? ROSTER),
    base: BASE,
    ...(opts.change === undefined ? {} : { change: opts.change }),
  });
  const own = handlersFor(
    rig.repoRoot,
    ISSUE,
    { headless: true, ...(opts.noRoster === true ? { noRoster: true } : {}) },
    { baseSha: rig.baseSha } as never,
  );
  Object.assign(rig.handlers, { ready: own.ready, verify: own.verify });
  const r = await rig.drive();
  const verify = r.run.steps.filter((s) => s.state === "verify").map((s) => s.outcome);
  return { ...r, verify: verify[0], forge: rig.forge.read(), said: `${r.code} ${walk(r.run)} ${JSON.stringify(verify[0])}` };
}

for (const forge of ["github", "gitlab"] as const) {
  const good = await drive(forge);
  assert(
    good.state === "landed" && good.code === 0 && good.forge.merged && good.verify?.projectRoster?.total === 2,
    `${forge}: a run on the production verify lands, its green carrying the roster (${good.said})`,
  );
  const broken = await drive(forge, { change: { broken: "x\n" } });
  assert(
    broken.verify?.kind === "red" && /passed at the base commit now fail: a/.test(String(broken.verify.reason)) && !broken.forge.merged && !broken.forge.opened,
    `${forge}: a head that breaks an existing test is red at verify, and nothing is published (${broken.said})`,
  );
}
{
  const without = await drive("github", { change: { broken: "x\n" }, noRoster: true, roster: {} });
  assert(
    without.verify?.kind === "green" && !("projectRoster" in without.verify) && without.state === "handed-back" && !without.forge.merged,
    `noRoster: ready asks for no report, verify builds none, and land refuses the record (${without.said})`,
  );
  const unlisted = await drive("github", { roster: { roster: ROSTER.roster } });
  assert(
    unlisted.verify?.kind === "error" && /no project test roster/.test(String(unlisted.verify.message)) && !unlisted.forge.merged,
    `no test location: the production verify hands back, never green without a roster (${unlisted.said})`,
  );
}
// The one way to run the step without the roster is to say so, and production's deps do not.
assert(!("skipRoster" in verifyDeps()), "verifyDeps() does not opt out of the roster");

cleanupRigs();
cleanupRoots();
process.exit(failures());
