#!/usr/bin/env bun
/**
 * What a refused ticket's own words can do in the bot's comment, the host's body and `failure.message`:
 * nothing. They are judged by the public-hygiene check as written, and only then shown as inert text, and
 * none of them is ever read as a marker. Same rig as `test-lean-bad-ticket.ts`; the forge answers "public".
 * What the check withholds is `test-lean-bad-ticket-withheld.ts`.
 */
import { ISSUE, type ForgeName, container, fakeForge, verb } from "./lib/lean-fake-forge.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { digest, criterion, spec } from "./lib/lean-bad-ticket-text.ts";

const { assert, failures } = makeAssert();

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

process.exit(failures());
