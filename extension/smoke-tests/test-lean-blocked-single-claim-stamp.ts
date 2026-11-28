#!/usr/bin/env bun
/**
 * test-lean-blocked-single-claim-stamp — the build dispatch stamps what its own child's companion reads.
 *
 * The companion (`lean/build-blocked-reporter.ts`) renders its `report_blocked` wording from
 * `PI_ENSEMBLE_LEAN_BLOCKED_SINGLE_CLAIM` inside the CHILD, so the only fact that decides what the builder is
 * shown is the env entry the dispatch handed down (`SpawnOptions.env`). The prompt assertions elsewhere read
 * this process, and a site whose stamp was deleted leaves this process reading whatever the test wrapped it
 * in — which is why a prompt case cannot pin the stamp and this one exists.
 *
 *   (a) the builder dispatch carries the stamp, with the right value in each arm and nothing else in it;
 *   (b) what the stamped value means: in the arm the value names, the companion's own registration is that
 *       arm's bytes. A stamp whose name the companion never reads would satisfy (a) and change nothing;
 *   (c) negative controls: the env arrives on the PRODUCT's dispatch and nowhere else — a dispatch of the
 *       same shape made without the step's stamp site hands the seam no env at all, so (a) is an assertion
 *       about what the dispatch site adds and not about a fixture that fills the field in for everyone.
 */
import { BLOCKED_REPORTER_PATH } from "../src/lean/build-blocked-reporter.ts";
import { BLOCKED_SINGLE_CLAIM_ENV } from "../src/lean-blocked-single-claim-switch.ts";
import { blockedToolRegistration } from "../src/blocked-claim-invitation.ts";
import { BLOCKED_SINGLE_CLAIM_KNOB } from "./lib/lean-blocked-single-claim-golden.ts";
import { type RunResult, runBuild } from "./lib/lean-build-fixture.ts";
import { singleFileClaim } from "./lib/lean-blocked-single-claim.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

/** The builder's own dispatch: the call that loads the companion, so the only one whose env matters here. */
function builderDispatch(r: RunResult): number {
  const i = r.extraArgs.findIndex((args) => args.includes(BLOCKED_REPORTER_PATH));
  assert(i >= 0, "(a) the step dispatched a child carrying the blocked reporter companion");
  return i;
}

/** One arm of the switch, read as the dispatch handed it rather than as this process reads it. */
async function stamped(issue: number, arm: "0" | "1"): Promise<RunResult> {
  return withEnv({ [BLOCKED_SINGLE_CLAIM_KNOB]: arm }, () =>
    runBuild({ issue, toolUses: () => singleFileClaim() }),
  );
}

// ── (a) the dispatch carries the stamp, and only the stamp
for (const arm of ["1", "0"] as const) {
  const r = await stamped(2901, arm);
  const i = builderDispatch(r);
  const env = r.childEnvs[i];
  assert(env !== undefined, `(a) arm ${arm}: the builder dispatch handed the seam an env`);
  assert(
    env !== undefined && Object.keys(env).length === 1,
    `(a) arm ${arm}: the stamp is the only entry the dispatch adds (got ${JSON.stringify(env)})`,
  );
  assert(
    env !== undefined && env[BLOCKED_SINGLE_CLAIM_ENV] === arm,
    `(a) arm ${arm}: the child's companion env names ${arm} (got ${JSON.stringify(env)})`,
  );
  // The negative control in the same run: a second env name is how a stamp would stop being the parent's
  // reading and become a second source of truth.
  assert(
    env !== undefined && Object.keys(env).every((k) => k === BLOCKED_SINGLE_CLAIM_ENV),
    `(a) arm ${arm}: no other key travels to the child's companion`,
  );
}

// ── (b) the stamped value is the value the companion honours
{
  // Both arms read in the same process, so the comparison is about the stamped value and not about a shell.
  const on = await stamped(2902, "1");
  const off = await stamped(2903, "0");
  const onEnv = on.childEnvs[builderDispatch(on)]?.[BLOCKED_SINGLE_CLAIM_ENV];
  const offEnv = off.childEnvs[builderDispatch(off)]?.[BLOCKED_SINGLE_CLAIM_ENV];
  assert(
    onEnv === "1" && offEnv === "0" && onEnv !== offEnv,
    `(b) the two arms stamp different values (${JSON.stringify([onEnv, offEnv])})`,
  );
  assert(
    blockedToolRegistration(onEnv === "1") === blockedToolRegistration(true),
    "(b) the value the on arm stamps is the arm the companion registers when it reads it",
  );
  assert(
    blockedToolRegistration(offEnv === "1") === blockedToolRegistration(false),
    "(b) and the off arm's value registers the release's registration",
  );
}

// ── (c) negative controls: the stamp belongs to the dispatch site, and to no one else
{
  // (c1) A dispatch the step's own site does not own: the seam called directly, with the companion argv and
  // nothing else. If the fixture invented an env for every dispatch — or if some shared helper stamped every
  // child in the suite — (a) would be reading that rather than the product's call, and a deleted stamp would
  // stay green. The entry is empty here precisely because nothing stamped it.
  const { dispatchBuilder } = await import("../src/lean/build-dispatch.ts");
  const bare: { env?: Readonly<Record<string, string>>; extraArgs?: readonly string[] }[] = [];
  await dispatchBuilder(
    async (_spec, o) => {
      bare.push({ extraArgs: o.extraArgs });
      return {
        role: "developer",
        ok: true,
        text: "done",
        toolUses: [],
        ms: 1,
        exitCode: 0,
      };
    },
    {
      issue: 309,
      spec: { problem: "p", size: "S", criteria: [{ id: "AC1", text: "t", verify: "test" as const }] },
      frozen: {},
      wt: "/wt",
      repoRoot: "/repo",
      attempt: 1,
      budget: { opts: {}, fired: () => undefined },
      statReporter: async () => ({}),
    },
  );
  assert(bare.length === 1, `(c) the seam saw one dispatch (${String(bare.length)})`);
  assert(
    bare[0]?.env === undefined,
    `(c1) a dispatch of the same shape carries no env until the step's site stamps one (got ${JSON.stringify(bare[0]?.env)})`,
  );

  // (c2) and the stamp is the SITE's: the same seam call, made through the site, carries the parent's reading
  // for both arms. This is what a stamp moved out of the dispatch site would fail.
  const stampedBySite = async (arm: string | undefined): Promise<Readonly<Record<string, string>> | undefined> => {
    let env: Readonly<Record<string, string>> | undefined;
    await withEnv({ [BLOCKED_SINGLE_CLAIM_KNOB]: arm }, async () => {
      await dispatchBuilder(
        async (_spec, o) => {
          env = o.env;
          return {
            role: "developer",
            ok: true,
            text: "done",
            toolUses: [],
            ms: 1,
            exitCode: 0,
          };
        },
        {
          issue: 309,
          spec: { problem: "p", size: "S", criteria: [{ id: "AC1", text: "t", verify: "test" as const }] },
          frozen: {},
          wt: "/wt",
          repoRoot: "/repo",
          attempt: 1,
          budget: { opts: {}, fired: () => undefined },
          statReporter: async () => ({}),
        },
      );
    });
    return env;
  };
  assert(
    (await stampedBySite("0"))?.[BLOCKED_SINGLE_CLAIM_ENV] === "0",
    `(c2) the site stamps 0 when the knob says 0 (got ${JSON.stringify(await stampedBySite("0"))})`,
  );
  assert(
    (await stampedBySite("1"))?.[BLOCKED_SINGLE_CLAIM_ENV] === "1",
    `(c2) and 1 when it says 1 (got ${JSON.stringify(await stampedBySite("1"))})`,
  );
  assert(
    (await stampedBySite(undefined))?.[BLOCKED_SINGLE_CLAIM_ENV] === "1",
    `(c2) and the shipped default stamps 1 (got ${JSON.stringify(await stampedBySite(undefined))})`,
  );
}

// ── (d) the child env builder is what carries the stamp to the child
{
  // The dispatch's `env` reaches the child through ONE door: the per-dispatch additions the spawn site hands
  // `buildChildEnv` (spawn-child-env.ts), which merges them before the temp root. A site that dropped the
  // argument, or a builder that dropped the merge, leaves the companion reading the host instead of the
  // dispatch — so the assertion is on the built env, not on the argument list.
  const { buildChildEnv } = await import("../src/spawn-child-env.ts");
  const { blockedSingleClaimChildEnv } = await import("../src/lean-blocked-single-claim-switch.ts");
  const plan = {
    subagentGuardEnabled: false,
    trustChild: false,
    forge: { keepsLogin: false },
    ready: Promise.resolve(),
    stopForgeBroker: (): void => {},
  };
  for (const arm of ["1", "0"] as const) {
    const env = buildChildEnv(
      "developer",
      plan,
      undefined,
      "/tmp/claim-stamp-child-tmp",
      undefined,
      blockedSingleClaimChildEnv(arm === "1"),
    );
    assert(
      env[BLOCKED_SINGLE_CLAIM_ENV] === arm,
      `(d) arm ${arm}: the child env builder hands the stamp to the child (got ${JSON.stringify(env[BLOCKED_SINGLE_CLAIM_ENV])})`,
    );
    // The additions merge BEFORE the temp root, so a per-dispatch env can never undo it (#2241).
    assert(
      env.TMPDIR === "/tmp/claim-stamp-child-tmp" && env.TMP === env.TMPDIR && env.TEMP === env.TMPDIR,
      `(d) arm ${arm}: the per-dispatch additions leave the child's temp root intact`,
    );
  }
}

if (failures() > 0) process.exitCode = 1;
else console.log("lean blocked single claim stamp: OK");
