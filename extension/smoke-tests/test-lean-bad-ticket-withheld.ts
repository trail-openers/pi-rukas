#!/usr/bin/env bun
/**
 * A refused ticket or a handback whose words may not be public: the public-hygiene check reads the
 * original, and the report goes out with one sentence in their place, whatever rule found them. Same rig as
 * `test-lean-bad-ticket-public.ts`.
 */
import { inert } from "../src/lean-derive-inert.ts";
import { WITHHELD } from "../src/lean-public-words.ts";
import { publicTextRefusal } from "../src/public-hygiene-text.ts";
import { type ForgeName, container, fakeForge, scripted, verb } from "./lib/lean-fake-forge.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { criterion, spec } from "./lib/lean-bad-ticket-text.ts";

const { assert, failures } = makeAssert();

// ── The check reads the original. Whatever it found, and in however many places, the report is the same.
const said = new Map<string, Set<string>>();
const twice = (term: string): string =>
  spec({ criteria: [criterion({ id: `${term} x` }), criterion({ id: "fine x" }), criterion({ id: `y ${term}` })] });
for (const [entry, term] of [
  ["alice@corp.example", "alice@corp.example"],
  ["$FALCON_KEY", "$FALCON_KEY"],
  ["", "/home/alice/secret"],
] as const)
  for (const [section, body, kind] of [
    ["block", spec({ criteria: [criterion({ id: `${term} x` })] }), undefined],
    ["block", twice(term), undefined],
    ["omission", `pi-spec block omitted: ${term} is long`, "no-spec"],
  ] as const)
    for (const channel of ["forge", "host"] as const) {
      const forge = fakeForge("github", body, entry);
      forge.set({ public: true });
      const at = container(forge);
      const { exitCode, issue, doc } = await verb(forge, at.dir, {
        PI_ENSEMBLE_HANDOFF_CHANNEL: channel,
      });
      const f = forge.read();
      const comment = f.comments[0] ?? "";
      const report = channel === "forge" ? comment : (issue.handoff?.body ?? "");
      const all = JSON.stringify([doc, comment]);
      assert(
        exitCode === 11 && issue.failure?.kind === kind && ![term, inert(term)].some((t) => all.includes(t)),
        `${JSON.stringify(term)} in the ${section}, ${channel}: in no sink (${all.slice(0, 500)})`,
      );
      assert(
        report.includes(`- ${WITHHELD}\n`) && !/line \d|home-path|denylist|fine x/.test(all),
        `…and the report holds the one sentence, no rule, and no neighbour that passed (${report})`,
      );
      const where = `${section}, ${channel}`;
      const seen = said.get(where) ?? new Set();
      seen.add(`${report.replace(/text=[0-9a-f]{64}/, "")} ${JSON.stringify(f.labels)}`);
      said.set(where, seen);
      at.cleanup();
      forge.cleanup();
    }
for (const [where, seen] of said)
  assert(seen.size === 1, `${where}: one report and label for every rule and every count (${seen.size})`);

// ── A handback's report is judged the same way, and refused text costs the text, not the report. Its marker
// says nothing of what was withheld either: a digest is enough to test a guess.
for (const name of ["github", "gitlab"] as ForgeName[])
  for (const channel of ["forge", "host"] as const) {
    const reports = new Set<string>();
    for (const [entry, words] of [
      ["falconbase", "falconbase has no red test"],
      ["", "/home/alice/x has no red test"],
      ["other\neagle", "eagle and eagle have no red test"],
    ] as const) {
      const forge = fakeForge(name, "x", entry);
      forge.set({ public: true });
      const at = container(forge);
      const r = await scripted(
        forge,
        at,
        {
          ready: async () => ({ kind: "ok" }),
          specify: async () => ({ kind: "red-test-gap", failedRules: [words] }),
        },
        { PI_ENSEMBLE_HANDOFF_CHANNEL: channel },
      );
      const comment = forge.read().comments[0] ?? "";
      const report = channel === "forge" ? comment : (r.issue.handoff?.body ?? "");
      const all = JSON.stringify([comment, r.issue]);
      assert(
        r.code === 10 &&
          report.toLowerCase().includes(WITHHELD) &&
          r.issue.failure?.message === WITHHELD &&
          !/falconbase|eagle|alice|line \d|home-path|denylist/.test(all),
        `${name}, a handback that holds ${JSON.stringify(words)}, ${channel}: reported without it or its rule (${all})`,
      );
      reports.add(report);
      at.cleanup();
      forge.cleanup();
    }
    assert(reports.size === 1, `${name}, ${channel}: one handback report, marker included (${reports.size})`);
  }

// ── A list entry that only the inert spelling matches: the adapter finds it, and the report still goes out.
for (const name of ["github", "gitlab"] as ForgeName[]) {
  const forge = fakeForge(name, spec({ criteria: [criterion({ id: "@octocat x" })] }), "＠octocat");
  forge.set({ public: true });
  const at = container(forge);
  const { issue, doc } = await verb(forge, at.dir);
  const comment = forge.read().comments[0] ?? "";
  assert(
    comment.includes(`- ${WITHHELD}\n`) && issue.handoff?.bodyError === undefined && !JSON.stringify(doc).includes("denylist"),
    `${name}, refused by the adapter alone: reported without the words (${comment}, ${String(doc.summary)})`,
  );
  at.cleanup();
  forge.cleanup();
}

// ── Another step was refused by the same check and quotes it. The comment does not.
for (const name of ["github", "gitlab"] as ForgeName[]) {
  const forge = fakeForge(name, "x", "zz1\nzz2\nfalconbase");
  forge.set({ public: true });
  const at = container(forge);
  const r = await scripted(forge, at, {
    ready: async () => ({ kind: "ok" }),
    specify: async () => {
      const said = publicTextRefusal("pull request title", "the falconbase title") ?? "";
      return { kind: "red-test-gap", failedRules: [`the forge could not open the PR: ${said}`] };
    },
  });
  const comment = forge.read().comments[0] ?? "";
  assert(
    comment.includes(`the forge could not open the PR: ${WITHHELD}`) &&
      !/line \d|denylist/.test(JSON.stringify([comment, r.issue])),
    `${name}, a quoted refusal: the rule is in no sink (${comment})`,
  );
  at.cleanup();
  forge.cleanup();
}

process.exit(failures());
