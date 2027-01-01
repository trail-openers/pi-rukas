#!/usr/bin/env bun
/** Private home-path scrubbing at the /plan body-assembly seam. */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parsePiSpec } from "../src/lean/spec.ts";
import { assembleFinalBody } from "../src/plan-driver-final-body.ts";
import { piSpecFromDraft } from "../src/plan-pi-spec.ts";
import { planPublicTextHasHomePath, scrubPlanPublicText } from "../src/public-hygiene-normalise.ts";
import { withEnv } from "./lib/env-scope.ts";

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "plan-home-path-"));
const home = path.join(root, "home", "example-person");
const repo = path.join(root, "work", "example-repo");
const common = path.join(root, "git", "common");
const realHome = path.join(root, "real-home");
const realRepo = path.join(root, "real-repo");
const realCommon = path.join(root, "real-common");
const realpath = (dir: string) =>
  dir === home ? realHome : dir === repo ? realRepo : dir === common ? realCommon : dir;
const opts = { repoRoot: repo, gitCommonDir: common, homeDir: home, realpath };
let failures = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    failures += 1;
    console.error(`✗ ${message}`);
  }
}

try {
  const absolute = scrubPlanPublicText(
    `home ${home}/notes repo ${repo}/src common ${common}/cache`,
    opts,
  );
  assert(
    absolute.text === "home <home>/notes repo <repo>/src common <git common dir>/cache",
    "absolute home, repository and git-common paths use their plan placeholders",
  );
  assert(!absolute.text.includes("~"), "the plan fold never emits a tilde home spelling");

  const real = scrubPlanPublicText(
    `home ${realHome}/notes repo ${realRepo}/src common ${realCommon}/cache`,
    opts,
  );
  assert(
    real.text === "home <home>/notes repo <repo>/src common <git common dir>/cache",
    "realpath spellings are folded with the literal spellings",
  );

  const dashedHome = home.replace(/^\//, "").replace(/\//g, "-");
  const indexName = `${dashedHome}-.git-pi-plan-base`;
  const dashed = scrubPlanPublicText(`index ${indexName}; sibling ${dashedHome}-old`, opts);
  assert(
    dashed.text.includes("index <home>") && !dashed.text.includes(indexName),
    "a plan-base code-index name is scrubbed as a dashed home-derived token",
  );
  assert(
    dashed.text.includes(`${dashedHome}-old`),
    "a dashed near-miss sibling is not rewritten by the boundary matcher",
  );
  assert(
    planPublicTextHasHomePath(dashed.text, opts),
    "the residual check still sees a home spelling left in a near-miss sibling",
  );
  const realDashedHome = realHome.replace(/^\//, "").replace(/\//g, "-");
  const realDashed = scrubPlanPublicText(`index ${realDashedHome}-.git-pi-plan-base`, opts);
  assert(
    realDashed.text === "index <home>" && !realDashed.residual,
    "the dashed realpath spelling is folded as well as the literal one",
  );
  const flanked = scrubPlanPublicText(
    `(${dashedHome}) ${dashedHome}_x x${dashedHome} ${dashedHome}-old`,
    opts,
  );
  assert(
    flanked.text.includes("(<home>)") &&
      flanked.text.includes(`${dashedHome}_x`) &&
      flanked.text.includes(`x${dashedHome}`) &&
      flanked.text.includes(`${dashedHome}-old`),
    "dashed matching uses both flanks and leaves near-miss siblings alone",
  );

  const outsideDashedRepo = repo.replace(/^\//, "").replace(/\//g, "-");
  const cleanDashedRepo = scrubPlanPublicText(`index ${outsideDashedRepo}`, opts);
  assert(
    cleanDashedRepo.text === `index ${outsideDashedRepo}` && !cleanDashedRepo.residual,
    "a dashed repository spelling outside the home is not rewritten as a home-derived name",
  );

  const nestedIndex = `${dashedHome}-projects-example-.git-pi-plan-base`;
  const nested = scrubPlanPublicText(`index ${nestedIndex}`, { homeDir: home, realpath });
  assert(
    nested.text === "index <home>" && !nested.residual,
    "a plan-base index with a repository path between home and the base suffix is scrubbed",
  );

  const nestedRepo = path.join(home, "repo");
  const nestedDashedRepo = nestedRepo.replace(/^\//, "").replace(/\//g, "-");
  const nestedRepoScrub = scrubPlanPublicText(
    `index ${nestedDashedRepo}-.git-pi-plan-base`,
    { ...opts, repoRoot: nestedRepo },
  );
  assert(
    nestedRepoScrub.text === "index <repo>" && !nestedRepoScrub.residual,
    "a home-derived repository index name folds to the repository placeholder",
  );

  const marker = `<!-- pi-rukas:provenance v1 run=${home} -->`;
  const marked = scrubPlanPublicText(`body ${home}/notes\n${marker}`, opts);
  assert(
    marked.text.includes(marker) && marked.residual,
    "provenance marker bytes are not rewritten and a residual marker path refuses",
  );

  const noteMarker = `<!-- pi-rukas:note repo=${repo} common=${common} -->`;
  const noted = scrubPlanPublicText(noteMarker, opts);
  assert(
    !noted.text.includes(repo) &&
      !noted.text.includes(common) &&
      noted.text.includes("<repo>") &&
      noted.text.includes("<git common dir>"),
    "non-provenance markers are scrubbed rather than used as a path leak",
  );

  await withEnv({ PI_ENSEMBLE_PUBLIC_HYGIENE: "0" }, async () => {
    const hatch = scrubPlanPublicText(`${home}/notes`, opts);
    assert(
      hatch.text === "<home>/notes" && !hatch.residual,
      "the /plan scrub runs even when the /work hygiene hatch is off",
    );
  });

  const rawTitle = `title ${home}`;
  const rawBody = [
    "## Context & motivation",
    "",
    `Descriptor: inspect ${home}/notes`,
    "",
    "## Technical context",
    "",
    `- reference ${repo}/src/a.ts`,
    "",
    "## Acceptance criteria",
    "",
    "- the scrub is covered",
  ].join("\n");
  const expectedSpec = piSpecFromDraft({
    type: "feature",
    title: scrubPlanPublicText(rawTitle, opts).text,
    body: scrubPlanPublicText(rawBody, opts).text,
  });
  const assembled = assembleFinalBody({
    body: rawBody,
    residual: [],
    openPoints: [],
    baseFallback: undefined,
    images: [],
    provenance: undefined,
    duplicate: { risk: undefined, sourceIssue: undefined },
    piSpec: { type: "feature", title: rawTitle },
    template: undefined,
    original: undefined,
    title: rawTitle,
    labels: [],
    ...opts,
  });
  assert(
    typeof assembled === "object" && !("refused" in assembled),
    "assembly returns scrubbed bytes",
  );
  if (typeof assembled === "object" && !("refused" in assembled)) {
    assert(
      assembled.title === "title <home>" && !assembled.body.includes(home),
      "the title and every body section, including Technical context, are scrubbed",
    );
    const parsed = parsePiSpec(assembled.body);
    const embedded = expectedSpec;
    assert(
      parsed.ok &&
        parsed.spec.problem.includes("<home>") &&
        embedded !== undefined &&
        JSON.stringify(parsed.spec) === JSON.stringify(embedded),
      "the fenced pi-spec block still parses to the embedded scrubbed spec",
    );
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

process.exit(failures === 0 ? 0 : 1);
