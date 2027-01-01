#!/usr/bin/env bun
/**
 * lean: before a step writes to the pull request its record names, it asks which repository that one is from.
 * The production seams run over the fake forge's own command lines.
 */
import { forgeHandback, hostHandback } from "../src/lean-report.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { landDeps } from "../src/lean/land-deps.ts";
import { reviewDeps } from "../src/lean/review-deps.ts";
import { createRun } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ISSUE, cleanupRigs, decided, landRig } from "./lib/lean-land-review-rig.ts";
import { crossed, unknownSource } from "./lib/lean-land-target-rig.ts";
import { direct, seen } from "./lib/lean-ready-pr-rig.ts";
import { BRANCH, cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { cleanupUnprepared } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();
const said = (p: PromiseLike<unknown>): Promise<string> =>
  Promise.resolve(p).then(
    () => "done",
    (err: unknown) => (err as Error).message,
  );

for (const forge of ["github", "gitlab"] as const) {
  const rig = await landRig({ forge });
  /** What was written to the forge since the last call: every command but a view, a list and a plain read. */
  let from = 0;
  const writes = (): string[] => {
    const calls = rig.forge.read().calls;
    const fresh = calls
      .slice(from)
      .filter((c) => /^(ready|comment|update|note)$/.test(c[2] ?? "") || c.includes("POST"));
    from = calls.length;
    return fresh.map((c) => c.slice(0, 4).join(" "));
  };
  const ready = () =>
    said(rig.within(async () => reviewDeps(true).readyPr?.(rig.repoRoot, 42, "a finding")));
  const toDraft = () => said(rig.within(async () => landDeps(true).toDraft(rig.repoRoot, 42)));
  for (const [name, row, why] of [
    ["another repository", crossed(forge), /PR #42 comes from another repository/],
    [
      "a repository the forge does not say",
      unknownSource(forge),
      /did not say which repository PR #42 is from/,
    ],
  ] as [string, Record<string, unknown>, RegExp][]) {
    rig.forge.patch({ opened: true, draft: true, row });
    writes();
    const marked = await ready();
    const first = writes();
    assert(
      why.test(marked) && first.length === 0,
      `${forge}, ${name}: no comment and no ready mark (${marked}; ${first.join(", ")})`,
    );
    rig.forge.patch({ draft: false });
    const drafted = await toDraft();
    const second = writes();
    assert(
      why.test(drafted) && second.length === 0,
      `${forge}, ${name}: not put back to draft (${drafted}; ${second.join(", ")})`,
    );
  }
  rig.forge.patch({ opened: true, draft: true, row: {} });
  const marked = await ready();
  const isReady = rig.forge.read().draft === false;
  const drafted = await toDraft();
  assert(
    marked === "done" && isReady && drafted === "done" && rig.forge.read().draft,
    `${forge}: the run's own is marked ready and put back to draft (${marked}; ${drafted})`,
  );

  // ── the hand-back: the recorded one gets the label, and its address is given, once it is known to be ours.
  const url = `https://forge.example/o/r/${forge === "github" ? "pull" : "-/merge_requests"}/42`;
  const steps = [
    decided("publish", { kind: "ok", prUrl: url }),
    decided("land", { kind: "refused", reason: "land refused: a reason" }),
  ];
  const made = { issue: ISSUE, version: "test", models: {}, baseSha: rig.baseSha, branch: BRANCH };
  const ctx = {
    repoRoot: rig.repoRoot,
    issue: ISSUE,
    run: { ...createRun(made), steps },
    steps,
    stepKey: "7:handback:0",
    now: () => 1,
  } as HandlerCtx;
  const unsaid = `PR: ${url} (the forge did not say which repository it is from)`;
  for (const [name, patch, line, onPr] of [
    ["the run's own", { row: {} }, `PR: ${url}`, true],
    [
      "another repository's",
      { row: crossed(forge) },
      "PR: the recorded PR is not this run's",
      false,
    ],
    ["one the forge does not say", { row: unknownSource(forge) }, unsaid, false],
    ...(forge === "github"
      ? [["one that cannot be read", { row: {}, viewFails: true }, unsaid, false]]
      : []),
  ] as [string, Record<string, unknown>, string, boolean][]) {
    rig.forge.patch({ opened: true, draft: false, comments: [], ...patch });
    const at = rig.forge.read().calls.length;
    await rig.within(() => forgeHandback(rig.repoRoot, ISSUE, ctx));
    const { calls, comments } = rig.forge.read();
    // gh names the number behind the verb, glab at the end of its path.
    const labels = calls
      .slice(at)
      .filter((c) => c.includes("--add-label") || c.some((w) => w.startsWith("add_labels=")))
      .map((c) => (forge === "github" ? c[3] : /\d+$/.exec(c.at(-1) ?? "")?.[0]));
    const on = (n: string): boolean => labels.includes(n);
    assert(
      on("7") && on("42") === onPr && comments.at(-1)?.split("\n").at(-1) === line,
      `${forge}, hand-back, ${name}: the label on the issue${onPr ? " and the PR" : " alone"}, and "${line}" (${labels.join()}; ${String(comments.at(-1)?.split("\n").at(-1))})`,
    );
    const host = await rig.within(() => hostHandback(rig.repoRoot, ISSUE, ctx));
    assert(
      host.report?.split("\n").at(-1) === line,
      `${forge}, the host's hand-back, ${name}: the same line (${String(host.report?.split("\n").at(-1))})`,
    );
  }
  rig.forge.patch({ row: {}, viewFails: false });

  // ── the recorded one counts only while it is open.
  const open = () => rig.within(async () => landDeps(true).openPr(rig.repoRoot, 42));
  const before = await open();
  rig.forge.patch({ row: { state: forge === "github" ? "CLOSED" : "closed" } });
  const after = await open();
  assert(
    before === 42 && after === undefined,
    `${forge}: an open one is taken and a closed one is not (${String(before)}, ${String(after)})`,
  );
}

// ── a whole run that is refused at the mark writes nothing to the PR either.
{
  const r = await direct({
    env: { PI_ENSEMBLE_LEAN_MERGE: "never" },
    patch: { row: { isCrossRepository: true } },
  });
  const to42 = r.forge.calls
    .filter((c) => c[1] === "pr" && c[3] === "42" && c[2] !== "view")
    .map((c) => c.slice(1, 4).join(" "));
  const comment = r.forge.comments.at(-1) ?? "";
  assert(
    !/review:done/.test(r.got.walk) &&
      to42.length === 0 &&
      /PR: the recorded PR is not this run's$/.test(comment),
    `a whole run, refused before the ready mark: nothing is written to the PR (${to42.join()}; ${seen(r)})`,
  );
}

cleanupUnprepared();
cleanupRigs();
cleanupRoots();
process.exit(failures());
