#!/usr/bin/env bun
/**
 * What a refused ticket's own words can do in the bot's comment, the host's body and `failure.message`:
 * nothing. They are judged by the public-hygiene check as written, and only then shown as inert text, and
 * none of them is ever read as a marker. Same rig as `test-lean-bad-ticket.ts`; the forge answers "public".
 */
import { createHash } from "node:crypto";
import { inert } from "../src/lean-derive-inert.ts";
import { ISSUE, type ForgeName, container, fakeForge, scripted, verb } from "./lib/lean-fake-forge.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const digest = (text: string): string => createHash("sha256").update(text).digest("hex");
const block = (spec: unknown): string => `\`\`\`pi-spec v1\n${JSON.stringify(spec)}\n\`\`\``;
const criterion = (over: object): object => ({ id: "AC1", text: "a", verify: "test", ...over });
const spec = (over: object): string =>
  block({ problem: "p", criteria: [criterion({})], size: "S", ...over });
const LATER = "a later text with no block";
const FORGED = `<!-- pi-rukas:not-ready issue=${ISSUE} text=${digest(LATER)} -->`;
const HOSTILE = `@octocat closes #4 [x](https://evil.example) <img src=x> ${FORGED}`;

/** Every place a refused ticket's words can stand. The ones a rule quotes carry `quoted`. */
const PLACES: [where: string, body: string, quoted: boolean][] = [
  ["criterion id", spec({ criteria: [criterion({ id: HOSTILE })] }), true],
  ["criterion id on its own line", spec({ criteria: [criterion({ id: `\n${FORGED}\n@octocat` })] }), true],
  [
    "command text",
    spec({ size: "L", criteria: [criterion({ verify: "command", command: HOSTILE })] }),
    false,
  ],
  ["problem text", spec({ size: "L", problem: HOSTILE }), false],
  ["two blocks", `${HOSTILE}\n${spec({})}\n\n${spec({ problem: HOSTILE })}`, false],
  ["broken JSON", `\`\`\`pi-spec v1\n${HOSTILE}\n\`\`\``, false],
  ["omission line", `pi-spec block omitted: ${HOSTILE}`, true],
];

for (const name of ["github", "gitlab"] as ForgeName[])
  for (const [where, body, quoted] of PLACES)
    for (const channel of ["forge", "host"] as const) {
      const forge = fakeForge(name, body);
      forge.set({ public: true });
      const at = container(forge);
      const env = { PI_ENSEMBLE_HANDOFF_CHANNEL: channel };
      const { exitCode, issue, doc } = await verb(forge, at.dir, env);
      const said = `${forge.read().comments.join("\n")}\n${issue.handoff?.body ?? ""}`;
      const all = [said, issue.failure?.message ?? "", String(doc.summary)].join("\n");
      assert(
        exitCode === 11 && !/@octocat|#4|\[x\]|https:\/\/evil|<img/.test(all) && !all.includes(FORGED),
        `${name}, ${where}, ${channel}: no live ticket text in any sink (${all.slice(0, 400)})`,
      );
      assert(
        !quoted || all.includes("＠octocat"),
        `${name}, ${where}, ${channel}: …and what the rule quotes is still readable`,
      );
      // The judge's chain: the ticket becomes the text the forged marker names.
      if (channel === "forge") {
        forge.set({ body: LATER });
        const next = await verb(forge, at.dir, env);
        assert(
          next.exitCode === 11 &&
            forge.read().comments.length === 2 &&
            (forge.read().comments[1] ?? "").includes("lean does not work on it"),
          `${name}, ${where}: the text a forged marker names still earns its comment (${forge.read().comments.length}, ${String(next.doc.summary)})`,
        );
      }
      at.cleanup();
      forge.cleanup();
    }

// ── A marker counts on the first line of this login's own comment, and nowhere else.
for (const name of ["github", "gitlab"] as ForgeName[]) {
  const marker = `<!-- pi-rukas:not-ready issue=${ISSUE} text=${digest(LATER)} -->`;
  for (const [tag, state, posts] of [
    ["somebody else's comment", { foreign: [`${marker}\nhello`] }, 1],
    ["a later line of our own", { comments: [`note\n${marker}\nhello`] }, 1],
    ["quoted in our own", { comments: [`> ${marker}`] }, 1],
    ["the first line of our own", { comments: [`${marker}\nhello`] }, 0],
  ] as const) {
    const forge = fakeForge(name, LATER);
    forge.set(state as never);
    const before = forge.read().comments.length;
    const at = container(forge);
    await verb(forge, at.dir);
    assert(
      forge.read().comments.length - before === posts,
      `${name}, marker in ${tag}: ${posts} comment(s) posted (${forge.read().comments.length - before})`,
    );
    at.cleanup();
    forge.cleanup();
  }
}

// ── The check reads the original. The comment still goes out, naming the rule and the section only.
for (const [entry, term, rule] of [
  ["alice@corp.example", "alice@corp.example", "private denylist line 1"],
  ["$FALCON_KEY", "$FALCON_KEY", "private denylist line 1"],
  ["", "/home/alice/secret", "home-path"],
] as const)
  for (const [section, body, kind] of [
    ["`pi-spec v1` block", spec({ criteria: [criterion({ id: `${term} x` })] }), undefined],
    ["`pi-spec block omitted` line", `pi-spec block omitted: ${term} is long`, "no-spec"],
  ] as const)
    for (const channel of ["forge", "host"] as const) {
      const forge = fakeForge("github", body, entry);
      forge.set({ public: true });
      const at = container(forge);
      const { exitCode, issue, doc } = await verb(forge, at.dir, {
        PI_ENSEMBLE_HANDOFF_CHANNEL: channel,
      });
      const comment = forge.read().comments[0] ?? "";
      const report = channel === "forge" ? comment : (issue.handoff?.body ?? "");
      const all = JSON.stringify([doc, comment]);
      assert(
        exitCode === 11 && issue.failure?.kind === kind && ![term, inert(term)].some((t) => all.includes(t)),
        `${JSON.stringify(term)} in the ${section}, ${channel}: in no sink (${all.slice(0, 500)})`,
      );
      assert(
        report.includes(rule) && report.includes(section),
        `…and the report names the rule and the section (${report})`,
      );
      at.cleanup();
      forge.cleanup();
    }

// ── A handback's report is judged the same way, and refused text costs the text, not the report.
for (const channel of ["forge", "host"] as const) {
  const forge = fakeForge("github", "x", "falconbase");
  forge.set({ public: true });
  const at = container(forge);
  const r = await scripted(
    forge,
    at,
    {
      ready: async () => ({ kind: "ok" }),
      specify: async () => ({ kind: "red-test-gap", failedRules: ["falconbase has no red test"] }),
    },
    { PI_ENSEMBLE_HANDOFF_CHANNEL: channel },
  );
  const comment = forge.read().comments[0] ?? "";
  const report = channel === "forge" ? comment : (r.issue.handoff?.body ?? "");
  assert(
    r.code === 10 &&
      report.includes("private denylist line 1") &&
      !JSON.stringify([comment, r.issue]).includes("falconbase"),
    `a handback that holds a private term, ${channel}: reported without it (${JSON.stringify([comment, r.issue.handoff, r.issue.failure])})`,
  );
  at.cleanup();
  forge.cleanup();
}

process.exit(failures());
