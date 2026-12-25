#!/usr/bin/env bun
/**
 * `work-lean --unprepared draft` end to end, in a repository with no verify settings (#2676): the
 * run and its resumes.
 */
import { saveRun, type Step } from "../src/lean/state.ts";
import { withheldReport } from "../src/lean-report.ts";
import { UNPREPARED_SENTENCE } from "../src/lean-unprepared.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";
import { BRANCH, ISSUE, cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";
import { SENTENCE, DRAFT, CLAIM, published } from "./lib/lean-unprepared-text.ts";

const { assert, failures } = makeAssert();

// ── detection turned on between two visits moves nothing: the record decides ───────────────────────
{
  const rig = await unpreparedRig({
    files: { "pyproject.toml": "[tool.pytest]\n", "tests/test_a.py": "\n" },
    // A command that cannot start is what makes the review fall back on the project's own runner.
    finding: { check: "check_new.py", text: "x\n", command: "nosuchprogram check_new.py" },
  });
  const first = await rig.verb(DRAFT);
  // The record of a visit that died inside `ready`, then of one that died inside `direct`.
  const { result: _0, ...old } = first.run;
  const none = {
    ...old,
    state: "ready",
    counters: { ...old.counters, draft: false, reviewDone: false, buildAttempts: 0 },
  };
  const asked = { key: old.steps[0]?.key, state: "ready", startedAt: 1 };
  saveRun(rig.repoRoot, { ...none, steps: [asked] } as never);
  const early = await rig.verb([String(ISSUE)], { PI_ENSEMBLE_LEAN_DIRECT_FIRST: "0" });
  assert(
    early.walk.startsWith("ready:ok direct:") && early.issue.localVerification === "not-configured",
    `died inside ready, resumed without the option: the stored value decides (${early.walk})`,
  );
  const { unprepared: _u, ...plain } = none as unknown as Record<string, unknown>;
  saveRun(rig.repoRoot, { ...plain, steps: [asked] } as never);
  const late = await rig.verb(DRAFT);
  assert(
    late.walk === "ready:setup" &&
      /keeps the --unprepared it was created with \(refuse\)/.test(late.said),
    `created without it, resumed with it: refused, and the verb says why (${late.walk} ${late.said})`,
  );
  const { result: _r, ...rest } = first.run;
  const [ready, direct] = rest.steps;
  saveRun(rig.repoRoot, {
    ...rest,
    state: "direct",
    counters: { ...rest.counters, draft: false, reviewDone: false },
    steps: [ready, { key: direct?.key, state: direct?.state, startedAt: direct?.startedAt }],
  } as never);
  git(rig.repoRoot, "push", "-q", "origin", `:refs/heads/${BRANCH}`);
  rig.forge.patch({ opened: false, prBody: undefined });
  const r = await rig.verb([String(ISSUE)], { PI_ENSEMBLE_LEAN_DETECT_VERIFY: "1" });
  const f = rig.forge.read();
  assert(
    r.walk.startsWith("ready:ok direct:delivered publish:ok review:") &&
      !/verify|specify|ci:|land/.test(r.walk),
    `resumed without the option and with detection on: the same route (${r.walk})`,
  );
  assert(
    (f.prBody ?? "").includes(SENTENCE) && f.draft && rig.ranProject().length === 0,
    `resumed with detection on: still a draft, still no project command (${rig.ranProject().join()})`,
  );
  assert(
    rig.prompts().length >= 4 && !rig.prompts().some((p) => /one test file with/.test(p)),
    `resumed with detection on: no child is told of a detected runner (${rig.prompts().length} prompts)`,
  );
}

// ── a withheld report still says the run was not verified (#2676) ───────────────────────────────────
// The report that stands in for one the public-text check refused opens with the unprepared sentence.
// The rig cannot reach that refusal any more (a disclose-only review quotes no finding claim), so the
// function's own answer is judged here.
{
  const unprepared: Step[] = [
    {
      key: "7:ready:1",
      state: "ready",
      startedAt: 1,
      outcome: { kind: "ok", notConfigured: true },
    },
  ];
  const withheld = withheldReport(ISSUE, unprepared);
  assert(
    withheld.includes(UNPREPARED_SENTENCE) &&
      withheld.includes("withheld by the public-text check"),
    `an unprepared run's withheld report keeps the unprepared sentence (${withheld.slice(0, 120)})`,
  );
  assert(
    !withheldReport(ISSUE, []).includes(UNPREPARED_SENTENCE),
    "a prepared run's withheld report says nothing of the unprepared run",
  );
}

// ── the direct review turned off between two visits does not open the road to land ─────────────────
{
  const rig = await unpreparedRig({});
  const first = await rig.verb([...DRAFT, "--merge", "allowed"]);
  const { result: _r, ...rest } = first.run;
  saveRun(rig.repoRoot, {
    ...rest,
    state: "handback",
    steps: rest.steps.filter((s) => s.state !== "handback"),
  } as never);
  const r = await rig.verb([String(ISSUE)]);
  assert(
    r.code === 10 && r.walk.endsWith("review:done handback:done") && !rig.forge.read().merged,
    `an unprepared run resumed at review: still a handback (${r.code} ${r.walk} ${JSON.stringify(r.doc).slice(0, 300)})`,
  );
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
