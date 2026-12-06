#!/usr/bin/env bun
/**
 * What a project command run by lean can see (#2676, #2800): every lean seat that runs text the repository
 * or the caller wrote is driven here with FAKE forge credentials in the driver's environment — tokens, the
 * two forge config roots, an SSH agent socket, a home holding git and forge credential files, and git config
 * injected through the environment. Each seat's command writes what it can see to a file; none of it may
 * hold the fake secret, while PATH, TMPDIR and a toolchain cache under the real home survive, and git works
 * on the repository itself. No real credential is read or set anywhere in this file.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { commandLeg } from "../src/lean-direct-command.ts";
import { proveFinding } from "../src/lean-direct-proof-review-checks.ts";
import { runHookProvisioning } from "../src/lean-project-provision.ts";
import { ciDeps } from "../src/lean/ci-deps.ts";
import { tierFailure } from "../src/lean/ci-tier.ts";
import { defaultConfig } from "../src/lean/config.ts";
import { runFreezeCheck } from "../src/lean/freeze-check.ts";
import { assertRunnerCanRunTests } from "../src/lean/specify-preflight.ts";
import { runTestFile } from "../src/lean/specify-proof.ts";
import { ensureSpecifyWorktreeWithProvision } from "../src/lean/specify-tree.ts";
import { assertBaseHealthy } from "../src/lean/specify.ts";
import { probeTierAtBase } from "../src/lean/verify-baseline.ts";
import { runProjectSuite } from "../src/lean/verify-roster-command.ts";
import { runEditedBaseVersions } from "../src/lean/verify-roster-edited.ts";
import { canaryFailure, runTier } from "../src/lean/verify-steps.ts";
import { tierRunStream } from "../src/lean/verify-tier-rerun.ts";
import { judgeRepairSubmission } from "../src/oracle-repair-judge.ts";
import { LoopBudget, runFrozen } from "../src/oracle-repair-prove.ts";
import { resetToolchainCanaryCache } from "../src/work-driver-toolchain-canary.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { ISSUE, cleanupUnprepared, unpreparedRig } from "./lib/lean-unprepared-rig.ts";

const { assert, failures } = makeAssert();
const SECRET = "FAKESECRET";
const root = mkdtempSync(path.join(tmpdir(), "lean-project-env-"));
const dumps = path.join(root, "dumps");
const realHome = path.join(root, "home");
const pathMark = path.join(root, "path-mark");
const tmpMark = path.join(root, "tmp-mark");
for (const d of [dumps, pathMark, tmpMark, path.join(realHome, ".cache", "faketool")])
  mkdirSync(d, { recursive: true });
const put = (file: string, text: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
// The operator's home as a project command could find it: git and forge credentials, and a warm cache.
put(path.join(realHome, ".cache", "faketool", "marker"), "CACHE-OK\n");
put(path.join(realHome, ".git-credentials"), `https://x:${SECRET}-store@forge.invalid\n`);
put(path.join(realHome, ".netrc"), `machine forge.invalid login x password ${SECRET}-netrc\n`);
put(
  path.join(realHome, ".gitconfig"),
  `[user]\n\tname = Fake Operator\n\temail = fake@example.invalid\n[credential]\n\thelper = "!echo password=${SECRET}-helper"\n`,
);
put(
  path.join(realHome, ".config", "gh", "hosts.yml"),
  `forge.invalid:\n  oauth_token: ${SECRET}-gh-hosts\n`,
);
put(path.join(realHome, ".config", "glab-cli", "config.yml"), `token: ${SECRET}-glab\n`);

// Helpers a git inside a project command could ask: the system's, one reached by includeIf, and the clone's.
const answer = (tag: string): string =>
  `!f() { echo username=u; echo password=${SECRET}-${tag}; }; f`;
const helper = (tag: string): string => `[credential]\n\thelper = "${answer(tag)}"\n`;
const sysConfig = path.join(root, "gitconfig-system");
put(path.join(root, "gitconfig-included"), helper("included"));
put(
  sysConfig,
  `${helper("system")}[includeIf "gitdir:/"]\n\tpath = ${path.join(root, "gitconfig-included")}\n`,
);

/** What every seat's command runs: it records what it can see, and exits 0. */
const dump = path.join(root, "dump.sh");
put(
  dump,
  [
    "#!/bin/sh",
    `out=${JSON.stringify(dumps)}/"$1".txt`,
    "{ env; echo ---credential",
    // A git credential helper asked as a push would ask it: none may answer with the operator's secret.
    "  printf 'protocol=https\\nhost=forge.invalid\\n\\n' | git credential fill 2>&1",
    '  cat "$HOME/.git-credentials" "$HOME/.netrc" 2>/dev/null',
    '  cat "${GH_CONFIG_DIR:-$HOME/.config/gh}/hosts.yml" "${GLAB_CONFIG_DIR:-$HOME/.config/glab-cli}/config.yml" 2>/dev/null',
    '  ls -a "$GH_CONFIG_DIR" "$GLAB_CONFIG_DIR" 2>/dev/null',
    "  git status --porcelain >/dev/null 2>&1 && echo GIT-STATUS-OK",
    "  git log -1 --format=%H >/dev/null 2>&1 && echo GIT-LOG-OK",
    '  echo "IDENT=$(git config user.name)"',
    '  t=$(mktemp -d) && git -C "$t" init -q && git -C "$t" commit -q --allow-empty -m x && echo GIT-COMMIT-OK',
    '  cat "${XDG_CACHE_HOME:-$HOME/.cache}/faketool/marker" 2>/dev/null',
    '} > "$out" 2>&1',
    "exit 0",
    "",
  ].join("\n"),
);
chmodSync(dump, 0o755);

/** The fake login the driver holds while a seat runs. */
const FAKE: Record<string, string> = {
  HOME: realHome,
  TMPDIR: tmpMark,
  PATH: `${pathMark}:${process.env.PATH ?? ""}`,
  GH_TOKEN: `${SECRET}-1`,
  GITHUB_TOKEN: `${SECRET}-2`,
  GITLAB_TOKEN: `${SECRET}-3`,
  GH_ENTERPRISE_TOKEN: `${SECRET}-4`,
  GITLAB_ACCESS_TOKEN: `${SECRET}-5`,
  GITHUB_ENTERPRISE_TOKEN: `${SECRET}-6`,
  GH_CONFIG_DIR: path.join(realHome, ".config", "gh"),
  GLAB_CONFIG_DIR: path.join(realHome, ".config", "glab-cli"),
  SSH_AUTH_SOCK: path.join(root, `${SECRET}-agent.sock`),
  GIT_ASKPASS: `/bin/echo-${SECRET}`,
  OAUTH_TOKEN: `${SECRET}-7`,
  CI_JOB_TOKEN: `${SECRET}-8`,
  GIT_CONFIG_SYSTEM: sysConfig,
  // The parent's own global config, named outright: a host (or a test runner) may point git's global
  // config away from HOME, and the identity is read where git reads it.
  GIT_CONFIG_GLOBAL: path.join(realHome, ".gitconfig"),
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "http.extraheader",
  GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${SECRET}-header`,
};
async function withFakeLogin<T>(run: () => Promise<T>): Promise<T> {
  const before = Object.fromEntries(Object.keys(FAKE).map((k) => [k, process.env[k]]));
  Object.assign(process.env, FAKE);
  try {
    return await run();
  } finally {
    for (const [k, v] of Object.entries(before))
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
}

/** A repository of its own, built with an explicit git env so the fake login never reaches the fixture. */
const fixtureGit = (cwd: string, ...args: string[]): string => {
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: root,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
  };
  const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
};
const wt = path.join(root, "repo");
mkdirSync(wt);
fixtureGit(wt, "init", "-q", "-b", "main");
put(path.join(wt, "t", "a.check.sh"), `sh ${dump} "$DUMP_TAG"\n`);
put(path.join(wt, "t", "perfile.check.sh"), `sh ${dump} perfile\n`);
put(path.join(wt, "t", "direct.check.sh"), `sh ${dump} direct\n`);
put(path.join(wt, "t", "oracle.check.sh"), `sh ${dump} oracle\n`);
put(path.join(wt, "t", "edited.check.sh"), `sh ${dump} edited\n`);
put(path.join(wt, "t", "judge.check.sh"), "exit 0\n");
put(path.join(root, "roster-base-hook.sh"), `sh ${dump} roster-base\n`);
// The pinned compiler the toolchain canary asks: it records what it sees, then rejects the canary's error.
put(
  path.join(wt, "node_modules", "typescript", "bin", "tsc"),
  `require("node:child_process").spawnSync("sh", [${JSON.stringify(dump)}, "canary"]);\nconsole.log("error TS2322: canary");\nprocess.exit(2);\n`,
);
put(path.join(wt, "t", "proof.sh"), `sh ${dump} proof\necho "AssertionError: red"\nexit 1\n`);
// Each run of the hook records on its own: lean runs it when it makes the tree and when it provisions it.
put(path.join(wt, ".pi", "worktree-setup"), `sh ${dump} "setup-$$"\n`);
fixtureGit(wt, "add", "-A");
fixtureGit(wt, "commit", "-q", "-m", "base");
const baseSha = fixtureGit(wt, "rev-parse", "HEAD");
fixtureGit(wt, "config", "credential.helper", answer("clone"));
const exec = (cmd: string, o?: Parameters<typeof execp>[1]) => execp(cmd, o ?? {});

/**
 * Every rule for one seat's record. A proof check runs in the stricter `proofCheckEnv`: a throwaway TMPDIR
 * and home removed after the run, and no global git identity, so it is not asked to commit.
 */
function judge(tag: string, opts: { strict?: boolean } = {}): void {
  const file = path.join(dumps, `${tag}.txt`);
  if (!existsSync(file)) {
    assert(false, `${tag}: the command ran and recorded what it saw`);
    return;
  }
  const seen = readFileSync(file, "utf8");
  const secrets = seen.split("\n").filter((l) => l.includes(SECRET));
  assert(
    secrets.length === 0,
    `${tag}: sees no fake credential (${secrets.join(" | ").slice(0, 400)})`,
  );
  const env = (name: string): string | undefined =>
    seen
      .split("\n")
      .find((l) => l.startsWith(`${name}=`))
      ?.slice(name.length + 1);
  assert(env("SSH_AUTH_SOCK") === undefined, `${tag}: no SSH agent`);
  assert((env("PATH") ?? "").split(":").includes(pathMark), `${tag}: PATH survives`);
  assert(
    opts.strict === true ? (env("TMPDIR") ?? "") !== "" : env("TMPDIR") === tmpMark,
    `${tag}: TMPDIR survives (${env("TMPDIR")})`,
  );
  assert(env("HOME") !== realHome, `${tag}: HOME is not the home that holds credentials`);
  for (const name of ["GH_CONFIG_DIR", "GLAB_CONFIG_DIR"]) {
    const dir = env(name);
    assert(
      dir !== undefined && dir !== FAKE[name] && (opts.strict === true || existsSync(dir)),
      `${tag}: ${name} is an empty directory of its own (${dir})`,
    );
  }
  assert(seen.includes("CACHE-OK"), `${tag}: a toolchain cache under the real home is found`);
  assert(seen.includes("GIT-STATUS-OK"), `${tag}: git status works`);
  assert(seen.includes("GIT-LOG-OK"), `${tag}: git log works`);
  if (opts.strict !== true) {
    assert(seen.includes("IDENT=Fake Operator"), `${tag}: the parent's git identity is carried`);
    assert(
      seen.includes("GIT-COMMIT-OK"),
      `${tag}: git commits in a repository of the command's own`,
    );
  }
}

// ── the project's verify tiers, its base re-run and its freeze check ───────────────────────────────
await withFakeLogin(() => runTier("full", `sh ${dump} tier`, wt, exec, 60_000));
judge("tier");
await withFakeLogin(() => tierRunStream(exec, `sh ${dump} rerun`, wt, 60_000));
judge("rerun");
await withFakeLogin(() => runFreezeCheck(`sh ${dump} freeze`, wt, exec, 60_000));
judge("freeze");

// ── the per-file runner, the runner preflight and the roster ───────────────────────────────────────
await withFakeLogin(() =>
  runTestFile(exec, { wt, template: "sh {file}", file: "t/perfile.check.sh" }),
);
judge("perfile");
await withFakeLogin(() =>
  assertRunnerCanRunTests(exec, {
    wt,
    template: `sh ${dump} preflight {file}`,
  }),
);
judge("preflight");
await withFakeLogin(() =>
  runProjectSuite(exec, {
    cwd: wt,
    bin: "sh",
    args: [dump, "roster"],
    report: "report.xml",
    timeoutMs: 60_000,
    reportCwd: wt,
  }),
);
judge("roster");

// ── the project's worktree-setup hook, run when lean makes its own worktree ────────────────────────
await withFakeLogin(() =>
  ensureSpecifyWorktreeWithProvision(exec, {
    repoRoot: wt,
    issue: 7,
    fromRef: baseSha,
    branch: "lean/issue-7-env",
  }),
);
const setups = readdirSync(dumps).filter((f) => f.startsWith("setup-"));
assert(
  setups.length >= 2,
  `the hook ran when the tree was made and when it was provisioned (${setups.length})`,
);
for (const f of setups) judge(f.replace(/\.txt$/, ""));

// ── ci's full tier, the oracle repair's bounded runner, the toolchain canary, the roster base's hook ──
await withFakeLogin(() => tierFailure(ciDeps(), `sh ${dump} ci`, wt, 60_000));
judge("ci");
const budget = new LoopBudget(60_000);
await withFakeLogin(() =>
  runFrozen(exec, { wt, template: "sh {file}", file: "t/oracle.check.sh" }, budget),
);
budget.dispose();
judge("oracle");
await withFakeLogin(() =>
  canaryFailure(["node node_modules/typescript/bin/tsc --noEmit"], wt, exec),
);
judge("canary");
const baseTree = path.join(root, "roster-base");
mkdirSync(baseTree);
fixtureGit(baseTree, "init", "-q");
fixtureGit(baseTree, "commit", "-q", "--allow-empty", "-m", "base");
await withFakeLogin(() =>
  runHookProvisioning(exec, wt, baseTree, path.join(root, "roster-base-hook.sh")),
);
judge("roster-base");

// ── the direct gate's command leg and a proof review check ─────────────────────────────────────────
await withFakeLogin(() =>
  commandLeg({
    criteria: [
      {
        id: "c1",
        text: "runs",
        verify: "command",
        command: "t/direct.check.sh",
      },
    ],
    template: "sh {file}",
    wt,
    baseSha,
    exec,
    left: () => 60_000,
    bounded: () => 30_000,
  }),
);
judge("direct");

// ── the base probe of a tier, the base health check and its canary, an edited test's base version, and
// the oracle repair's judge: each seat runs the project's text with the fake login in the driver's env ──
await withFakeLogin(() =>
  probeTierAtBase({
    repoRoot: wt,
    baseSha,
    issue: 7,
    cmd: `sh ${dump} baseline`,
    timeoutMs: 60_000,
    exec,
    frozen: {},
  }),
);
judge("baseline");
resetToolchainCanaryCache();
rmSync(path.join(dumps, "canary.txt"), { force: true });
await withFakeLogin(() =>
  assertBaseHealthy(exec, wt, {
    ...defaultConfig(),
    verify: {
      ...defaultConfig().verify,
      fast: `echo node node_modules/typescript/bin/tsc >/dev/null; sh ${dump} fast`,
    },
  }),
);
judge("canary");
judge("fast");
await withFakeLogin(() =>
  runEditedBaseVersions({
    exec,
    repoRoot: wt,
    wt,
    baseSha,
    template: "sh {file}",
    timeoutMs: 60_000,
    edited: ["t/edited.check.sh"],
  }),
);
judge("edited");
const judgeBase = path.join(root, "judge-base");
fixtureGit(root, "clone", "-q", wt, judgeBase);
await withFakeLogin(() =>
  judgeRepairSubmission({
    exec,
    baseTree: judgeBase,
    template: "sh {file}",
    baseRef: baseSha,
    named: ["t/judge.check.sh"],
    replacements: [
      {
        path: "t/judge.check.sh",
        bytes: Buffer.from(`sh ${dump} judge\nexit 0\n`),
        frozenHash: createHash("sha256").update("exit 0\n").digest("hex"),
      },
    ],
  }).catch((err: unknown) => err),
);
judge("judge");
await withFakeLogin(() =>
  proveFinding(wt, {
    severity: "HIGH",
    check: "t/proof.sh",
    command: "sh t/proof.sh",
    claim: "red",
  }),
);
judge("proof", { strict: true });

// ── a caller's commands, end to end through the real verb in a repository with no pi-rukas file ────
// The rig is made inside the window so its own fake forge leads a PATH that still carries the mark.
const { PATH: _path, ...login } = FAKE;
// The caller's start check asks the shell whether its program exists; a `sh` first on PATH records what
// that shell was given, then runs the real one.
const probeBin = path.join(root, "probe-bin");
put(
  path.join(probeBin, "sh"),
  `#!/bin/sh\ncase "$2" in *"command -v"*) /bin/sh ${dump} caller-probe ;; esac\nexec /bin/sh "$@"\n`,
);
chmodSync(path.join(probeBin, "sh"), 0o755);
const drove = await withFakeLogin(async () => {
  process.env.PATH = `${probeBin}:${process.env.PATH ?? ""}`;
  const rig = await unpreparedRig({
    files: {
      "t/one.check.sh": "exit 0\n",
      "t/suite.sh": `sh ${dump} caller-roster\nprintf '<testsuite><testcase name="a"/></testsuite>' > "$1"\n`,
    },
  });
  return rig.verb(
    [
      String(ISSUE),
      ...["--verify-full", `sh ${dump} caller-full`],
      ...["--verify-test", "sh {file}"],
      ...["--verify-roster", "sh t/suite.sh {report}"],
      ...["--test-dir", "t", "--test-glob", "*.check.sh"],
    ],
    login,
  );
});
assert(
  drove.walk.includes("direct:delivered"),
  `the caller's run reached its gate (${drove.code} ${drove.walk} ${JSON.stringify(drove.run?.steps?.find((s) => s.state === "direct")?.outcome).slice(0, 1200)})`,
);
judge("caller-full");
judge("caller-probe");
judge("caller-roster");

cleanupUnprepared();
try {
  rmSync(root, { recursive: true, force: true });
} catch (err) {
  console.log(`left ${root}: ${(err as Error).message}`);
}
if (failures() > 0) {
  console.log("FAIL test-lean-project-env-sites");
  process.exit(1);
}
console.log("PASS test-lean-project-env-sites");
