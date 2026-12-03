#!/usr/bin/env bun
/**
 * What a `work-lean` run tells somebody else: this host's paths in no field, questions as one comment per
 * ticket text, a cut body that still works, and guards that are only text. Same rig as
 * `test-lean-bad-ticket.ts`.
 */
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { leanIssueResult } from "../src/headless/work-lean-result.ts";
import { runWorkLeanVerb } from "../src/headless/work-lean.ts";
import { WITHHELD, publicWords } from "../src/lean-public-words.ts";
import { refusalIsStale, textDigest } from "../src/lean-refusal.ts";
import { phase1Handlers } from "../src/lean/command.ts";
import { postDerivedSpec } from "../src/lean/io.ts";
import type { LeanRun, Step } from "../src/lean/state.ts";
import { withEnv } from "./lib/env-scope.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { FIXTURE_HOME, askReply } from "./lib/lean-derive-decision-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { type ForgeName, container, fakeForge, scripted, verb } from "./lib/lean-fake-forge.ts";

const { assert, failures } = makeAssert();
const FORGES: ForgeName[] = ["github", "gitlab"];
const CHANNELS = ["forge", "host"] as const;

// ── This host's home and the repository's path, in the words of a step that failed.
for (const name of FORGES)
  for (const channel of CHANNELS)
    for (const isPublic of [true, false]) {
      const forge = fakeForge(name, "x");
      forge.set({ public: isPublic });
      const at = container(forge);
      const words = `no red test; see ${FIXTURE_HOME}/logs/a.txt and ${at.dir}/out.txt`;
      // A path that the bound of 500 characters would cut in the middle.
      const long = `${"w ".repeat(242)}${FIXTURE_HOME}/logs/a.txt`;
      for (const said of [words, long]) {
        const r = await scripted(
          forge,
          at,
          {
            ready: async () => ({ kind: "ok" }),
            specify: async () => ({ kind: "red-test-gap", failedRules: [said], reason: said }),
          },
          { PI_ENSEMBLE_HANDOFF_CHANNEL: channel, HOME: FIXTURE_HOME },
        );
        const all = JSON.stringify(r.issue);
        assert(
          r.code === 10 && !all.includes("/srv/fix") && !all.includes(at.dir),
          `${name}, ${channel}, public ${isPublic}: no host path in the result (${all})`,
        );
        assert(
          said !== words ||
            /see ~\/logs\/a\.txt and <repo>\/out\.txt/.test(r.issue.failure?.message ?? ""),
          `${name}, ${channel}: …and the short form is still of use (${r.issue.failure?.message})`,
        );
      }
      at.cleanup();
      forge.cleanup();
    }

// ── A refusal that read no ticket holds the forge's own error.
for (const name of FORGES)
  for (const channel of CHANNELS)
    for (const [cause, shows] of [
      [`EACCES ${FIXTURE_HOME}/spec.md`, "could not read the issue: EACCES ~/spec.md"],
      ["EACCES /home/alice/spec.md", WITHHELD],
    ] as const) {
      const forge = fakeForge(name, "x");
      forge.set({ public: true });
      const at = container(forge);
      const fetchBody = async () => {
        throw new Error(cause);
      };
      const { ready } = phase1Handlers(at.dir, 7, {}, { fetchBody });
      const env = { PI_ENSEMBLE_HANDOFF_CHANNEL: channel, HOME: FIXTURE_HOME };
      const r = await scripted(forge, at, { ready }, env);
      const said = channel === "forge" ? forge.read().comments[0] : r.issue.handoff?.body;
      assert(
        r.code === 11 && said?.includes(`- ${shows}\n`) === true && !JSON.stringify(r.issue).includes("alice"),
        `${name}, ${channel}, ${cause}: the cause is shown as a comment would show it (${said})`,
      );
      at.cleanup();
      forge.cleanup();
    }

// ── The same for a run that threw, and for a start that was refused (exit 40).
for (const name of FORGES)
  for (const channel of CHANNELS) {
    const forge = fakeForge(name, "prose");
    const at = container(forge, "pytest --no-such-flag {file}");
    const env = { PI_ENSEMBLE_HANDOFF_CHANNEL: channel, HOME: path.dirname(at.dir) };
    const told: string[] = [];
    const ctx = { repoRoot: at.dir, host: { sendUserMessage: (t: string) => told.push(t) } };
    const crash = async (message: string) => {
      const out = await withEnv({ ...forge.env, ...env }, () =>
        runWorkLeanVerb(["7"], ctx as never, async () => {
          throw new Error(message);
        }),
      );
      return JSON.stringify([out.doc, told]);
    };
    const thrown = await crash(`cannot read ${at.dir}/x and ${path.dirname(at.dir)}/y`);
    assert(
      thrown.includes("cannot read <repo>/x and ~/y"),
      `${name}, ${channel}, exit 30: the paths are short in the document and the messages (${thrown})`,
    );

    await verb(forge, at.dir, env);
    const wt = path.join(at.dir, ".worktrees", "lean-7");
    const git = (...argv: string[]) => spawnSync("git", ["-C", at.dir, ...argv], { env: gitTestEnv() });
    git("worktree", "add", "-q", "-b", "lean/issue-7", wt, at.base);
    writeFileSync(path.join(wt, "work.txt"), "w");
    forge.set({ body: "other prose" });
    const left = await verb(forge, at.dir, env);
    const error = left.doc.error as { message: string };
    assert(
      left.exitCode === 40 &&
        error.message.includes("<repo>/.worktrees/lean-7 ") &&
        !JSON.stringify(left.doc).includes(path.dirname(at.dir)),
      `${name}, ${channel}, exit 40: the leftover is named without the host's path (${JSON.stringify(left.doc)})`,
    );
    at.cleanup();
    forge.cleanup();
  }
for (const home of ["/", " / "])
  await withEnv({ HOME: home }, async () => {
    const text = publicWords("see https://x.example/a / b");
    assert(text === "see https://x.example/a / b", `HOME=${home} is nobody's path (${text})`);
  });

// ── An open question: one comment per ticket text, whatever container asks, and the result says so.
const SENTENCE = "Old rows should go.";
/** One derive run to its end; only the child's reply is the case's own. */
const question = async (name: ForgeName, channel: (typeof CHANNELS)[number], forge = fakeForge(name, SENTENCE)) => {
  const at = container(forge);
  const ready = phase1Handlers(at.dir, 7, {}, {
    dispatch: async () =>
      ({ role: "explore", ok: true, text: askReply(["Which rows?", SENTENCE]), toolUses: [], ms: 1, exitCode: 0 }) as never,
  }).ready;
  const env = { PI_ENSEMBLE_HANDOFF_CHANNEL: channel, PI_ENSEMBLE_LEAN_SPEC_INTAKE: "derive" };
  const run = () => scripted(forge, at, { ready }, env);
  return { forge, at, run, r: await run() };
};
for (const name of FORGES) {
  const a = await question(name, "forge");
  const first = a.forge.read();
  const comment = first.comments[0] ?? "";
  assert(
    a.r.code === 11 && (a.r.issue.failure?.kind as string) === "needs-decision" && first.comments.length === 1,
    `${name}, a question: exit 11, needs-decision, one comment (${a.r.code}, ${first.comments.length})`,
  );
  assert(
    comment.startsWith(`<!-- pi-rukas:needs-decision issue=7 text=${textDigest(SENTENCE)} -->\n`) &&
      comment.includes("- Which rows?\n  > Old rows should go.") &&
      !comment.includes("lean-state") &&
      /Edit the issue body/.test(comment),
    `${name}, a question: its own marker, and a next step the author can take (${comment})`,
  );
  assert(
    first.labels.issue?.includes("needs-human-attention") === true &&
      a.r.issue.handoff?.labelApplied === true &&
      a.r.issue.handoff.channel === "forge" &&
      (a.r.issue.handoff.body ?? "").includes("not-ready comment posted"),
    `${name}, a question: the label of its neighbours, and a handoff (${JSON.stringify(a.r.issue.handoff)})`,
  );
  const b = await question(name, "forge", a.forge);
  const c = await question(name, "forge", a.forge);
  assert(
    a.forge.read().comments.length === 1 && (c.r.issue.handoff?.body ?? "").includes("already says this"),
    `${name}, a question in three containers: one comment (${a.forge.read().comments.length})`,
  );

  // The author answers. The checkout that asked starts again by itself.
  const answered = { ...a.r.run } as LeanRun;
  assert(
    !(await refusalIsStale(answered, async () => `${SENTENCE}\r\n`)) &&
      (await refusalIsStale(answered, async () => `${SENTENCE} All of them.`)),
    `${name}, a question: an unchanged ticket replays, an answered one starts fresh`,
  );
  // A refusal of the same text under \`require\` is another matter, in either order.
  const fresh = container(a.forge);
  await verb(a.forge, fresh.dir);
  assert(
    a.forge.read().comments.length === 2,
    `${name}, the same text refused under require: its own comment (${a.forge.read().comments.length})`,
  );
  for (const x of [a.at, b.at, c.at, fresh]) x.cleanup();
  a.forge.cleanup();

  const h = await question(name, "host");
  const body = h.r.issue.handoff?.body ?? "";
  assert(
    h.forge.read().comments.length === 0 &&
      Object.keys(h.forge.read().labels).length === 0 &&
      h.r.issue.handoff?.channel === "host" &&
      h.r.issue.handoff.labelSkipped === "host-channel" &&
      ["pi-rukas:needs-decision issue=7", "Which rows?", "Edit the issue body"].every((s) => body.includes(s)),
    `${name}, a question, host channel: nothing written, the report is in the result (${JSON.stringify(h.r.issue.handoff)})`,
  );
  h.at.cleanup();
  h.forge.cleanup();
}

// ── A body over its bound loses the middle, never the marker line or what a person does next.
for (const name of FORGES) {
  const many = Array.from({ length: 12 }, (_, i) => ({ id: `bad id ${i} ${"w ".repeat(80)}`, text: "a", verify: "test" }));
  const spec = { problem: "p", criteria: many, size: "S" };
  const forge = fakeForge(name, `\`\`\`pi-spec v1\n${JSON.stringify(spec)}\n\`\`\``);
  const at = container(forge);
  const rules = Array.from({ length: 12 }, (_, i) => `rule ${i} ${"w ".repeat(90)}`);
  const r = await scripted(
    forge,
    at,
    { ready: async () => ({ kind: "fail", failedRules: rules, refusedText: "a".repeat(63) + "1" }) },
    { PI_ENSEMBLE_HANDOFF_CHANNEL: "host" },
  );
  const body = r.issue.handoff?.body ?? "";
  assert(
    body.length <= 1100 &&
      body.includes(`\n<!-- pi-rukas:not-ready issue=7 text=${"a".repeat(63)}1 -->\n`) &&
      body.includes("[…]") &&
      body.endsWith("then start the run again."),
    `${name}, a long refusal: marker and next step survive the cut (${body.length}: ${body})`,
  );
  at.cleanup();

  const back = container(forge);
  const gap = `${"needed ".repeat(200)}`;
  const g = await scripted(
    forge,
    back,
    {
      ready: async () => ({ kind: "ok" }),
      specify: async () => ({ kind: "red-test-gap", failedRules: [gap], reason: gap }),
    },
    { PI_ENSEMBLE_HANDOFF_CHANNEL: "host" },
  );
  const text = g.issue.handoff?.body ?? "";
  assert(
    text.length <= 500 && text.endsWith("PR: no PR yet") && (text.match(/^```/gm)?.length ?? 0) === 2,
    `${name}, a long handback: where the work is survives, outside a closed fence (${text.length}: ${text})`,
  );
  back.cleanup();
  forge.cleanup();
}

// ── A regression guard is the child's sentence. Judged as written, then shown as text.
for (const name of FORGES)
  for (const [entry, guard, shown] of [
    ["", "@octocat closes #4 <img src=x> still work", true],
    ["alice@corp.example", "mail to alice@corp.example still works", false],
  ] as const) {
    const forge = fakeForge(name, "x", entry);
    forge.set({ public: true });
    const at = container(forge);
    const spec = { problem: "p", criteria: [{ id: "AC1", text: "a", verify: "test" }], size: "S" };
    await withEnv(forge.env, () =>
      postDerivedSpec(at.dir, 7, spec as never, "m", [{ text: guard }, { text: "it builds" }] as never),
    );
    const said = forge.read().comments[0] ?? "";
    assert(
      !/@octocat|#4|<img|corp.example/.test(said) &&
        said.includes(shown ? "- ＠octocat closes ＃4" : `- ${WITHHELD}`) &&
        said.includes("it builds") === shown,
      `${name}, a guard in the derived-spec comment is inert or withheld (${said})`,
    );
    at.cleanup();
    forge.cleanup();
  }

// ── When a refused record is judged again: one row per reason to say no.
{
  const step = (state: string, outcome: object): Step =>
    ({ state, key: state, startedAt: 1, endedAt: 2, outcome }) as unknown as Step;
  const ready = step("ready", { kind: "fail", failedRules: ["r"], refusedText: textDigest("old") });
  const run = (over: object): LeanRun =>
    ({ issue: 7, state: "not-ready", result: { code: 11 }, steps: [ready], ...over }) as unknown as LeanRun;
  const changed = async () => "new";
  for (const [tag, record, stale] of [
    ["a refusal whose text changed", run({}), true],
    ["the same from a run that was not refused", run({ state: "handed-back" }), false],
    ["the same from a run that has not ended", run({ result: undefined }), false],
    ["a log that went past the refusal", run({ steps: [ready, step("build", { kind: "ok" })] }), false],
    ["a refusal that read no text", run({ steps: [step("ready", { kind: "fail" })] }), true],
  ] as const)
    assert((await refusalIsStale(record, changed)) === stale, `${tag}: ${stale ? "judged again" : "replayed"}`);
  assert(!(await refusalIsStale(run({}), async () => "old\n")), "an unchanged text: replayed");
  const dark = refusalIsStale(run({}), async () => {
    throw new Error("down");
  });
  assert(!(await dark), "an unreadable ticket: replayed");
}

// ── The verb's summary gives up the run's words together with the report.
for (const name of FORGES) {
  const forge = fakeForge(name, "x", "falconbase");
  forge.set({ public: true });
  const at = container(forge);
  const r = await scripted(forge, at, {
    ready: async () => ({ kind: "ok" }),
    specify: async () => ({ kind: "red-test-gap", failedRules: ["falconbase"], reason: "falconbase" }),
  });
  rmSync(path.join(at.dir, ".pi", "lean-state"), { recursive: true, force: true });
  const out = await withEnv(forge.env, () =>
    runWorkLeanVerb(
      ["7"],
      { repoRoot: at.dir, host: { sendUserMessage: () => {} } } as never,
      async () => ({ summary: "work-lean #7: handed-back — falconbase", result: r }),
    ),
  );
  assert(
    String(out.doc.summary).endsWith(WITHHELD) && !JSON.stringify(out.doc).includes("falconbase"),
    `${name}, a withheld report: the summary is withheld too (${JSON.stringify(out.doc.summary)})`,
  );
  assert(leanIssueResult(r.run, r.code).failure?.message === WITHHELD, `${name}: …and failure.message`);

  // Words that may go out, but for where this host keeps things: in no field of the verb's document, and in
  // no digest of the comment's marker, or a guess of the home directory could be tested against it.
  const markers = new Set<string>();
  for (const home of [FIXTURE_HOME, "/opt/other"]) {
    forge.set({ comments: [] });
    const run = await scripted(
      forge,
      at,
      {
        ready: async () => ({ kind: "ok" }),
        specify: async () => ({ kind: "red-test-gap", failedRules: [`see ${home}/a and ${at.dir}/b`] }),
      },
      { HOME: home },
    );
    markers.add(forge.read().comments[0]?.split("\n")[0] ?? "");
    const shown = await withEnv({ ...forge.env, HOME: home }, () =>
      runWorkLeanVerb(
        ["7"],
        { repoRoot: at.dir, host: { sendUserMessage: () => {} } } as never,
        async () => ({ summary: `work-lean #7: see ${home}/a and ${at.dir}/b`, result: run }),
      ),
    );
    const text = JSON.stringify(shown.doc);
    assert(
      !text.includes(home) && !text.includes(at.dir) && text.split("see ~/a and <repo>/b").length === 3,
      `${name}, HOME=${home}: the summary and failure.message hold the short forms (${text})`,
    );
    rmSync(path.join(at.dir, ".pi", "lean-state"), { recursive: true, force: true });
  }
  assert(markers.size === 1, `${name}: the marker is the same for every home (${[...markers].join()})`);
  at.cleanup();
  forge.cleanup();
}

process.exit(failures());
