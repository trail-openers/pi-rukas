#!/usr/bin/env bun
/** Kept-spec recovery must not turn a scrubbed title into another plan's identity. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Forge } from "../src/forge.ts";
import { setPlanForge } from "../src/plan-filing.ts";
import { fileKeptSpec } from "../src/plan-kept-filing.ts";
import { placePiSpecSection } from "../src/plan-pi-spec.ts";
import { keptSpecDir, writeKeptSpec } from "../src/plan-kept-spec.ts";
import { classifyPlanType, planTitle } from "../src/plan-types.ts";
import { scrubPlanPublicText } from "../src/public-hygiene-normalise.ts";
import { assert, exit } from "./merge-guard-helpers.ts";

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "plan-public-text-kept-"));
const home = path.join(process.env.TMPDIR ?? tmpdir(), `h-${process.pid}`);
const repo = path.join(root, "repo");
const common = path.join(root, "git-common");
for (const dir of [home, repo, common]) mkdirSync(dir, { recursive: true });
const hygiene = { repoRoot: repo, gitCommonDir: common, homeDir: home, realpath: (d: string) => d };
const descriptor = `fix ${home}/retry`;
const type = classifyPlanType(descriptor, "chore");
const rawTitle = planTitle(descriptor, type);
const cleanTitle = planTitle(scrubPlanPublicText(descriptor, hygiene).text, type);
const input = { descriptor, type: "chore" as const, dryRun: false };
const created: { title: string; body: string }[] = [];
const forge = {
  issueCreate: (title: string, body: string) => {
    created.push({ title, body });
    return Promise.resolve({ url: "https://github.com/test/test/issues/1", number: 1 });
  },
} as unknown as Forge;
setPlanForge(() => Promise.resolve(forge));
const timings = () => [];

try {
  assert(rawTitle !== cleanTitle, "the fixture has distinct raw and scrubbed titles");

  const otherRepo = path.join(root, "other-repo");
  mkdirSync(otherRepo, { recursive: true });
  const other = await writeKeptSpec(otherRepo, cleanTitle, "OTHER PLAN BYTES", "other");
  assert(other !== undefined, "the other plan's kept fixture exists");
  const alias = await fileKeptSpec(input, otherRepo, timings, undefined, {
    ...hygiene,
    repoRoot: otherRepo,
  });
  assert(alias === undefined && created.length === 0, "a scrubbed title cannot claim another plan's kept spec");
  assert(existsSync(other), "the other plan's kept bytes remain untouched");

  const markerRepo = path.join(root, "marker-repo");
  mkdirSync(markerRepo, { recursive: true });
  const kept = await writeKeptSpec(markerRepo, rawTitle, `body ${home}/notes`, "raw");
  assert(kept !== undefined, "the raw kept fixture exists");
  const filed = await fileKeptSpec(input, markerRepo, timings, undefined, {
    ...hygiene,
    repoRoot: markerRepo,
  });
  assert(filed?.filed === true, "the exact raw kept spec is recovered");
  assert(created.at(-1)?.title === scrubPlanPublicText(rawTitle, hygiene).text, "the filed title is scrubbed");
  assert(!created.at(-1)?.body.includes(home), "the filed body is scrubbed");
  const claims = readdirSync(keptSpecDir(markerRepo)).filter(
    (name) => name.startsWith("claim-") && name.endsWith(".json"),
  );
  assert(claims.length === 0, "the in-flight marker uses the same title as the filed create");

  const failureRepo = path.join(root, "failure-repo");
  mkdirSync(failureRepo, { recursive: true });
  const failedKept = await writeKeptSpec(failureRepo, rawTitle, `body ${home}/notes`, "failure");
  assert(failedKept !== undefined, "the failed-create kept fixture exists");
  const failingForge = {
    issueCreate: (title: string, body: string) => {
      created.push({ title, body });
      return Promise.reject(new Error("create refused"));
    },
  } as unknown as Forge;
  setPlanForge(() => Promise.resolve(failingForge));
  const failed = await fileKeptSpec(input, failureRepo, timings, undefined, {
    ...hygiene,
    repoRoot: failureRepo,
  });
  const survivors = readdirSync(keptSpecDir(failureRepo)).filter(
    (name) => !name.startsWith("claim-") && name.endsWith(".json"),
  );
  assert(
    failed?.filed === false && survivors.length === 1,
    "a failed kept-spec retry leaves one recoverable artifact, not duplicate kept files",
  );
  const survivorPath = path.join(keptSpecDir(failureRepo), survivors[0] ?? "");
  assert(
    failed?.filingFailure?.keptSpecFile === survivorPath &&
      (failed.filingFailure.detail ?? "").includes(survivorPath),
    "the failure report names the surviving scrubbed artifact",
  );
  assert(
    survivors.every((name) => {
      const keptFile = JSON.parse(
        readFileSync(path.join(keptSpecDir(failureRepo), name), "utf8"),
      ) as { spec: string };
      return !keptFile.spec.includes(home);
    }),
    "the recoverable artifact carries the scrubbed body",
  );
  setPlanForge(() => Promise.resolve(forge));

  const contractRepo = path.join(root, "contract-repo");
  mkdirSync(contractRepo, { recursive: true });
  const rawSpec = placePiSpecSection(
    `## Context & motivation\n\nDescriptor: fix ${home}/retry\n\n## Acceptance criteria\n\n- check the retry`,
    "chore",
    rawTitle,
  ).body;
  const contractKept = await writeKeptSpec(contractRepo, rawTitle, rawSpec, "contract");
  assert(contractKept !== undefined, "the contract kept fixture exists");
  created.length = 0;
  const changedContract = await fileKeptSpec(input, contractRepo, timings, undefined, {
    ...hygiene,
    repoRoot: contractRepo,
  });
  assert(
    changedContract === undefined && created.length === 0 && existsSync(contractKept),
    "a scrub that would change the placed pi-spec contract is not filed",
  );
} finally {
  setPlanForge(null);
  rmSync(root, { recursive: true, force: true });
}

process.exit(exit);
