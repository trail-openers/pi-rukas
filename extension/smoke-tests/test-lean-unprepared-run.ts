#!/usr/bin/env bun
/**
 * `work-lean --unprepared draft` end to end, in a repository with no verify settings (#2676): the real
 * verb, engine, handlers, git and forge adapter over `lib/lean-unprepared-rig.ts`. GitHub and GitLab,
 * forge and host channel.
 */
import { writeFileSync } from "node:fs";
import { leanStateFile, loadRun, saveRun } from "../src/lean/state.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";
import { BRANCH, ISSUE, cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();
const SENTENCE =
  "Not verified locally. Lean did not wait for the project's CI. Review checks, if any, are listed separately.";
const DRAFT = [String(ISSUE), "--unprepared", "draft"];
/** Any claim that something passed, in text the run published. The draft line's "is not green" is none. */
const CLAIM = /tests? (?:have )?pass|\bCI (?:is )?(?:green|passed)|checks? pass|\(verified\)|\bgreen\b/i;
const published = (f: { prBody?: string; comments: string[] }, issue: Record<string, unknown>): string =>
  [f.prBody ?? "", ...f.comments, String((issue.handoff as { body?: string } | undefined)?.body ?? "")]
    .join("\n")
    .replace("verification is not green", "");

// ── direct delivers: a reviewed draft, exit 10, whatever the merge permission ──────────────────────
for (const forge of ["github", "gitlab"] as const)
  for (const channel of ["forge", "host"])
    for (const merge of channel === "forge" ? ["allowed", undefined] : ["allowed"]) {
      const label = `${forge}, ${channel} channel, --merge ${String(merge)}`;
      const rig = await unpreparedRig({ forge });
      const r = await rig.verb(merge === undefined ? DRAFT : [...DRAFT, "--merge", merge], {
        PI_ENSEMBLE_HANDOFF_CHANNEL: channel,
      });
      const f = rig.forge.read();
      assert(
        r.code === 10 &&
          r.walk === "ready:ok direct:delivered publish:ok review:done handback:done" &&
          r.issue.prState === "draft",
        `${label}: a reviewed draft at exit 10 (${r.code} ${r.walk} ${String(r.issue.prState)} ${JSON.stringify(r.doc).slice(0, 900)})`,
      );
      assert(f.opened && f.draft && !f.merged, `${label}: the PR is an unmerged draft`);
      assert(
        !f.calls.some((c) => c.includes("merge") || (c[2] === "ready" && !c.includes("--undo"))),
        `${label}: the forge was never asked to merge or to mark it ready`,
      );
      assert(rig.ranProject().length === 0, `${label}: no project command ran (${rig.ranProject().join()})`);
      assert(
        r.stderr.includes(
          `no verify settings at base ${rig.baseSha}: lean will run no project test command; this run can end only as a draft.`,
        ),
        `${label}: stderr says so (${r.stderr.slice(0, 300)})`,
      );
      assert((f.prBody ?? "").includes(SENTENCE), `${label}: the PR carries the sentence (${f.prBody})`);
      const report = channel === "host" ? (r.issue.handoff as { body?: string })?.body : f.comments[0];
      assert(
        (report ?? "").includes(SENTENCE) && f.comments.length === (channel === "host" ? 0 : 1),
        `${label}: the report carries it, once (${f.comments.length}: ${report})`,
      );
      assert(
        r.issue.localVerification === "not-configured" && r.issue.localVerificationNote === SENTENCE,
        `${label}: the JSON carries both (${JSON.stringify(r.issue.localVerification)})`,
      );
      assert(
        !CLAIM.test(published(f, r.issue)) && !/verified head: `/i.test(published(f, r.issue)),
        `${label}: no published text claims a pass (${CLAIM.exec(published(f, r.issue))?.[0]})`,
      );
      assert(rig.status() === "", `${label}: git status is clean after the run (${rig.status()})`);
      const rec = r.run as unknown as { unprepared?: string };
      const ready = r.run.steps[0]?.outcome as unknown as { notConfigured?: boolean };
      const gate = r.run.steps[1]?.outcome?.directVerify;
      assert(
        rec.unprepared === "draft" && ready.notConfigured === true && gate?.verdict === "unknown",
        `${label}: the record holds the option and the fact (${JSON.stringify([rec.unprepared, ready, gate])})`,
      );
      const replay = await rig.verb([String(ISSUE)]);
      assert(
        replay.issue.localVerification === "not-configured" && replay.code === 10,
        `${label}: a replay of the record, without the option, says the same`,
      );
    }

// ── direct keeps nothing: one comment, the ticket is not declined, specify is never called ─────────
for (const forge of ["github", "gitlab"] as const) {
  const rig = await unpreparedRig({ forge, edits: false });
  const r = await rig.verb(DRAFT);
  const f = rig.forge.read();
  assert(
    r.code === 10 && r.walk === "ready:ok direct:no-runner handback:done",
    `${forge}, no source change: handed back (${r.code} ${r.walk})`,
  );
  assert(
    f.comments.length === 1 &&
      (f.comments[0] ?? "").includes("the direct attempt kept no source change") &&
      (f.comments[0] ?? "").includes(SENTENCE) &&
      !/not ready to build/.test(f.comments[0] ?? "") &&
      !f.opened,
    `${forge}, no source change: one comment that names the cause, no PR (${f.comments.join("\n---\n")})`,
  );
  assert(
    (r.issue.failure as { kind?: string; message?: string })?.kind === "process" &&
      /kept no source change/.test((r.issue.failure as { message?: string })?.message ?? "") &&
      r.issue.localVerification === "not-configured" &&
      rig.ranProject().length === 0 &&
      rig.status() === "",
    `${forge}, no source change: the JSON names it (${JSON.stringify(r.issue.failure)} ${rig.status()})`,
  );
}

// ── the setup of every language passes ready, and nothing of the project runs ──────────────────────
for (const [name, files] of [
  ["go", { "go.mod": "module x\n", "main.go": "package main\n", "main_test.go": "package main\n" }],
  ["rust", { "Cargo.toml": '[package]\nname = "x"\n', "src/lib.rs": "\n" }],
  ["node", { "package.json": '{"scripts":{"test":"npm run x"}}', "a.test.js": "\n" }],
  ["python", { "pyproject.toml": "[tool.pytest]\n", "tests/test_a.py": "\n" }],
  ["empty", {}],
  ["work.json without verify", { ".pi/work.json": '{"version":1,"autoMerge":true}' }],
] as [string, Record<string, string>][]) {
  const rig = await unpreparedRig({ files });
  const r = await rig.verb(DRAFT);
  const f = rig.forge.read();
  assert(
    r.code === 10 && f.draft && !f.merged && rig.ranProject().length === 0 && rig.status() === "",
    `${name}: a draft, no project command (${r.code} ${r.walk} ${rig.ranProject().join()} ${rig.status()})`,
  );
}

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
  const none = { ...old, state: "ready", counters: { ...old.counters, draft: false, reviewDone: false, buildAttempts: 0 } };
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
    late.walk === "ready:setup" && /keeps the --unprepared it was created with \(refuse\)/.test(late.said),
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
    r.walk.startsWith("ready:ok direct:delivered publish:ok review:") && !/verify|specify|ci:|land/.test(r.walk),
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

// ── the review's own fix loop: its gate reads the same "nothing configured", and the draft stays one ───
{
  const rig = await unpreparedRig({
    finding: {
      check: "check_new.sh",
      text: 'grep -q "a = 1" a.ts || { echo "AssertionError: a changed"; exit 1; }\n',
      command: "sh check_new.sh",
    },
    fix: "export const a = 1; // not 2\n",
  });
  const r = await rig.verb([...DRAFT, "--merge", "allowed"]);
  const f = rig.forge.read();
  const review = r.run.steps.find((s) => s.state === "review")?.outcome;
  assert(
    r.code === 10 && review?.directMoved?.gate === "unknown" && f.draft && !f.merged,
    `a proven regression is fixed on an unprepared run, and the gate grades neither head (${r.walk} ${review?.reason} ${JSON.stringify(review?.directMoved)})`,
  );
  assert(
    !CLAIM.test(published(f, r.issue)) && f.comments[0]?.includes(SENTENCE) === true && rig.ranProject().length === 0,
    `the fixed draft's report claims no pass (${f.comments.join()})`,
  );
}

// ── a report whose words may not be published still says the run was not verified ──────────────────────
for (const channel of ["forge", "host"]) {
  const rig = await unpreparedRig({
    finding: {
      check: "check_new.sh",
      text: 'grep -q "a = 1" a.ts || { echo "AssertionError: a changed"; exit 1; }\n',
      command: "sh check_new.sh",
      claim: "it broke at 10.20.30.40",
    },
  });
  const r = await rig.verb(DRAFT, { PI_ENSEMBLE_HANDOFF_CHANNEL: channel });
  const text = rig.forge.read().comments[0] ?? (r.issue.handoff as { body?: string })?.body ?? "";
  assert(
    /part of the report was withheld by the public-text check/i.test(text) && text.includes(SENTENCE) && !text.includes("10.20.30.40"),
    `${channel}: a withheld report keeps the sentence (${text})`,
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
  const r = await rig.verb([String(ISSUE)], { PI_ENSEMBLE_LEAN_DIRECT_REVIEW: "0" });
  assert(
    r.code === 10 && r.walk.endsWith("review:done handback:done") && !rig.forge.read().merged,
    `review switched off on the resume: still a handback (${r.code} ${r.walk} ${JSON.stringify(r.doc).slice(0, 300)})`,
  );
}

// ── a ticket fault stays the ticket's ──────────────────────────────────────────────────────────────
{
  const rig = await unpreparedRig({ body: "prose with no block" });
  const r = await rig.verb([...DRAFT, "--spec-intake", "require"]);
  assert(r.code === 11 && rig.prompts().length === 0, `no pi-spec block: exit 11, as today (${r.code} ${r.walk})`);
}

// ── a refusal for want of settings gives way to a run that asks for a draft, and to nothing else ───
{
  const rig = await unpreparedRig({});
  const refused = await rig.verb([String(ISSUE)]);
  assert(
    refused.code === 10 && (refused.issue.failure as { kind?: string })?.kind === "setup" && rig.forge.read().calls.length === 0,
    `no option: the setup refusal, nothing read or posted (${refused.code} ${refused.walk})`,
  );
  const again = await rig.verb([String(ISSUE)]);
  assert(
    again.walk === "ready:setup" && JSON.stringify(again.run) === JSON.stringify(refused.run),
    "no option, again: the same record replays, as today",
  );
  const draft = await rig.verb(DRAFT);
  assert(
    draft.walk.startsWith("ready:ok direct:delivered") && rig.forge.read().draft,
    `the same issue with --unprepared draft starts fresh (${draft.walk})`,
  );
  const twice = await rig.verb(DRAFT);
  assert(
    JSON.stringify(twice.run) === JSON.stringify(draft.run),
    "a finished draft run is not started again by the option",
  );
  const kept = await rig.verb([String(ISSUE), "--unprepared", "refuse"]);
  assert(
    /keeps the --unprepared it was created with \(draft\)/.test(kept.said) && kept.walk === draft.walk,
    `a finished run keeps its own, and the verb says so (${kept.said})`,
  );
}

// ── a record with another value is refused at load ─────────────────────────────────────────────────
{
  const rig = await unpreparedRig({});
  const r = await rig.verb(DRAFT);
  const file = leanStateFile(rig.repoRoot, ISSUE);
  for (const [label, bad] of [
    ["unprepared", { ...r.run, unprepared: "yes" }],
    [
      "notConfigured",
      { ...r.run, steps: r.run.steps.map((s, i) => (i === 0 ? { ...s, outcome: { ...s.outcome, notConfigured: "x" } } : s)) },
    ],
    [
      "notConfigured",
      { ...r.run, steps: r.run.steps.map((s) => (s.state === "publish" ? { ...s, outcome: { ...s.outcome, notConfigured: true } } : s)) },
    ],
  ] as [string, unknown][]) {
    writeFileSync(file, JSON.stringify(bad));
    let threw = "";
    try {
      loadRun(rig.repoRoot, ISSUE);
    } catch (err) {
      threw = String(err);
    }
    assert(threw.includes(label), `a forged ${label} is refused at load (${threw.slice(0, 160)})`);
  }
}

cleanupUnprepared();
cleanupRoots();
process.exit(failures());
