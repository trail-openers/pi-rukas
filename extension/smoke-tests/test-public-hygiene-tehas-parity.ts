#!/usr/bin/env bun
/**
 * public-hygiene-tehas-parity — a `tehas-forge change merge` is treated EXACTLY
 * like a `gh pr merge` by the public-hygiene scan.
 *
 * The hygiene grammar has no merge verb at all (`GH_PUBLISH_VERBS` in
 * public-hygiene-verbs.ts omits merge by design) and scans no second forge
 * (the boundary note in public-hygiene-publish-shapes.ts: a `glab` publish is
 * not scanned anywhere in this guard). So neither command is a publish: the
 * argv scan records no surface, the raw-shape backstop does not match a merge
 * line, and the guard refuses nothing — including when the merge carries a
 * denylist term in its `--subject`, because the merge SUBJECT check is the
 * driver-side in-process seam (public-hygiene-driver.ts, invoked before/exec
 * by `forge.ts` `prMerge`), not this command grammar.
 *
 * This file is the pin that keeps the tehas backend on that same boundary: if
 * the scan starts seeing `gh pr merge` it must see `tehas-forge change merge`
 * identically, and if it starts seeing one and not the other, this fails.
 * Offline, synthetic terms, a scratch denylist always; no real host or
 * project name appears in this file.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readPublicDenylist, resetDenylistCacheForTests } from "../src/public-denylist.ts";
import {
  inspectCommand,
  resetPublicHygieneRegistrationForTests,
} from "../src/public-hygiene-guard.ts";
import { looksLikePublish } from "../src/public-hygiene-publish-shapes.ts";
import { scanPublishSurfaces } from "../src/public-hygiene-scan.ts";
import { resetVisibilityCacheForTests } from "../src/public-hygiene-visibility.ts";
import type { ExecFn } from "../src/worktree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

/** A synthetic term: it appears only in this file and this scratch denylist. */
const TERM = ["example", "private", "host"].join("-");

const dir = mkdtempSync(path.join(tmpdir(), "hygiene-tehas-parity-"));
const denylistPath = path.join(dir, "denylist");
writeFileSync(denylistPath, `# synthetic list\n${TERM}\n`, "utf8");
const env = { PI_ENSEMBLE_PUBLIC_DENYLIST: denylistPath };

const PUSH = ["pu", "sh"].join("");
const noExec: ExecFn | undefined = undefined;

/** The guard's public entry point, as every other hygiene test drives it. */
async function ask(command: string) {
  resetPublicHygieneRegistrationForTests();
  resetDenylistCacheForTests();
  resetVisibilityCacheForTests();
  return inspectCommand(command, dir, noExec, () => readPublicDenylist(env), {
    pushVerb: PUSH,
    remoteUrl: async () => "https://github.com/example-owner/example-repo.git",
  });
}

/**
 * Each pair is the same merge in the two accepted spellings: bare, with a
 * clean subject, and with a DENYLIST TERM in the subject — the case that
 * proves parity (a subject a merge carries is judged at the driver's in-process
 * seam, never by this command grammar, for either spelling).
 */
const MERGE_PAIRS: readonly [string, string][] = [
  [
    "gh pr merge 17 --squash --delete-branch",
    "tehas-forge change merge 17 --how squash --delete-branch --json --forge 1",
  ],
  [
    `gh pr merge 17 --subject ${TERM}`,
    `tehas-forge change merge 17 --how merge --subject ${TERM} --json --forge 1`,
  ],
  [
    `gh -R o/r pr merge 17 --subject "note ${TERM} here"`,
    `tehas-forge -R o/r change merge 17 --how merge --subject "note ${TERM} here" --json --forge 1`,
  ],
];

await withEnv(env, async () => {
  for (const [gh, tehas] of MERGE_PAIRS) {
    // The raw-text backstop: a merge line matches no publish shape, either CLI.
    assert(!looksLikePublish(gh), `the raw shape ignores a gh merge: ${gh}`);
    assert(!looksLikePublish(tehas), `the raw shape ignores a tehas merge: ${tehas}`);
    // The argv scan: neither records a publish, neither records a text surface
    // — including the term-carrying subject rows.
    const gs = scanPublishSurfaces(gh, dir);
    const ts = scanPublishSurfaces(tehas, dir);
    assert(
      !gs.publishes && !ts.publishes && gs.publishes === ts.publishes,
      `the scan treats the pair alike as no-publish: ${gh} / ${tehas} (got ${gs.publishes}/${ts.publishes})`,
    );
    assert(
      gs.texts.length === 0 && ts.texts.length === 0,
      `…and records no text surface for either (the term in a merge subject is the driver seam's business, not this grammar's): ${tehas}`,
    );
    // The guard: no refusal for either spelling, term or no term.
    const gd = await ask(gh);
    const td = await ask(tehas);
    assert(
      gd === undefined && td === undefined,
      `the guard blocks neither: ${gh} / ${tehas} (got ${gd?.reason?.slice(0, 50)} / ${td?.reason?.slice(0, 50)})`,
    );
  }

  // The parity is with the gh merge specifically, not with every command: the
  // publish forms stay publish-shaped for gh (a term there IS blocked), so a
  // change that silenced the scan wholesale would fail this control.
  const control = await ask(`gh pr comment 3 --body ${TERM}`);
  assert(
    control !== undefined && control.verdict.kind === "denylist",
    `control: the scan still sees a gh PUBLISH with the term (got ${control?.verdict?.kind})`,
  );
  // …and a tehas command that speaks a publish noun/verb is out of the gh
  // tables' reach exactly as glab is — same boundary, same silence.
  const tehasOut = await ask(`tehas-forge change comment 3 --body ${TERM}`);
  assert(tehasOut === undefined, "control: a tehas comment is out of the gh tables, like glab");
});

rmSync(dir, { recursive: true, force: true });
console.log(`\nexit ${exit}`);
process.exit(exit);
