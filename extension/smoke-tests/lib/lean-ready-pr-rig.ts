/**
 * lib/lean-ready-pr-rig — the shared rig for the ready-PR state rows (`test-lean-ready-pr-state*.ts`).
 *
 * `direct` drives the production verb over the unprepared rig (`lean-unprepared-rig.ts`) with a configured
 * project and the fake forge, and returns what the run said beside what the forge holds. `seen` renders
 * one such answer for a failure message. `cleanRow` and `refusedLate` are the rows more than one file
 * runs. Every file imports these so the project and the drive are one definition, not several copies.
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

/** One clean row where the merge is a person's: exit 10, ready, awaiting-human-merge, and a comment that
 *  names who merges (`why`) and claims no draft. */
export async function cleanRow(
  assert: (cond: boolean, msg: string) => void,
  name: string,
  opts: Parameters<typeof direct>[0],
  why: string,
): Promise<void> {
  const r = await direct(opts);
  const comment = r.forge.comments.at(-1) ?? "";
  assert(
    /direct:delivered publish:ok review:done ci:green land:refused handback:done$/.test(
      r.got.walk,
    ) && !r.forge.draft,
    `${name}: the direct route reached a refused land over a PR the forge holds ready (${seen(r)})`,
  );
  assert(
    r.got.code === 10 &&
      r.got.issue.prState === "ready" &&
      r.got.issue.cap === "awaiting-human-merge" &&
      r.got.issue.reviewComplete === true,
    `${name}: exit 10, prState ready, cap awaiting-human-merge (${seen(r)})`,
  );
  assert(
    comment.includes(why) && !DRAFT_WORDS.test(comment),
    `${name}: the comment names who merges and claims no draft (${comment})`,
  );
  const head = r.got.run.steps.find((s) => s.state === "direct")?.outcome?.directHead;
  const body = r.forge.prBody ?? "";
  assert(
    typeof head === "string" &&
      body.includes(`verified \`${head}\``) &&
      !/\bdraft\b|not verified/i.test(body),
    `${name}: the ready body names the verified head and drops the draft wording (${body})`,
  );
  assert(
    body.includes("test gate green at") || body.includes("no test is known to hold it"),
    `${name}: the ready body says what the test gate knows about the criterion (${body})`,
  );
}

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
