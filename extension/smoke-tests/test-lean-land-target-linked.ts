#!/usr/bin/env bun
/**
 * lean/land — a root document that is a link: the file it leads to is held too.
 */
import { rmSync } from "node:fs";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots, git } from "./lib/lean-review-fixtures.ts";
import { type Forge, land } from "./lib/lean-land-target-rig.ts";

const { assert, failures } = makeAssert();

// ── a root document that is a link: the file it leads to is held too ────────
for (const forge of ["github", "gitlab"] as Forge[])
  for (const [name, link, to, file, lands] of [
    ["the linked file", "AGENTS.md", "docs/rules.md", "docs/rules.md", false],
    ["a ./ spelling, another case", "CLAUDE.md", "./docs/rules.md", "docs/Rules.md", false],
    ["a file beside it", "AGENTS.md", "docs/rules.md", "docs/other.md", true],
    ["a link out of the repository", "AGENTS.md", "../rules.md", "rules.md", true],
  ] as [string, string, string, string, boolean][]) {
    const got = await land(forge, { base: { "docs/rules.md": "r\n" }, change: { [file]: "changed\n" }, link: [link, to] });
    assert(
      got.f.merged === lands && (lands || /a person merges a change to docs\/rules/i.test(got.why)),
      `${forge}, linked rules, ${name}: ${lands ? "lands" : "held"} (${got.why})`,
    );
  }

{
  const got = await land("github", { link: ["AGENTS.md", "docs/rules.md"] }, (rig) => {
    rig.handlers.ci = async () => {
      const oid = git(rig.repoRoot, "rev-parse", `${rig.baseSha}:AGENTS.md`);
      rmSync(`${rig.repoRoot}/.git/objects/${oid.slice(0, 2)}/${oid.slice(2)}`);
      return { kind: "green", reason: "scripted" };
    };
  });
  assert(!got.f.merged && /root documents.*could not be read/.test(got.why), `a link that cannot be read refuses (${got.why})`);
}

cleanupRigs();
cleanupRoots();
process.exit(failures());
