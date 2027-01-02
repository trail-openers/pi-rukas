#!/usr/bin/env bun
/**
 * `--unprepared draft|refuse` (#2676): what the verb parses, who `ready` admits, where the machine sends
 * such a run, and that nothing changes without the option. The runs themselves are in
 * `test-lean-unprepared-run*.ts`.
 */
import { runWorkLeanVerb } from "../src/headless/work-lean.ts";
import { directVerifyOutcome } from "../src/lean-direct-verify.ts";
import { type ReadyDeps, phase1Handlers } from "../src/lean/command.ts";
import { runLean } from "../src/lean/engine.ts";
import { engineFacts } from "../src/lean/engine-facts.ts";
import { handbackBody } from "../src/lean/handback.ts";
import { postDerivedSpec, setLeanCommentPoster } from "../src/lean/io.ts";
import { next } from "../src/lean/machine.ts";
import { publishBody } from "../src/lean/publish-body.ts";
import { NO_TEST_RUNNER_RULE } from "../src/lean/ready-setup.ts";
import { specifyWorktreePath } from "../src/lean/specify-tree.ts";
import { type LeanRun, type Step, createRun } from "../src/lean/state.ts";
import { withEnv } from "./lib/env-scope.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanCertificate } from "./lib/lean-ci-land-fixture.ts";
import { deriveReply, tempGitRepo, worktreeCommit } from "./lib/lean-spec-intake-fixtures.ts";

const { assert, failures } = makeAssert();
const SHA = "a".repeat(40);

// ── the flag ───────────────────────────────────────────────────────────────────────────────────────
async function verb(argv: string[]) {
  const calls: Record<string, unknown>[] = [];
  const ctx = { repoRoot: "/nonexistent", host: { sendUserMessage: () => undefined } } as never;
  const out = await runWorkLeanVerb(argv, ctx, async (_root, _issue, opts) => {
    calls.push({ ...opts });
    const run = createRun({ issue: 7, version: "t", models: {}, baseSha: "", branch: "" });
    const done = { ...run, state: "handed-back" as const, result: { code: 10, reason: "done" } };
    return { summary: "done", result: { run: done, code: 10, state: "handed-back" as const } };
  });
  return { out, calls };
}
for (const [argv, want] of [
  [["7"], undefined],
  [["7", "--unprepared", "refuse"], undefined],
  [["--unprepared", "draft", "7"], "draft"],
] as [string[], string | undefined][]) {
  const { out, calls } = await verb(argv);
  assert(
    out.exitCode === 10 && calls[0]?.unprepared === want && "unprepared" in (calls[0] ?? {}) === (want !== undefined),
    `${argv.join(" ")}: the run is told ${String(want)} (${out.exitCode} ${JSON.stringify(calls)})`,
  );
}
for (const argv of [
  ["7", "--unprepared", "yes"],
  ["7", "--unprepared", "Draft"],
  ["7", "--unprepared", ""],
  ["7", "--unprepared"],
  ["7", "--unprepared=draft"],
  ["7", "--unprepared", "draft", "--unprepared", "draft"],
  ["7", "--unprepared", "refuse", "--unprepared", "draft"],
]) {
  const { out, calls } = await verb(argv);
  const code = (out.doc.error as { code?: string } | undefined)?.code;
  assert(
    out.exitCode === 40 && code === "bad-arguments" && calls.length === 0,
    `${argv.join(" ")}: exit 40 and nothing ran (${out.exitCode} ${String(code)})`,
  );
}
await withEnv({ PI_ENSEMBLE_LEAN_UNPREPARED: "draft", PI_ENSEMBLE_UNPREPARED: "draft" }, async () => {
  const { calls } = await verb(["7"]);
  assert(calls[0]?.unprepared === undefined, "a flag only: no environment variable says it");
});

// ── ready ──────────────────────────────────────────────────────────────────────────────────────────
async function ready(
  files: Record<string, string>,
  seed: Partial<LeanRun>,
  env: Record<string, string> = {},
  deps: Partial<ReadyDeps> = {},
) {
  const { dir, cleanup } = tempGitRepo("unprepared");
  const base = worktreeCommit(dir, { README: "x\n", ...files });
  let fetches = 0;
  try {
    const handlers = phase1Handlers(dir, 7, {}, {
      fetchBody: async () => {
        fetches++;
        return '```pi-spec v1\n{"problem":"p","criteria":[{"id":"AC1","text":"a","verify":"test"}],"size":"S"}\n```';
      },
      ...deps,
    });
    handlers.direct = async () => ({ kind: "no-runner", reason: "out of scope" });
    handlers.specify = async () => ({ kind: "budget", reason: "out of scope" });
    handlers.handback = async () => ({ kind: "done" });
    let run: LeanRun | undefined;
    await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_LAND: undefined, ...env }, async () => {
      run = (await runLean({ repoRoot: dir, issue: 7, handlers, seed: { version: "t", baseSha: base, ...seed } as never })).run;
    });
    const step = run?.steps[0]?.outcome as Record<string, unknown> | undefined;
    return { step, fetches, run, walk: run?.steps.map((s) => s.state).join(" ") };
  } finally {
    cleanup();
  }
}
const DRAFT = { unprepared: "draft", directFirst: true } as Partial<LeanRun>;
const work = (o: object): Record<string, string> => ({ ".pi/work.json": JSON.stringify({ version: 1, ...o }) });
{
  const r = await ready({}, DRAFT);
  assert(
    r.step?.kind === "ok" && r.step.notConfigured === true && r.walk === "ready direct handback",
    `no settings, draft: admitted, with the fact on the step (${JSON.stringify(r.step)} ${r.walk})`,
  );
  // As today, byte for byte: the same outcome object and the same record keys.
  const today = await ready({}, { directFirst: true });
  assert(
    JSON.stringify(today.step) === JSON.stringify({ kind: "setup", failedRules: [NO_TEST_RUNNER_RULE] }) &&
      !("unprepared" in (today.run ?? {})),
    `no settings, no option: today's refusal (${JSON.stringify(today.step)})`,
  );
  const usable = work({ verify: { test: "pytest {file}" } });
  const [a, b] = [await ready(usable, DRAFT), await ready(usable, { directFirst: true })];
  assert(
    JSON.stringify(a.step) === JSON.stringify({ kind: "ok" }) && JSON.stringify(b.step) === JSON.stringify(a.step),
    `a configured repository is prepared with or without the option (${JSON.stringify(a.step)})`,
  );
}
for (const files of [{}, work({ verify: { test: "pytest {file}" } })]) {
  // A derived contract is published by `ready`, and the post is told whether a tier will hold its guards.
  let told: unknown = "not posted";
  await ready(files, DRAFT, { PI_ENSEMBLE_LEAN_SPEC_INTAKE: "derive" }, {
    fetchBody: async () => "Make it work. It must say so.",
    issueTitle: async () => "t",
    dispatch: async () => ({ role: "explore", ok: true, text: deriveReply(["it works"]), toolUses: [], ms: 1, exitCode: 0 }),
    post: async (...args) => {
      told = args[5];
    },
  });
  const want = ".pi/work.json" in files ? undefined : true;
  assert(told === want, `a derived contract's post is told ${String(want)} (${String(told)})`);
}
for (const [label, files, seed, env, says] of [
  ["invalid JSON", { ".pi/work.json": "{nope" }, DRAFT, {}, /unusable.*not valid JSON/],
  ["a refused key", work({ lean: { specIntake: "derve" } }), DRAFT, {}, /unusable.*specIntake/],
  ["invalid JSON over a verify-cmd", { ".pi/work.json": "[]", ".pi/verify-cmd": "true" }, DRAFT, {}, /unusable/],
  ["a runner with no report", work({ verify: { test: "cargo test {file}" } }), DRAFT, {}, /verify\.roster/],
  ["a full tier alone", work({ verify: { full: "make test" } }), DRAFT, {}, /verify\.test is unset/],
  ["a fast tier alone", work({ verify: { fast: "make lint" } }), DRAFT, {}, /verify\.test is unset/],
  ["a roster alone", work({ verify: { roster: "x {report}" } }), DRAFT, {}, /verify\.test is unset/],
  ["a verify-cmd alone", { ".pi/verify-cmd": "make test" }, DRAFT, {}, /verify\.test is unset/],
] as [string, Record<string, string>, Partial<LeanRun>, Record<string, string>, RegExp][]) {
  const r = await ready(files, seed, env);
  const rule = String((r.step?.failedRules as string[] | undefined)?.[0]);
  assert(
    r.step?.kind === "setup" && r.step.notConfigured === undefined && says.test(rule) && r.fetches === 0,
    `${label}, draft: setup, the issue unread (${String(r.step?.kind)} ${rule})`,
  );
}

// ── the machine and the merge gate ─────────────────────────────────────────────────────────────────
const step = (state: Step["state"], outcome: object): Step =>
  ({ key: `7:${state}:0`, state, startedAt: 1, endedAt: 2, outcome }) as Step;
const READY = step("ready", { kind: "ok", notConfigured: true });
const runAt = (state: LeanRun["state"], steps: Step[], draft = true): LeanRun => {
  const r = createRun({ issue: 7, version: "t", models: {}, baseSha: SHA, branch: "" });
  return { ...r, state, steps, counters: { ...r.counters, draft } };
};
assert(next(runAt("direct", [READY]), { kind: "no-runner" }).state === "handback", "no-runner hands back");
assert(next(runAt("direct", []), { kind: "fell-through" }).state === "handback", "fell-through hands back (direct-empty)");
{
  const delivered = step("direct", { kind: "delivered", directHead: SHA });
  const cleanDone = { kind: "done" as const, directCertificate: cleanCertificate(SHA) };
  await withEnv({ PI_ENSEMBLE_LEAN_DIRECT_LAND: "1" }, async () => {
    assert(
      next(runAt("review", [READY, delivered]), cleanDone).state === "handback",
      "an unprepared run hands back at review, even with landing on and a clean certificate",
    );
    assert(
      next(runAt("review", [step("ready", { kind: "ok" }), delivered]), cleanDone).state === "ci",
      "any other run with landing on and a clean certificate goes to ci",
    );
  });
  const green = [
    step("direct", { kind: "delivered", directHead: SHA }),
    step("review", { kind: "done", directCertificate: cleanCertificate(SHA) }),
    step("ci", { kind: "green" }),
  ];
  const prepared = runAt("ci", [step("ready", { kind: "ok" }), ...green], false);
  const unprepared = runAt("ci", [READY, ...green], false);
  assert(engineFacts.landEarned(prepared), "control: this record has earned the merge");
  assert(
    !engineFacts.landEarned(unprepared) && /no verify settings/.test(engineFacts.landRefusal(unprepared)),
    `the same record of an unprepared run has not (${engineFacts.landRefusal(unprepared)})`,
  );
}

// ── the gate of an unprepared head runs nothing, whatever the config says by then ──────────────────
{
  const { dir, cleanup } = tempGitRepo("unprepared-gate");
  const base = worktreeCommit(dir, { README: "x\n" });
  const ran: string[] = [];
  const { execp } = await import("../src/exec.ts");
  const branch = "lean/issue-7";
  await execp("git", { argv: ["worktree", "add", "-q", "-b", branch, specifyWorktreePath(dir, 7), base], cwd: dir });
  const read = (notConfigured?: true) =>
    directVerifyOutcome(
      {
        repoRoot: dir,
        issue: 7,
        run: { branch, baseSha: base, deadlineMs: undefined, ...(notConfigured ? { notConfigured } : {}) },
        now: Date.now,
        reserveMs: 0,
      } as never,
      {
        exec: ((cmd: string, o: { argv?: string[] }) => {
          if (cmd !== "git") ran.push(cmd);
          return execp(cmd, o ?? {});
        }) as never,
        loadConfig: async () => ({ version: 1, autoMerge: false, budgets: {}, verify: { fast: "true", full: "false" } }) as never,
        fetchIssueBody: async () => "",
      },
    );
  const v = await read(true);
  assert(
    v.verdict === "unknown" && ran.length === 0 && /no verify settings at the run's base/.test(v.reason),
    `unprepared: unknown, nothing run (${v.verdict} ${ran.join()} ${v.reason})`,
  );
  await read();
  assert(ran.includes("true"), "control: without the mark the same gate runs the tiers");
  cleanup();
}

// ── the texts of a configured run are unchanged ────────────────────────────────────────────────────
{
  const SENTENCE =
    "Not verified locally. Lean did not wait for the project's CI. Review checks, if any, are listed separately.";
  const input = {
    issue: 7,
    spec: { problem: "p", size: "S", criteria: [{ id: "AC1", text: "a", verify: "test" }] },
    tests: {},
    verifyKind: undefined,
    draft: true,
    version: "1",
    models: {},
    baseSha: SHA,
    head: "b".repeat(40),
  } as unknown as Parameters<typeof publishBody>[0];
  const plain = publishBody(input);
  const marked = publishBody({ ...input, notConfigured: true } as typeof input);
  assert(
    !plain.includes("Not verified locally") && marked.replace(`- ${SENTENCE}\n`, "") === plain && marked !== plain,
    "the PR body gains one line, and only when marked",
  );
  const body = handbackBody(7, { needed: "n", frozen: [], branch: "b", pr: { kind: "none" } });
  assert(!body.includes("Not verified locally"), "the handback of any other run has no such line");

  const posts: string[] = [];
  const undo = setLeanCommentPoster(async (_i, text) => void posts.push(text));
  const spec = input.spec as Parameters<typeof postDerivedSpec>[2];
  const guards = [{ text: "the existing checks still pass" }];
  await postDerivedSpec("/nonexistent", 7, spec, "m", guards);
  await postDerivedSpec("/nonexistent", 7, spec, "m", guards, true);
  undo();
  assert(
    (posts[0] ?? "").includes("each is enforced by the run's full verify tier") &&
      !/enforced by|ci runs/.test(posts[1] ?? "") &&
      /Regression guards — not checked by this run/.test(posts[1] ?? ""),
    `a derived contract does not promise a tier the run has not (${posts[1]})`,
  );
}

process.exit(failures());
