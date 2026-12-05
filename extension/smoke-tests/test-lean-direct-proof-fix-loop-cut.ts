/**
 * smoke-tests/test-lean-direct-proof-fix-loop-cut — a proof-fix round whose gate was
 * cut (#2751).
 *
 *  - (C) a round whose gate the clock or a wall cut is rejected whatever the verdict before, though an
 *    `unknown` with another cause is accepted;
 */
import { defaultConfig } from "../src/lean/config.ts";
import { ADD, B_FINDING, ISSUE, ON, children } from "./lib/lean-direct-proof-fix-fixture.ts";
import { direct, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { B, edit } from "./lib/lean-direct-proof-fix-loop-rig.ts";

const { assert, failures } = makeAssert();

// (C) the gate's wall cuts it: at once, or its roster run mid-way (killed on a timeout the wall set, so
// the gate's own words name no wall).
for (const prior of ["unknown", "red", undefined] as const)
  for (const [how, wall, full] of [
    ["at once", "1", "true"],
    ["roster run killed", "4000", "true"],
  ] as const) {
    const r = await direct(
      children(reviewer(B, `${B_FINDING}\nREVIEW: DONE`), [edit({ "feature.ts": ADD })]),
      undefined,
      {
        fetchIssueBody: async () => ISSUE,
        loadConfig: async () => ({
          ...defaultConfig(),
          verify: {
            full,
            testDir: "tests",
            testGlob: "*.test.ts",
            roster: "tail -f {report} /dev/null",
          },
        }),
      },
      () => {},
      (ctx) => {
        const d = ctx.steps.find((s) => s.state === "direct");
        if (d?.outcome?.kind !== "delivered") return;
        if (prior === undefined)
          d.outcome = { kind: "delivered", directHead: d.outcome.directHead };
        else d.outcome.directVerify = { verdict: prior, reason: "an earlier reading" };
      },
      {
        ...ON,
        PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS: wall,
      },
    );
    const reason = r.outcome?.reason ?? "";
    assert(
      r.sameHead &&
        /accepted=0 /.test(reason) &&
        /round 1 rejected: the direct gate was cut by the clock or a wall/.test(reason),
      `(C ${String(prior)}, ${how}) a cut gate is no reading (${reason || r.threw?.message})`,
    );
  }

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-fix-loop-cut");
