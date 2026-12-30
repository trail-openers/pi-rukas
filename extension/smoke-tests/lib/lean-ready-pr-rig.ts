/**
 * lib/lean-ready-pr-rig — the shared rig for the ready-PR state rows (`test-lean-ready-pr-state.ts` and
 * `test-lean-ready-pr-state-log.ts`).
 *
 * `direct` drives the production verb over the unprepared rig (`lean-unprepared-rig.ts`) with a configured
 * project and the fake forge, and returns what the run said beside what the forge holds. `seen` renders
 * one such answer for a failure message. Both files import these so the project and the drive are one
 * definition, not two copies.
 */
import type { FakeForgeState } from "./lean-land-fake-forge.ts";
import { type Drive, unpreparedRig } from "./lean-unprepared-rig.ts";

export const LAND = { PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" };
export const DRAFT_WORDS = /stays a draft/;
export const OTHER = "b".repeat(40);

/** A configured project: the roster's report names one passing test, and the full tier exits 0. */
export const files = (autoMerge: boolean): Record<string, string> => ({
  ".pi/work.json": JSON.stringify({
    version: 1,
    autoMerge,
    verify: {
      test: "sh {file}",
      testDir: "tests",
      testGlob: "*.test.sh",
      roster: "sh roster.sh {report}",
      full: "true",
    },
  }),
  "roster.sh": 'printf \'<testsuite><testcase classname="t" name="works"/></testsuite>\' > "$1"\n',
  "tests/base.test.sh": "exit 0\n",
});

export interface Row {
  got: Drive;
  forge: FakeForgeState;
  repoRoot: string;
}

export async function direct(
  o: {
    autoMerge?: boolean;
    env?: Record<string, string>;
    forge?: "gitlab";
    patch?: Partial<FakeForgeState>;
  } = {},
): Promise<Row> {
  const rig = await unpreparedRig({
    files: files(o.autoMerge === true),
    ...(o.forge === undefined ? {} : { forge: o.forge }),
  });
  if (o.patch !== undefined) rig.forge.patch(o.patch);
  const got = await rig.verb(["7", "--json"], { ...LAND, ...o.env });
  return { got, forge: rig.forge.read(), repoRoot: rig.repoRoot };
}

export const seen = (r: Row): string =>
  JSON.stringify({
    walk: r.got.walk,
    prState: r.got.issue.prState,
    cap: r.got.issue.cap,
    code: r.got.code,
    draft: r.forge.draft,
    comment: r.forge.comments.at(-1),
  });

/** One row where the forge no longer holds what `ci` judged when `land` asks: not a PR that only lacks a merge. */
export async function refusedLate(
  assert: (cond: boolean, msg: string) => void,
  name: string,
  late: Record<string, unknown>,
  why: RegExp,
  autoMerge = true,
): Promise<void> {
  const r = await direct({ autoMerge, patch: { late } });
  const comment = r.forge.comments.at(-1) ?? "";
  assert(
    /review:done ci:green land:refused handback:done$/.test(r.got.walk) &&
      r.got.code === 10 &&
      r.got.issue.prState === "draft" &&
      r.got.issue.cap === undefined &&
      r.got.issue.reviewComplete === undefined,
    `${name} at land: draft, no cap (${seen(r)})`,
  );
  assert(
    why.test(comment) && !DRAFT_WORDS.test(comment),
    `${name} at land: the comment gives land's own reason (${comment})`,
  );
}
