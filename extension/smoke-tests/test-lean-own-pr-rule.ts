#!/usr/bin/env bun
/**
 * lean/own-pr: one rule says which open pull request is the run's own, and no other lean file has a second one.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { mapPrListReply } from "../src/forge-list.ts";
import { mapTehasPr } from "../src/forge-mapping-tehas.ts";
import { prListCmd } from "../src/forge-commands.ts";
import type { NormalizedPullRequest } from "../src/forge-types.ts";
import { ownPr } from "../src/lean/own-pr.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { fakePr } from "./lib/lean-publish-forge.ts";

const { assert, failures } = makeAssert();
const B = "lean/issue-7";
const row = (number: number, over = {}) => ({ ...fakePr(number, `u/${String(number)}`, B), ...over });
const picked = (rows: ReturnType<typeof row>[], base?: string): string => {
  try {
    return String(ownPr(rows, B, base)?.number);
  } catch (err) {
    return (err as Error).message;
  }
};

for (const [name, got, want] of [
  ["the run's own", picked([row(1)]), "1"],
  ["behind a newer one from another repository", picked([row(2, { crossRepository: true }), row(1)]), "1"],
  ["only one from another repository", picked([row(2, { crossRepository: true })]), "undefined"],
  ["another branch", picked([row(2, { headRefName: `${B}1` })]), "undefined"],
  ["another base than the one given", picked([row(2, { baseRefName: "x" }), row(1)], "main"), "1"],
  ["another base, and none was given", picked([row(2, { baseRefName: "x" })]), "2"],
  [
    "a repository that was not said",
    picked([row(2, { crossRepository: undefined })]),
    "the forge did not say which repository PR #2 is from",
  ],
] as [string, string, string][])
  assert(got === want, `${name}: ${got}`);

// ── each forge's own words for it.
const gh = { number: 1, state: "OPEN", headRefName: B };
const gl = { iid: 1, state: "opened", source_branch: B, source_project_id: 9 };
const tehas = { number: 1, state: "open", head_branch: B };
for (const [name, said, want] of [
  ["gh, yes", mapPrListReply("github", JSON.stringify([{ ...gh, isCrossRepository: true }]))[0], true],
  ["gh, no", mapPrListReply("github", JSON.stringify([{ ...gh, isCrossRepository: false }]))[0], false],
  ["gh, not said", mapPrListReply("github", JSON.stringify([gh]))[0], undefined],
  ["glab, yes", mapPrListReply("gitlab", JSON.stringify([{ ...gl, target_project_id: 8 }]))[0], true],
  ["glab, no", mapPrListReply("gitlab", JSON.stringify([{ ...gl, target_project_id: 9 }]))[0], false],
  ["glab, not said", mapPrListReply("gitlab", JSON.stringify([gl]))[0], undefined],
  ["tehas-forge, yes", mapTehasPr({ ...tehas, from_fork: true }, "t"), true],
  ["tehas-forge, not said", mapTehasPr(tehas, "t"), undefined],
] as [string, { crossRepository?: boolean } | undefined, boolean | undefined][])
  assert(said !== undefined && said.crossRepository === want, `${name}: ${String(said?.crossRepository)}`);
assert(
  /--json \S*\bisCrossRepository\b/.test(prListCmd("github", { state: "open", sourceBranch: B })),
  "the gh list asks for the repository",
);

// ── the rule over each transport's own list: ours behind another one, another one alone, and one not said.
const lists: [string, (from: boolean | undefined, n: number) => NormalizedPullRequest][] = [
  [
    "gh",
    (from, n) =>
      mapPrListReply("github", JSON.stringify([{ ...gh, number: n, isCrossRepository: from }]))[0] as NormalizedPullRequest,
  ],
  [
    "glab",
    (from, n) =>
      mapPrListReply(
        "gitlab",
        JSON.stringify([{ ...gl, iid: n, target_project_id: from === undefined ? undefined : from ? 8 : 9 }]),
      )[0] as NormalizedPullRequest,
  ],
  ["tehas-forge", (from, n) => mapTehasPr({ ...tehas, number: n, from_fork: from }, "t")],
];
for (const [name, one] of lists) {
  const said = [
    picked([one(true, 2), one(false, 1)]),
    picked([one(true, 2)]),
    picked([one(undefined, 2)]),
  ];
  assert(
    said.join("; ") === "1; undefined; the forge did not say which repository PR #2 is from",
    `${name}: ours is taken, another one passed over, one not said refused (${said.join("; ")})`,
  );
}

// ── the one place: no lean source compares a head branch, or lists by one without this rule.
const src = path.join(import.meta.dirname, "..", "src");
const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) =>
  /^lean(\/|-).*\.ts$/.test(f),
);
const second = files.filter((f) => {
  const text = readFileSync(path.join(src, f), "utf8").replace(/^\s*(\*|\/\/).*$/gm, "");
  const compares = /\bheadRefName\b/.test(text);
  const lists = /\bsourceBranch\b/.test(text) && !/\b(ownPr|fromHere|listOpenPrs)\(/.test(text);
  return f !== "lean/own-pr.ts" && (compares || lists);
});
assert(files.length > 100 && second.length === 0, `no second rule in lean (${second.join(", ")})`);

process.exit(failures());
