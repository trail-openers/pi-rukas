#!/usr/bin/env bun
/** /plan public-text hygiene: paths and home-derived index names never reach a filing. */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parsePiSpec } from "../src/lean/spec.ts";
import { assembleFinalBody } from "../src/plan-driver-final-body.ts";
import { piSpecFromDraft } from "../src/plan-pi-spec.ts";
import { preparePlanText, validateFinalSpec } from "../src/plan-validate.ts";
import { hasPlanHomePath, scrubPlanPublicText } from "../src/public-hygiene-normalise.ts";

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "plan-hygiene-"));
const home = path.join(root, "home", "dev");
const realHome = path.join(root, "real", "dev");
const repo = path.join(home, "projects", "repo");
const common = path.join(repo, ".git");
const baseRepo = path.join(home, "base", "repo");
const realRepo = path.join(realHome, "projects", "repo");
for (const dir of [home, realHome, repo, common, baseRepo, realRepo])
  mkdirSync(dir, { recursive: true });
const hygiene = {
  repoRoot: repo,
  repoRoots: [repo, baseRepo],
  gitCommonDir: common,
  homeDir: home,
  realpath: (dir: string) => (dir === home ? realHome : dir === repo ? realRepo : dir),
};
let exit = 0;
function assert(condition: boolean, message: string): void {
  if (condition) console.log(`✓ ${message}`);
  else {
    console.error(`✗ ${message}`);
    exit = 1;
  }
}

const absolute = scrubPlanPublicText(
  `home ${home}/notes; repo ${repo}/src; common ${common}/cache`,
  hygiene,
);
assert(
  absolute.text === "home <home>/notes; repo <repo>/src; common <git common dir>/cache",
  "literal home, repository and git-common-dir paths use their placeholders",
);
assert(!absolute.text.includes("~"), "the plan scrub never emits ~");

const real = scrubPlanPublicText(`real ${realHome}/notes`, hygiene);
assert(real.text === "real <home>/notes", "the realpath spelling of home is scrubbed");
assert(
  scrubPlanPublicText(`real repo ${realRepo}/src`, hygiene).text === "real repo <repo>/src",
  "a realpath repository spelling is folded before its home spelling",
);

const dashedRepo = `${home.replace(/^\/+/, "").replaceAll("/", "-")}-projects-repo`;
const dashed = scrubPlanPublicText(`index ${dashedRepo}; sibling ${dashedRepo}-sibling`, hygiene);
assert(
  dashed.text === `index <repo>; sibling ${dashedRepo}-sibling`,
  "a dashed plan-base index name folds but its near-miss sibling does not",
);
assert(hasPlanHomePath(dashedRepo, hygiene), "the residual check sees a dashed home-derived name");
const dashedBase = `${baseRepo.replace(/^\/+/, "").replaceAll("/", "-")}`;
assert(
  scrubPlanPublicText(`plan-base ${dashedBase}`, hygiene).text === "plan-base <repo>",
  "the plan-base checkout's dashed index name is scrubbed too",
);

const prepared = preparePlanText(`fix ${home}/notes`, `see ${home}/notes`, hygiene);
assert(
  !prepared.refused &&
    prepared.title === "fix <home>/notes" &&
    prepared.body === "see <home>/notes",
  "the shared filing preparation scrubs title and body",
);
const refused = preparePlanText("clean", `see ${home}/notes`, {
  ...hygiene,
  labels: [`label ${home}/notes`],
});
assert(refused.refused, "a home spelling in a label refuses instead of being rewritten");
assert(
  preparePlanText("clean", "body", { ...hygiene, original: { text: `${home}/notes` } }).refused,
  "a hash-bound original request is refused rather than rewritten",
);
assert(
  preparePlanText("clean", `\`\`\`pi-original v1 id=req-x sha256=y\n${home}/notes\n\`\`\``, hygiene)
    .refused,
  "a fenced original request is refused rather than corrupted",
);
const validation = validateFinalSpec("clean", `see ${home}/notes`, undefined, undefined, hygiene);
assert(
  !validation.ok && validation.reason === "home-path-in-public-text",
  "the residual validator has its own refusal reason",
);
assert(
  !(validation.problems.join(" ") + (validation as { detail?: string }).detail ?? "").includes(
    home,
  ),
  "the refusal detail does not quote the path",
);

const assembled = assembleFinalBody({
  body: `## Context & motivation\n\nDescriptor: inspect ${home}/notes\n\n## Acceptance criteria\n\n- handle ${home}/notes`,
  residual: [],
  openPoints: [],
  baseFallback: undefined,
  images: [],
  provenance: undefined,
  duplicate: { risk: undefined, sourceIssue: undefined },
  piSpec: { type: "feature", title: `fix ${home}/notes` },
  template: undefined,
  original: undefined,
  title: `fix ${home}/notes`,
  labels: [],
  hygiene,
});
assert(
  typeof assembled === "object" && "body" in assembled && "title" in assembled,
  "the assembly returns the scrubbed title and body together",
);
if (typeof assembled === "object" && "body" in assembled && "title" in assembled) {
  assert(
    !assembled.body.includes(home) && !assembled.title.includes(home),
    "the assembled title and every body section are scrubbed",
  );
  const parsed = parsePiSpec(assembled.body);
  assert(
    parsed.ok && parsed.spec.problem.includes("<home>"),
    "the fenced pi-spec block still parses after the scrub",
  );
  const source = preparePlanText(
    `fix ${home}/notes`,
    `## Context & motivation\n\nDescriptor: inspect ${home}/notes\n\n## Acceptance criteria\n\n- handle ${home}/notes`,
    hygiene,
  );
  const expected = piSpecFromDraft({ type: "feature", body: source.body, title: source.title });
  assert(
    parsed.ok && JSON.stringify(parsed.spec) === JSON.stringify(expected),
    "the scrubbed fenced spec deep-equals the spec embedded from the scrubbed draft",
  );
}

const outsideRepo = path.join(root, "outside", "repo");
mkdirSync(outsideRepo, { recursive: true });
const outsideProvenance = assembleFinalBody({
  body: "body",
  residual: [],
  openPoints: [],
  baseFallback: undefined,
  images: [],
  provenance: { line: `run ${outsideRepo}`, marker: { run: "ok" } },
  duplicate: { risk: undefined, sourceIssue: undefined },
  piSpec: { type: "chore", title: "clean" },
  template: undefined,
  original: undefined,
  title: "clean",
  labels: [],
  hygiene: { ...hygiene, repoRoot: outsideRepo, repoRoots: [outsideRepo] },
});
assert(
  typeof outsideProvenance === "object" && "homePathRefused" in outsideProvenance,
  "a visible provenance path refuses instead of corrupting the provenance contract",
);

rmSync(root, { recursive: true, force: true });
process.exit(exit);
