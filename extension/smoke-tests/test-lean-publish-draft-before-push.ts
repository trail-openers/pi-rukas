#!/usr/bin/env bun
/**
 * lean/publish — a PR already open on the branch is a draft BEFORE the push.
 *
 * A push onto a ready PR puts a head nobody has reviewed on something a repository
 * can merge by itself, so the claim here is about ORDER: every case records the
 * step's forge calls and its push in one log and compares the whole sequence. Origin
 * is a real bare repo, so "nothing was pushed" is also read off the ref.
 *
 *   (a) the run's own ready PR is drafted and read back, then the push goes
 *   (b) a PR that is already a draft is read, never drafted again
 *   (c) no draft, no push: `prDraft` fails, the read-back says ready, says nothing,
 *       or fails, or the first read fails
 *   (d) a list that fails stops the push, with the branch on origin or not
 *   (e) a ready PR on a branch origin does not hold is drafted before the push too
 *   (f) a refused push leaves the PR as it was: another run's PR, an unusable name,
 *       two open PRs on a branch origin does not hold
 *   (g) a PR marked ready while the push ran is put back afterwards
 *   (h) nothing to push, and nothing open: the sequence each of those has
 */

import { rmSync } from "node:fs";
import { PublishInfraError } from "../src/lean/publish-deps.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { type PublishOpts, ROOTS, originHead, runPublish } from "./lib/lean-publish-fixture.ts";
import { type FakeForge, fakeForge, fakePr } from "./lib/lean-publish-forge.ts";

const { assert, failures } = makeAssert();

const OWN_URL = "https://forge.example/pull/55";
/** The run published once, origin still holds that head, and a newer one is due. */
const REPUBLISH = { originStale: "own-publish", priorPublish: { prUrl: OWN_URL } } as const;

/** One publish with every forge call and the push in one log, in call order. */
async function drive(
  opts: PublishOpts,
  over: Parameters<typeof fakeForge>[0] = {},
  on: { push?: (f: FakeForge) => void; prDraft?: (f: FakeForge) => void } = {},
) {
  const log: string[] = [];
  const f = fakeForge(over);
  const { prList, prView, prDraft, prCreate } = f;
  f.prList = async (q) => {
    log.push("prList");
    // As `gh pr list --json` answers: without `isDraft`, so only `prView` can say.
    return (await prList(q)).map((pr) => ({ ...pr, isDraft: undefined }));
  };
  f.prView = (n) => {
    log.push("prView");
    return prView(n);
  };
  f.prDraft = async (n) => {
    log.push("prDraft");
    await prDraft(n);
    on.prDraft?.(f);
  };
  f.prCreate = (...args) => {
    log.push("prCreate");
    return prCreate(...args);
  };
  const r = await runPublish({
    ...opts,
    depsOver: { forge: async () => f },
    execOver: (_cmd, o) => {
      if (o?.argv?.includes("push") === true) {
        log.push("push");
        on.push?.(f);
      }
      return undefined;
    },
  });
  return { r, calls: log.join(" "), tip: originHead(r.origin, r.branch ?? "") };
}

const row = (issue: number, isDraft: boolean, url = OWN_URL) =>
  fakePr(55, url, `lean/issue-${issue}`, isDraft);

// ------------------------------------------- (a) ready -> draft, read back, push
{
  const { r, calls, tip } = await drive({ issue: 951, ...REPUBLISH }, { prs: [row(951, false)] });
  assert(
    calls === "prList prView prDraft prView push prList prView",
    `(a) the ready PR is drafted and read back before the push (got ${calls})`,
  );
  assert(
    r.outcome?.kind === "ok" && r.outcome.draft === true && r.outcome.prUrl === OWN_URL,
    `(a) the run publishes into its own PR as a draft (got ${r.threw?.message})`,
  );
  assert(tip === r.head, "(a) origin holds the new head");
}

// ------------------------------------------------------- (b) already a draft
{
  const { r, calls, tip } = await drive({ issue: 952, ...REPUBLISH }, { prs: [row(952, true)] });
  assert(
    calls === "prList prView push prList prView",
    `(b) a draft is read and pushed to, never drafted again (got ${calls})`,
  );
  assert(r.outcome?.draft === true && tip === r.head, "(b) the head is published as a draft");
}

// ------------------------------------------------------ (c) no draft, no push
{
  const cases: {
    label: string;
    calls: string;
    why: RegExp;
    over?: Parameters<typeof fakeForge>[0];
    prDraft?: (f: FakeForge) => void;
  }[] = [
    {
      label: "prDraft fails",
      calls: "prList prView prDraft",
      why: /back to draft/,
      over: { draftThrows: true },
    },
    {
      label: "the read-back says ready",
      calls: "prList prView prDraft prView",
      why: /does not report itself a draft/,
      over: { afterDraft: new Map([[55, false]]) },
    },
    {
      label: "the read-back carries no draft state",
      calls: "prList prView prDraft prView",
      why: /does not report itself a draft/,
      over: { afterDraft: new Map([[55, undefined]]) },
    },
    {
      label: "the read-back fails",
      calls: "prList prView prDraft prView",
      why: /does not report itself a draft.*could not reach the host/,
      prDraft: (f) => {
        f.viewThrows = true;
      },
    },
    {
      label: "the first read fails",
      calls: "prList prView",
      why: /could not tell whether/,
      over: { viewThrows: true },
    },
  ];
  for (const [i, c] of cases.entries()) {
    const issue = 953 + i;
    const { r, calls, tip } = await drive(
      { issue, ...REPUBLISH },
      { prs: [row(issue, false)], ...c.over },
      { prDraft: c.prDraft },
    );
    assert(calls === c.calls, `(c) ${c.label}: the step stops before the push (got ${calls})`);
    assert(
      r.threw instanceof PublishInfraError && c.why.test(r.threw.message),
      `(c) ${c.label}: the refusal says why (got ${r.threw?.name}: ${r.threw?.message})`,
    );
    assert(
      tip === r.priorHead && !/pushed|on origin/.test(r.threw?.message ?? ""),
      `(c) ${c.label}: origin still holds the previous head, and nothing claims a push`,
    );
  }
}

// ------------------------------------------ (d) a list that fails is not "none"
for (const [issue, label, shape] of [
  [961, "the branch is on origin", REPUBLISH],
  [962, "the branch is not on origin", { noPush: true }],
] as const) {
  const { r, calls, tip } = await drive({ issue, ...shape }, { listThrows: true });
  assert(calls === "prList", `(d) ${label}: nothing follows the failed list (got ${calls})`);
  assert(
    r.threw instanceof PublishInfraError && /could not list open PRs/.test(r.threw.message),
    `(d) ${label}: the refusal names the list (got ${r.threw?.name}: ${r.threw?.message})`,
  );
  assert(tip === (r.priorHead ?? ""), `(d) ${label}: nothing was pushed`);
}

// --------------------------------- (e) a ready PR whose branch origin lacks
{
  const { r, calls, tip } = await drive({ issue: 963, noPush: true }, { prs: [row(963, false)] });
  assert(
    calls === "prList prView prDraft prView push prList prView",
    `(e) the PR is drafted before the branch comes back (got ${calls})`,
  );
  assert(tip === r.head, "(e) origin holds the new head");
}

// ------------------------------------ (f) a refused push leaves the PR as it was
{
  const other = row(964, false, "https://forge.example/pull/999");
  const { r, calls, tip } = await drive({ issue: 964, ...REPUBLISH }, { prs: [other] });
  assert(calls === "prList", `(f) another run's PR is not touched (got ${calls})`);
  assert(
    /refusing to rewrite/.test(r.threw?.message ?? "") && other.isDraft === false,
    `(f) it is refused and still ready (got ${r.threw?.message})`,
  );
  assert(tip === r.priorHead, "(f) nothing was pushed over it");
}
{
  // Legal to git and to `assertSafeRef`, refused by the network-git name check.
  const branch = "lean/issue-965{x}";
  const named = fakePr(55, OWN_URL, branch, false);
  const { r, calls, tip } = await drive({ issue: 965, branch, noPush: true }, { prs: [named] });
  assert(calls === "prList", `(f) a name the push refuses leaves the PR alone (got ${calls})`);
  assert(
    /refusing to push/.test(r.threw?.message ?? "") && named.isDraft === false,
    `(f) the name is what refused it (got ${r.threw?.message})`,
  );
  assert(tip === "", "(f) nothing was pushed under that name");
}

{
  // One branch, two targets: a push would put the head on both.
  const urls = [OWN_URL, "https://forge.example/pull/56"];
  const prs = urls.map((url, i) => fakePr(55 + i, url, "lean/issue-969", false));
  const { r, calls, tip } = await drive({ issue: 969, noPush: true }, { prs });
  assert(calls === "prList", `(f) neither of two open PRs is touched (got ${calls})`);
  assert(
    r.threw instanceof PublishInfraError &&
      /refusing to push/.test(r.threw.message) &&
      urls.every((url) => r.threw?.message.includes(url)) &&
      prs.every((pr) => pr.isDraft === false),
    `(f) the refusal names both, and both are still ready (got ${r.threw?.name}: ${r.threw?.message})`,
  );
  assert(tip === "", "(f) nothing was pushed under two open PRs");
}

// ----------------------------------------- (g) marked ready while the push ran
{
  const pr = row(966, false);
  const { r, calls } = await drive(
    { issue: 966, ...REPUBLISH },
    { prs: [pr] },
    {
      push: () => {
        pr.isDraft = false;
      },
    },
  );
  assert(
    calls === "prList prView prDraft prView push prList prView prDraft prView",
    `(g) the check after the push puts it back again (got ${calls})`,
  );
  assert(r.outcome?.draft === true && pr.isDraft === true, "(g) the PR ends as a draft");
}

// ---------------------------------------------- (h) nothing to push, nothing open
{
  const { r, calls } = await drive({ issue: 967, originAtHead: true }, { prs: [row(967, false)] });
  assert(
    calls === "prList prView prDraft prView" && r.outcome?.draft === true,
    `(h) with the head already on origin the ready PR is drafted, with no push (got ${calls})`,
  );
}
{
  const { r, calls, tip } = await drive({ issue: 968, noPush: true });
  assert(
    calls === "prList push prList prCreate prView" && tip === r.head,
    `(h) a first publish pushes and then opens its PR (got ${calls})`,
  );
}

if (failures() === 0) console.log("\nlean publish, draft before push: all assertions passed");
for (const dir of ROOTS) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Best-effort: a temp dir the OS reaps anyway is not a failing assertion.
  }
}
process.exit(failures());
