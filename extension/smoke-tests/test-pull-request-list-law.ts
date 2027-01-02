#!/usr/bin/env bun
/**
 * Every place in `src` that lists pull requests, or takes one row out of several beside them, stands here.
 *
 * Each place picks its row by `lean/own-pr.ts`, or gives the reason why it does not. A new place, or one more in a file that stands here, is red: look at how
 * it picks its row, then give it its line. Comments do not count. A helper that names no pull request and
 * takes the first of whatever it is handed is not seen.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();

/** A file, how often it names a list of pull requests, how often it takes one row, and why that is right. */
const PLACES: [file: string, lists: number, picks: number, why: string][] = [
  ["forge-commands-pr.ts", 7, 0, "builds the commands"],
  ["forge-list.ts", 1, 0, "maps the reply, every row of it"],
  ["forge-mapping-tehas.ts", 0, 1, "splits a version"],
  ["forge-mapping.ts", 0, 6, "splits an owner, and reads a URL"],
  ["forge-read-execute.ts", 1, 0, "hands the whole list to a reader"],
  ["forge-tehas-commands.ts", 2, 0, "builds the command"],
  ["forge-tehas.ts", 8, 0, "the adapter of tehas-forge, every row"],
  ["forge-types.ts", 2, 0, "the adapter's type"],
  ["forge.ts", 6, 0, "the adapter of gh and glab, every row"],
  ["lean/continue-pr.ts", 2, 0, "picks by ownPr"],
  ["lean/own-pr.ts", 0, 1, "the rule"],
  ["lean/publish-create.ts", 1, 0, "picks by ownPr"],
  ["lean/publish-deps.ts", 1, 2, "the forge's type, and two reads of git's words"],
  ["lean/publish-republish.ts", 3, 2, "lists for publish; the rows are those of fromHere"],
  ["lean/publish.ts", 2, 0, "picks by ownPr"],
  ["lens-budget-key.ts", 0, 1, "a local branch's name"],
  ["lens-review-residuals.ts", 3, 0, "picks by ownPr"],
  ["merge-command-gh-pair.ts", 1, 4, "words of a command"],
  ["merge-command-words.ts", 2, 0, "words of a command"],
  ["public-hygiene-verbs.ts", 1, 1, "scans gh API paths; argv.find reads a command word"],
];

const LISTS =
  /\b(?:prList|prListRaw|prListCmd|openPrBodyListCmd|changeListCmd|listOpenPrs|mapPrListReply|mapTehasIssuePrList)\b|\b(?:pr|mr|change)"?,? "?list\b|\/(?:pulls|merge_requests)(?=[?"`]|$)/gm;
const ABOUT = /NormalizedPullRequest|headRefName|head_branch|source_branch|sourceBranch/;
const PICKS = /\[0\]|\.at\(0\)|\.shift\(\)|\.find\(|(?:const|let) \[\s*\w+\s*\]\s*=(?!=)/g;

/** `lists/picks` of one source text; picks count only where pull requests are spoken of. */
function counted(source: string): string {
  const text = source.replace(/^\s*(\/?\*|\/\/).*$/gm, "");
  const lists = text.match(LISTS)?.length ?? 0;
  const picks = lists > 0 || ABOUT.test(text) ? (text.match(PICKS)?.length ?? 0) : 0;
  return `${String(lists)}/${String(picks)}`;
}

// ── the look itself finds each way to list and to pick.
for (const [text, want] of [
  ["const rows = await f.prList({ sourceBranch: b });\nconst first = rows[0];", "1/1"],
  ["const { prList } = forge;", "1/0"],
  ["run(`gh pr list --head ${b}`)", "1/0"],
  ['exec("glab", { argv: ["mr", "list"] })', "1/0"],
  ["run(`gh api repos/o/r/pulls?head=${b}`)", "1/0"],
  ["const [first] = rows as NormalizedPullRequest[];", "0/1"],
  ["rows.find((r) => r.headRefName === b)", "0/1"],
  ["// prList\n * prList", "0/0"],
  ["const first = words[0];", "0/0"],
] as [string, string][])
  assert(counted(text) === want, `${JSON.stringify(text)} counts ${want} (${counted(text)})`);

const src = path.join(import.meta.dirname, "..", "src");
const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));
const found = new Map(
  files
    .map((f) => [f, counted(readFileSync(path.join(src, f), "utf8"))] as [string, string])
    .filter(([, n]) => n !== "0/0"),
);
const listed = new Map(PLACES.map(([f, lists, picks]) => [f, `${String(lists)}/${String(picks)}`]));
const wrong = [...new Set([...found.keys(), ...listed.keys()])]
  .filter((f) => found.get(f) !== listed.get(f))
  .map((f) => `${f}: ${found.get(f) ?? "none"} there, ${listed.get(f) ?? "none"} here`);
assert(files.length > 300, `the whole source is read (${String(files.length)} files)`);
assert(
  wrong.length === 0,
  `each place that lists or picks a pull request stands here (${wrong.join("; ")})`,
);

// ── a file whose reason is the rule uses the rule.
for (const [file, , , why] of PLACES.filter(([, , , w]) => /ownPr|fromHere/.test(w)))
  assert(
    /\b(ownPr|fromHere)\(/.test(readFileSync(path.join(src, file), "utf8")),
    `${file} calls the rule it names (${why})`,
  );

process.exit(failures());
