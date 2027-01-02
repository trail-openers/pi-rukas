#!/usr/bin/env bun
/**
 * #1326 — the headless host contract: a host can act on a result without the
 * state file or pi-rukas source.
 *
 *   - the published `cap` vocabulary is unique and sorted
 *   - the --json document carries `schemaVersion` 2 and `buildCommit`
 *   - `buildCommit` resolves from the baked marker, the install checkout, or the release
 *   - NDJSON marks every kind outside the stable subset `unstable: true`
 *
 * Offline: temp directories only, and one `--capabilities` run of the CLI.
 */
import { execFileSync } from "node:child_process";
import { GIT_LOCATION_VARS, scrubGitLocation } from "../src/git-env.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { gitCommit, headOf, mkRepo } from "./lib/headless-contract-git.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readBuildCommit, readBuildVersion, readCheckoutCommit } from "../src/headless/build.ts";
import { buildCapabilities } from "../src/headless/capabilities.ts";
import { FIXED_CAPS, capStep, capVocabulary } from "../src/headless/caps.ts";
import { createHeadlessHost } from "../src/headless/host.ts";
import {
  NDJSON_KINDS,
  NDJSON_STABLE_KINDS,
  NDJSON_STABLE_VERSION,
  validateNdjsonLine,
} from "../src/headless/ndjson.ts";
import { RESULT_SCHEMA_VERSION, resultDocument } from "../src/headless/result.ts";
import { WORK_STEPS } from "../src/workflow-state-schema.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

// The fixture's own git view: isolated config (#1145) and no inherited git
// location variables (#1981). `execFileSync` with no `env` inherits the real
// environ, so a bare `git commit` here would honour an inherited GIT_DIR over
// the `-C` path and write fixture commits into whoever's repository that names.
const GIT_ENV = gitTestEnv();

// ── The cap vocabulary.
{
  const fixed = FIXED_CAPS as readonly string[];
  assert(new Set(fixed).size === fixed.length, "published caps are unique");
  assert(JSON.stringify([...fixed].sort()) === JSON.stringify(fixed), "published caps are sorted");
  const continueCaps = [
    "ambiguous",
    "fork",
    "head-moved",
    "not-found",
    "unresolved",
    "unsafe-head",
  ];
  assert(
    continueCaps.every((c) => fixed.includes(`continue-pr-${c}`)),
    "the six continue-pr caps are published (#1468)",
  );
  const vocab = capVocabulary();
  const verify = vocab.templates.find((t) => t.prefix === "verify-failed:");
  assert(
    JSON.stringify(verify?.values) === JSON.stringify(WORK_STEPS),
    "verify-failed: is a template over every step",
  );
  assert(
    vocab.templates.some((t) => t.prefix === "branch-ahead:" && t.parameter === "count"),
    "branch-ahead: is a template over a count",
  );
  const caps = buildCapabilities();
  assert(
    JSON.stringify(caps.contracts.resultSchema.caps) === JSON.stringify(vocab),
    "--capabilities publishes the cap vocabulary",
  );
  assert(caps.contracts.resultSchema.version === RESULT_SCHEMA_VERSION, "result schema version");
  assert(RESULT_SCHEMA_VERSION === 5, "the result schema version is bumped to 5 (#1560 renamed a cap)");
  assert(capStep("verify-failed:develop") === "develop", "capStep reads a step template");
  assert(capStep("verify-timeout:develop") === "develop", "verify-timeout: is a step template");
  assert(fixed.includes("deadline"), "the cycle-deadline cap is published");
  const rp = fixed.indexOf("repeat-park");
  assert(rp > fixed.indexOf("repeat-finding-seam") && rp < fixed.indexOf("repo-root-residue"), "#1743: the repeat-park refusal is a published cap, sorted where the sort puts it");
  assert(capStep("branch-ahead:3") === undefined, "capStep ignores a count template");
  assert(capStep("fence-violation:develop") === undefined, "capStep ignores a fixed literal");
}

// ── The --json document.
{
  const doc = resultDocument({ exitCode: 0, results: [] }, { commit: null, version: "1.0.0" });
  assert(
    doc.schemaVersion === 5 &&
      doc.buildCommit === null &&
      doc.buildVersion === "1.0.0" &&
      !("error" in doc),
    "the document carries schemaVersion, buildCommit (SHA or null) and buildVersion",
  );
  const withErr = resultDocument(
    { exitCode: 30, results: [], error: { code: "state-diverged", message: "m" } },
    { commit: null, version: "x" },
  );
  assert(withErr.error?.code === "state-diverged", "a runner error is kept");
}

// ── buildCommit.
{
  const tmp = mkdtempSync(path.join(os.tmpdir(), "pi-build-"));
  try {
    const root = path.join(tmp, "install");
    mkdirSync(path.join(root, "extension"), { recursive: true });
    writeFileSync(path.join(root, "extension", "package.json"), '{"version":"9.9.9"}');
    // Inside a git repository that is not the install root itself.
    execFileSync("git", ["init", "-q", tmp], { env: GIT_ENV });
    execFileSync(
      "git",
      [
        "-C",
        tmp,
        "-c",
        "user.email=t@t",
        "-c",
        "user.name=t",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "x",
      ],
      { env: GIT_ENV },
    );
    assert(readBuildCommit(root) === null, "a parent repository's HEAD is not reported");
    assert(readBuildVersion(path.join(root, "extension", "package.json")) === "9.9.9", "version");
    mkdirSync(path.join(root, ".pi"));
    writeFileSync(path.join(root, ".pi", "pi-rukas-commit"), "deadbeef\n");
    assert(readBuildCommit(root) === null, "a marker that is not a 40-hex SHA is ignored");
    const sha = "0123456789abcdef0123456789abcdef01234567";
    writeFileSync(path.join(root, ".pi", "pi-rukas-commit"), `${sha}\n`);
    assert(readBuildCommit(root) === sha, "the baked marker wins");
    const head = execFileSync("git", ["-C", tmp, "rev-parse", "HEAD"], {
      encoding: "utf8",
      env: GIT_ENV,
    }).trim();
    assert(readBuildCommit(tmp) === head, "an install root that is a checkout reports its HEAD");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  const out = execFileSync(
    process.execPath,
    [path.resolve(import.meta.dirname, "../src/headless/cli.ts"), "--capabilities"],
    {
      encoding: "utf8",
      // The capabilities child reports THIS checkout, so it keeps the ambient
      // `process.env` that the checkout probe reads — hence `scrubGitLocation`
      // on the ambient copy rather than `gitTestEnv()`, which would also hide
      // the host's gitconfig. The location scrub is the point: the child's
      // probe must answer for this checkout alone (#1981).
      env: scrubGitLocation({ ...process.env }),
    },
  );
  const caps = JSON.parse(out) as { commit: string | null; schemaVersion: number };
  assert(
    caps.commit === readBuildCommit(),
    `--capabilities reports this checkout's commit (${caps.commit})`,
  );
}

// ── The image path: the Dockerfile's own bake step, fed the build arg the
// publish workflow passes, writes a marker readBuildCommit accepts.
{
  const repoRoot = path.resolve(import.meta.dirname, "..", "..");
  const docker = readFileSync(path.join(repoRoot, ".devcontainer", "Dockerfile"), "utf8");
  const workflow = readFileSync(
    path.join(repoRoot, ".github", "workflows", "publish-image.yml"),
    "utf8",
  );
  assert(
    /build-args: \|\s*\n\s*GITHUB_SHA=\$\{\{ needs\.gate\.outputs\.sha \}\}/.test(workflow),
    "publish-image.yml passes the gated commit as GITHUB_SHA",
  );
  // Under workflow_run, github.sha is main's tip when the run starts, not
  // the commit CI checked — the gate must take workflow_run.head_sha.
  assert(
    /RUN_SHA: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/.test(workflow) &&
      /sha="\$\{RUN_SHA:-\$GITHUB_SHA\}"/.test(workflow),
    "publish-image.yml's gate resolves the commit from workflow_run.head_sha",
  );
  const lines = docker.split("\n");
  const argAt = lines.findIndex((l) => /^ARG GITHUB_SHA\b/.test(l));
  const runAt = lines.findIndex((l) => l.startsWith("RUN") && l.includes("GITHUB_SHA"));
  assert(
    argAt >= 0 && runAt > argAt,
    "the Dockerfile declares ARG GITHUB_SHA before the bake step",
  );
  let body = "";
  for (let i = runAt; i < lines.length; i++) {
    const l = lines[i] as string;
    // Docker joins a `\`-continued line to the next with no newline.
    body += l.replace(/\\$/, "");
    if (!l.endsWith("\\")) break;
  }
  body = body.replace(/^RUN /, "");
  const bake = (sha: string): string | null => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "pi-bake-"));
    try {
      execFileSync("bash", ["-c", body], {
        env: { ...process.env, GITHUB_SHA: sha, PI_ENSEMBLE_DIR: dir },
      });
      return readBuildCommit(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const sha = "89abcdef0123456789abcdef0123456789abcdef";
  assert(bake(sha) === sha, "the image bake step writes a commit the build reports");
  assert(bake("") === null, "no build arg bakes nothing");
  assert(bake("v1.2.3") === null, "a non-SHA build arg bakes nothing");
}

// ── readCheckoutCommit answers for the root it was given, nothing else.
{
  const tmp = mkdtempSync(path.join(os.tmpdir(), "pi-checkout-"));
  try {
    // A checkout reached through an absolute symlink still reports its HEAD:
    // the path the caller holds is not the path git prints, and a naive
    // compare misreads it as "inside some other repository".
    const repo = mkRepo(path.join(tmp, "real", "install"));
    const link = path.join(tmp, "link");
    symlinkSync(path.join(tmp, "real", "install"), link, "junction");
    assert(
      readCheckoutCommit(link) === headOf(repo),
      "a checkout reached through an absolute symlink reports its HEAD",
    );

    // A root that is a symlink into a DIFFERENT repository's subdirectory is
    // not that repository's top level, and reports null.
    const other = mkRepo(path.join(tmp, "other"));
    mkdirSync(path.join(other, "sub"), { recursive: true });
    const sub = path.join(tmp, "sub-link");
    symlinkSync(path.join(other, "sub"), sub, "junction");
    assert(readCheckoutCommit(sub) === null, "a symlink to another repo's subdirectory is null");

    // The git environment must not redirect the probe: with GIT_DIR /
    // GIT_WORK_TREE pointing at another repository, the answer is still the
    // root's own HEAD (or null), never that repository's.
    const decoy = mkRepo(path.join(tmp, "decoy"));
    const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE };
    process.env.GIT_DIR = path.join(decoy, ".git");
    process.env.GIT_WORK_TREE = decoy;
    try {
      assert(
        readCheckoutCommit(repo) === headOf(repo),
        "GIT_DIR/GIT_WORK_TREE in the env do not redirect the checkout probe",
      );
      assert(
        readCheckoutCommit(sub) === null,
        "GIT_DIR/GIT_WORK_TREE cannot make a non-checkout report the decoy's HEAD",
      );
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }

    // The rest of the redirect surface: an alternate object database answers
    // `rev-parse HEAD` for a repository the probe was never pointed at, and
    // GIT_CEILING_DIRECTORIES changes where git decides the repository ends.
    // A harness that ran pi-rukas inside a git hook inherits all of these.
    const savedAll: Record<string, string | undefined> = {};
    for (const name of [
      ...GIT_LOCATION_VARS,
      "GIT_CEILING_DIRECTORIES",
      "GIT_CONFIG_GLOBAL",
      "GIT_CONFIG_SYSTEM",
    ]) {
      savedAll[name] = process.env[name];
    }
    try {
      process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = path.join(decoy, ".git", "objects");
      process.env.GIT_OBJECT_DIRECTORY = path.join(repo, ".git", "objects");
      process.env.GIT_CEILING_DIRECTORIES = path.dirname(repo);
      process.env.GIT_CONFIG_GLOBAL = path.join(decoy, "gitconfig");
      process.env.GIT_CONFIG_SYSTEM = path.join(decoy, "gitconfig");
      process.env.GIT_INDEX_FILE = path.join(decoy, ".git", "index");
      process.env.GIT_NAMESPACE = "nope";
      process.env.GIT_COMMON_DIR = path.join(decoy, ".git");
      assert(
        readCheckoutCommit(repo) === headOf(repo),
        "the full git redirect surface (ODB, ceiling, config, index, namespace) does not move the probe off its root",
      );
      assert(
        readCheckoutCommit(sub) === null,
        "the full git redirect surface cannot make a non-checkout report some other HEAD",
      );
    } finally {
      for (const [k, v] of Object.entries(savedAll)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ── NDJSON stable subset.
{
  assert(NDJSON_STABLE_VERSION === 1, "the stable subset has its own version");
  assert(
    NDJSON_STABLE_KINDS.every((k) => NDJSON_KINDS.includes(k)),
    "every stable kind is an NDJSON kind",
  );
  const lines: string[] = [];
  const host = createHeadlessHost(7, (l) => lines.push(l));
  host.emit({ kind: "step-started", step: "plan", at: 1 }, 0);
  host.emit({ kind: "lens-approved", at: 2 }, 1);
  host.sendUserMessage("hi");
  const [stable, internal, log] = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
  assert(stable?.unstable === undefined, "a stable kind is not marked");
  assert(internal?.unstable === true, "a kind outside the subset is marked unstable");
  assert(log?.unstable === undefined, "a log line is stable");
  assert(
    [stable, internal, log].every((l) => validateNdjsonLine(l).length === 0),
    "every marked line validates",
  );
  const now = new Date().toISOString();
  assert(
    validateNdjsonLine({ v: 1, kind: "log", at: now, unstable: true }).length > 0,
    "a stable kind marked unstable is rejected",
  );
}

process.exit(exit);
