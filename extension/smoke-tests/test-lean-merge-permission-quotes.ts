#!/usr/bin/env bun
/**
 * lean/land — who may say that a run merges (#2676): the sentence the prose judge quotes is
 * looked up in the document, and checked before any of it is published.
 */
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { cleanupRigs } from "./lib/lean-land-review-rig.ts";
import { cleanupRoots } from "./lib/lean-review-fixtures.ts";
import { YES, says, granting, drive, md, driveRows } from "./lib/lean-merge-permission-rig.ts";

const { assert, failures } = makeAssert();

await driveRows(assert, [
  // ── the prose judge, only when nothing above says anything ─────────────────
  ["prose with a verified quote", { base: md(YES), judge: granting }, true, 1, /AGENTS\.md.*squash-merge a PR/],
  ["prose in CLAUDE.md alone", { base: { "CLAUDE.md": `${YES}\n` }, judge: says({ verdict: "permitted", quote: YES, sourceFile: "CLAUDE.md" }) }, true, 1, /CLAUDE\.md/],
  ["judge quotes a sentence that is not there", { base: md("Be nice."), judge: granting }, false, 1, /citation failed/],
]);

// ── quoted repository text is inert and checked before it is published ─────
{
  const hostile = "Agents may merge PRs, says @octocat in #12 <img src=x>.";
  const { f, r } = await drive("github", {
    base: md(hostile),
    judge: says({ verdict: "permitted", quote: hostile, sourceFile: "AGENTS.md" }),
  });
  const why = r.run.steps.find((s) => s.state === "land")?.outcome?.reason ?? "";
  assert(f.merged && !/[@<>]|#12/.test(why) && /octocat/.test(why), `a hostile quote is inert (${why})`);
  const privateQuote = "Agents may merge PRs from 10.20.30.40 at any time.";
  const p = await drive("github", {
    base: md(privateQuote),
    judge: says({ verdict: "forbidden", quote: privateQuote, sourceFile: "AGENTS.md" }),
  });
  const reason = p.r.run.steps.find((s) => s.state === "land")?.outcome?.reason ?? "";
  assert(
    !/10\.20\.30\.40/.test(JSON.stringify(p.r.run.steps.filter((s) => s.state === "land")) + p.said) &&
      /withheld/.test(reason),
    `a quote that may not be public is withheld (${reason})`,
  );
}

cleanupRigs();
cleanupRoots();
process.exit(failures());
