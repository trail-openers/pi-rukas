#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
/**
 * The project command environment's rules (#2676, #2800), one assertion per rule on a stated base env
 * holding only FAKE credentials. The seats are driven in `test-lean-project-env-sites.ts` and kept on this
 * env by `test-lean-project-env-guard.ts`.
 */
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
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { FORGE_TOKEN_VARS } from "../src/child-forge-env.ts";
import { execp } from "../src/exec.ts";
import { gitResets, projectCommandEnv, toolchainHomeEnv } from "../src/lean-project-env.ts";
import { verifyChildEnv } from "../src/work-driver-verify-cmd.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const root = mkdtempSync(path.join(tmpdir(), "lean-project-env-rules-"));
const home = path.join(root, "home");
mkdirSync(home);
writeFileSync(
  path.join(home, ".gitconfig"),
  "[user]\n\tname = Fake Operator\n\temail = fake@example.invalid\n[init]\n\tdefaultBranch = trunk\n" +
    "[safe]\n\tdirectory = /srv/one\n\tdirectory = /srv/two\n" +
    '[credential]\n\thelper = "!echo password=FAKESECRET"\n',
);
writeFileSync(path.join(home, ".git-credentials"), "https://x:FAKESECRET@forge.invalid\n");
const base: NodeJS.ProcessEnv = {
  PATH: "/usr/bin:/bin",
  HOME: home,
  TMPDIR: "/var/tmp/kept",
  LANG: "C.UTF-8",
  HTTPS_PROXY: "http://proxy.invalid:3128",
  CARGO_HOME: "/opt/cargo",
  PI_ENSEMBLE_HANDOFF_CHANNEL: "host",
  PI_RUKAS_BASELINE_HEAD_SHA: "stale-head",
  GITHUB_ENTERPRISE_TOKEN: "FAKESECRET",
  GH_CONFIG_DIR: path.join(home, ".config", "gh"),
  GLAB_CONFIG_DIR: path.join(home, ".config", "glab-cli"),
  XDG_CONFIG_HOME: path.join(home, ".config"),
  SSH_AUTH_SOCK: "/tmp/agent.sock",
  SSH_AGENT_PID: "1",
  GIT_ASKPASS: "/bin/askpass",
  SSH_ASKPASS: "/bin/askpass",
  GIT_SSH: "/bin/ssh-wrapper",
  GIT_CONFIG_PARAMETERS: "'http.extraheader'='FAKESECRET'",
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "http.extraheader",
  GIT_CONFIG_VALUE_0: "FAKESECRET",
  GIT_CONFIG_GLOBAL: path.join(home, ".gitconfig"),
  GIT_SSH_COMMAND: "ssh -i /home/x/.ssh/id",
  OAUTH_TOKEN: "FAKESECRET",
  CI_JOB_TOKEN: "FAKESECRET",
  ...Object.fromEntries(FORGE_TOKEN_VARS.map((n) => [n, "FAKESECRET"])),
};
const env = projectCommandEnv(base);

// ── what is gone ───────────────────────────────────────────────────────────────────────────────────
for (const name of [...FORGE_TOKEN_VARS, "GITHUB_ENTERPRISE_TOKEN", "OAUTH_TOKEN", "CI_JOB_TOKEN"])
  assert(env[name] === undefined, `the forge token ${name} is gone`);
for (const name of ["SSH_AUTH_SOCK", "SSH_AGENT_PID", "GIT_ASKPASS", "SSH_ASKPASS", "GIT_SSH"])
  assert(env[name] === undefined, `${name} is gone: no agent and no askpass`);
assert(
  env.GIT_CONFIG_PARAMETERS === undefined,
  "git config injected through GIT_CONFIG_PARAMETERS is gone",
);
assert(env.GIT_CONFIG_NOSYSTEM === "1", "the system git config is not read");
const injected = Object.entries(env).filter(
  ([k]) =>
    k.startsWith("GIT_CONFIG_") && k !== "GIT_CONFIG_GLOBAL" && k !== "GIT_CONFIG_NOSYSTEM",
);
assert(
  JSON.stringify(Object.fromEntries(injected)) ===
    JSON.stringify({
      GIT_CONFIG_COUNT: "4",
      GIT_CONFIG_KEY_0: "credential.helper",
      GIT_CONFIG_VALUE_0: "",
      GIT_CONFIG_KEY_1: "http.extraheader",
      GIT_CONFIG_VALUE_1: "",
      GIT_CONFIG_KEY_2: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_2: "",
      GIT_CONFIG_KEY_3: "http.https://gitlab.com/.extraheader",
      GIT_CONFIG_VALUE_3: "",
    }),
  `the injected config is replaced by the resets (${JSON.stringify(injected)})`,
);
// ── enterprise hosts the environment names get URL-scoped header resets too ──────────────────
{
  const ent = projectCommandEnv({
    ...base,
    GH_HOST: "ghe.example.invalid",
    GITHUB_SERVER_URL: "https://ghe.example.invalid/",
    GITLAB_HOST: "gitlab.example.invalid",
    GITLAB_URL: "https://gitlab.example.invalid/api",
  });
  const entKeys = Object.entries(ent)
    .filter(([k]) => /^GIT_CONFIG_KEY_\d+$/.test(k))
    .map(([, v]) => v as string);
  for (const key of [
    "http.https://ghe.example.invalid/.extraheader",
    "http.http://ghe.example.invalid/.extraheader",
    "http.https://gitlab.example.invalid/.extraheader",
    "http.http://gitlab.example.invalid/.extraheader",
  ])
    assert(entKeys.includes(key), `a reset is injected for the configured host's ${key}`);
  assert(
    ent.GIT_CONFIG_COUNT === String(entKeys.length) && entKeys.length === new Set(entKeys).size,
    `the count matches the pairs and one host named twice (GH_HOST and GITHUB_SERVER_URL, GITLAB_HOST and GITLAB_URL) injects each reset once (${String(ent.GIT_CONFIG_COUNT)})`,
  );
  assert(
    JSON.stringify(gitResets(base)) === JSON.stringify(gitResets({ ...base, GH_HOST: "" })),
    "an empty host variable adds nothing",
  );
}

assert(env.PI_ENSEMBLE_HANDOFF_CHANNEL === undefined, "a driver knob is gone, as before");
assert(
  env.PI_RUKAS_BASELINE_HEAD_SHA === undefined,
  "the baseline head context is not inherited by a project command",
);
assert(
  !Object.values(env).some((v) => v?.includes("FAKESECRET")),
  "no value carries the fake secret",
);

// ── what is redirected ─────────────────────────────────────────────────────────────────────────────
const own = env.HOME ?? "";
assert(own !== "" && own !== home && existsSync(own), `HOME is a directory of lean's own (${own})`);
assert(!existsSync(path.join(own, ".git-credentials")), "that home holds no git credentials");
for (const name of ["GH_CONFIG_DIR", "GLAB_CONFIG_DIR"]) {
  const dir = env[name] ?? "";
  assert(
    dir !== base[name] && existsSync(dir) && readdirSync(dir).length === 0,
    `${name} is an empty directory (${dir})`,
  );
}
assert(env.XDG_CONFIG_HOME === path.join(own, ".config"), "XDG_CONFIG_HOME follows the new home");
assert(
  env.GIT_CONFIG_GLOBAL === path.join(own, ".gitconfig"),
  "git's global config is the new home's",
);
const gitconfig = readFileSync(path.join(own, ".gitconfig"), "utf8");
assert(
  /name = Fake Operator/.test(gitconfig) &&
    /email = fake@example\.invalid/.test(gitconfig) &&
    /defaultBranch = trunk/i.test(gitconfig),
  `the identity and default branch are carried (${gitconfig.replace(/\n/g, " ")})`,
);
assert(!/credential|helper/i.test(gitconfig), "no credential helper is carried");
assert(!/safe|directory/i.test(gitconfig), "no safe.directory is carried");
assert(
  env.GIT_SSH_COMMAND === "false",
  "git over SSH is refused, since ssh reads keys from the account",
);
assert(env.GIT_TERMINAL_PROMPT === "0", "git never prompts");

// ── what survives ──────────────────────────────────────────────────────────────────────────────────
for (const name of ["PATH", "TMPDIR", "LANG", "HTTPS_PROXY", "CARGO_HOME"])
  assert(env[name] === base[name], `${name} survives as it was`);
assert(
  env.XDG_CACHE_HOME === path.join(home, ".cache"),
  "an unset cache root points at the real home's",
);
assert(env.npm_config_cache === path.join(home, ".npm"), "npm's cache points at the real home's");
assert(
  env.RUSTUP_HOME === path.join(home, ".rustup"),
  "rustup's toolchains point at the real home's",
);
assert(
  env.PYTHONUSERBASE === path.join(home, ".local"),
  "user site-packages point at the real home's",
);
assert(env.PYENV_ROOT === path.join(home, ".pyenv"), "a version manager's shims find their root");
const TABLE: Record<string, string> = {
  XDG_CACHE_HOME: ".cache",
  XDG_DATA_HOME: ".local/share",
  PYTHONUSERBASE: ".local",
  npm_config_cache: ".npm",
  BUN_INSTALL_CACHE_DIR: ".bun/install/cache",
  CARGO_HOME: ".cargo",
  RUSTUP_HOME: ".rustup",
  GOPATH: "go",
  GRADLE_USER_HOME: ".gradle",
  PYENV_ROOT: ".pyenv",
  RBENV_ROOT: ".rbenv",
  ASDF_DATA_DIR: ".asdf",
  VOLTA_HOME: ".volta",
  NVM_DIR: ".nvm",
};
const mapped = toolchainHomeEnv({ HOME: "/h" });
assert(
  JSON.stringify(mapped) ===
    JSON.stringify(
      Object.fromEntries(Object.entries(TABLE).map(([k, v]) => [k, path.join("/h", v)])),
    ),
  `every toolchain location maps where the tool would look (${JSON.stringify(mapped)})`,
);
assert(
  toolchainHomeEnv({ PATH: "/bin" }).XDG_CACHE_HOME === undefined,
  "with no home, no toolchain location is invented",
);

// ── a helper or header from the system config, an includeIf or the clone never answers ──────────────
const secretHeaders: string[] = [];
const server = createServer((req, res) => {
  const said = JSON.stringify(req.headers);
  if (said.includes("FAKESECRET")) secretHeaders.push(said);
  res.writeHead(401, { "WWW-Authenticate": 'Basic realm="x"' });
  res.end();
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const port = (server.address() as { port: number }).port;
const sysFile = path.join(root, "system.gitconfig");
const included = path.join(root, "included.gitconfig");
writeFileSync(included, '[http]\n\textraheader = "X-Included: FAKESECRET"\n');
writeFileSync(
  sysFile,
  '[credential]\n\thelper = "!echo password=FAKESECRET-system #"\n' +
    '[http]\n\textraheader = "X-System: FAKESECRET"\n' +
    `[includeIf "gitdir:/"]\n\tpath = ${included}\n`,
);
const clone = path.join(root, "clone");
const cloneEnv = { ...base, GIT_CONFIG_SYSTEM: sysFile };
await execp("git", {
  argv: ["init", "-q", clone],
  env: { PATH: base.PATH, HOME: root },
});
for (const [k, v] of [
  ["credential.helper", "!echo password=FAKESECRET-clone #"],
  ["http.extraheader", "X-Clone: FAKESECRET"],
])
  await execp("git", {
    argv: ["-C", clone, "config", k, v],
    env: { PATH: base.PATH, HOME: root },
  });
// The clone's own config is read from the process's directory (`gitResets`), as lean runs from its repository.
process.chdir(clone);
const asked = await execp("git", {
  argv: ["-C", clone, "ls-remote", `http://x@127.0.0.1:${String(port)}/r.git`],
  env: projectCommandEnv(cloneEnv),
}).catch((err: { stderr?: string }) => ({ stderr: err.stderr ?? "" }));
// A URL-scoped header for a host no reset names does reach the remote — the finding this
// guards (an unset of one host says nothing about another) — and stops reaching it once the
// environment names the host, so gitResets' derived resets are exercised end to end, not just
// as injected pairs.
const entHost = `127.0.0.1:${String(port)}`;
await execp("git", {
  argv: ["-C", clone, "config", `http.http://${entHost}/.extraheader`, "X-Enterprise: FAKESECRET"],
  env: { PATH: base.PATH, HOME: root },
});
const beforeEnt = secretHeaders.length;
await execp("git", {
  argv: ["-C", clone, "ls-remote", `http://${entHost}/r.git`],
  env: projectCommandEnv(cloneEnv),
}).catch(() => {});
assert(
  secretHeaders.length === beforeEnt,
  "a URL-scoped header for a host nothing names never reaches the remote (test-project-env-url-headers.ts pins each source)",
);
const afterPremise = secretHeaders.length;
await execp("git", {
  argv: ["-C", clone, "ls-remote", `http://${entHost}/r.git`],
  env: projectCommandEnv({ ...cloneEnv, GH_HOST: entHost }),
}).catch(() => {});
assert(
  secretHeaders.length === afterPremise,
  `the environment-named host's URL-scoped header never reaches the remote (${secretHeaders.slice(afterPremise).join(" | ").slice(0, 200)})`,
);
server.close();
assert(
  secretHeaders.slice(0, beforeEnt).length === 0,
  `no helper or header from the system config, an includeIf or the clone's unscoped setting reached the remote (${secretHeaders.slice(0, beforeEnt).join(" | ").slice(0, 300)})`,
);
assert(
  /Authentication failed|could not read|terminal prompts/i.test(String(asked.stderr)),
  "git asked and got no answer",
);

// ── the home's removal at exit never moves the exit code, and a stale home is swept at the next start ──
const tmp = path.join(root, "tmp");
mkdirSync(tmp);
const child = (script: string, over: Record<string, string> = {}) =>
  spawnSync(process.execPath, ["-e", script], {
    env: { ...process.env, TMPDIR: tmp, ...over },
    encoding: "utf8",
  });
const mod = JSON.stringify(path.join(import.meta.dirname, "..", "src", "lean-project-env.ts"));
const stuck = child(
  `const { projectCommandEnv } = await import(${mod}); const { mkdirSync, writeFileSync, chmodSync } = await import("node:fs");` +
    "const h = projectCommandEnv().HOME; mkdirSync(h + '/locked'); writeFileSync(h + '/locked/f', '');" +
    "chmodSync(h + '/locked', 0o500); console.log(h); process.exitCode = 10;",
);
assert(
  stuck.status === 10,
  `an unremovable home leaves the exit code at 10 (${stuck.status} ${stuck.stderr.slice(0, 300)})`,
);
const stuckHome = stuck.stdout.trim();
assert(existsSync(stuckHome), "the home it could not remove is left on disk");
// With no identity anywhere in the parent, a project command still reads its repository.
const plain = path.join(root, "plain");
const noHome = path.join(root, "no-home");
mkdirSync(noHome);
const fixtureEnv = {
  PATH: base.PATH,
  HOME: noHome,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};
spawnSync("git", ["init", "-q", plain], { env: fixtureEnv });
spawnSync(
  "git",
  [
    "-C",
    plain,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "x",
  ],
  {
    env: fixtureEnv,
  },
);
const anonymous = child(
  `const { projectCommandEnv } = await import(${mod}); const { spawnSync } = await import("node:child_process");` +
    "const env = projectCommandEnv();" +
    `const s = spawnSync("git", ["status", "--porcelain"], { cwd: ${JSON.stringify(plain)}, env });` +
    `const l = spawnSync("git", ["log", "-1", "--format=%H"], { cwd: ${JSON.stringify(plain)}, env });` +
    `const n = spawnSync("git", ["config", "user.name"], { cwd: ${JSON.stringify(plain)}, env, encoding: "utf8" });` +
    "console.log(JSON.stringify([s.status, l.status, n.stdout.trim()]));",
  { HOME: noHome, GIT_CONFIG_GLOBAL: "/dev/null" },
);
assert(
  anonymous.stdout.trim() === '[0,0,""]',
  `with no identity in the parent, git status and log still work and none is invented (${anonymous.stdout.trim()} ${anonymous.stderr.slice(0, 200)})`,
);
const clean = child(
  `const { projectCommandEnv } = await import(${mod}); console.log(projectCommandEnv().HOME);`,
);
assert(
  clean.status === 0 && clean.stdout.trim() !== "" && !existsSync(clean.stdout.trim()),
  "a home is removed when its process exits",
);
// The sweep is watched in a temp root of its own, so the home left above is not one of its candidates.
const sweepTmp = path.join(root, "sweep-tmp");
mkdirSync(sweepTmp);
const dead = spawnSync("true").pid ?? 0;
for (let i = 0; i < 20; i++)
  mkdirSync(path.join(sweepTmp, `pi-rukas-project-home-${String(dead)}-x${String(i)}`));
const alive = path.join(sweepTmp, `pi-rukas-project-home-${String(process.pid)}-live`);
mkdirSync(alive);
mkdirSync(path.join(sweepTmp, "unrelated-dir"));
const swept = child(`const { projectCommandEnv } = await import(${mod}); projectCommandEnv();`, {
  TMPDIR: sweepTmp,
});
const leftDead = readdirSync(sweepTmp).filter((f) =>
  f.startsWith(`pi-rukas-project-home-${String(dead)}-`),
);
assert(swept.status === 0, `the sweeping start exits 0 (${swept.stderr.slice(0, 300)})`);
assert(
  leftDead.length === 4,
  `a start sweeps 16 stale homes of a gone process and no more (${leftDead.length} left)`,
);
const again = child(`const { projectCommandEnv } = await import(${mod}); projectCommandEnv();`, {
  TMPDIR: sweepTmp,
});
assert(
  again.status === 0 &&
    readdirSync(sweepTmp).filter((f) => f.startsWith(`pi-rukas-project-home-${String(dead)}-`))
      .length === 0,
  "the next start sweeps the rest",
);
assert(existsSync(alive), "a home whose process lives is kept, with room in the bound to take it");
assert(existsSync(path.join(sweepTmp, "unrelated-dir")), "a directory of another name is kept");
chmodSync(path.join(stuckHome, "locked"), 0o700);

// A home made by the real code, whose process is killed before it can remove it, is found by the next start.
const killedTmp = path.join(root, "killed-tmp");
mkdirSync(killedTmp);
const killed = child(
  `const { projectCommandEnv } = await import(${mod}); console.log(projectCommandEnv().HOME); process.kill(process.pid, "SIGKILL");`,
  { TMPDIR: killedTmp },
);
const killedHome = killed.stdout.trim();
assert(
  killedHome !== "" && existsSync(killedHome),
  `a killed process leaves its home (${killedHome})`,
);
const after = child(`const { projectCommandEnv } = await import(${mod}); projectCommandEnv();`, {
  TMPDIR: killedTmp,
});
assert(
  after.status === 0 && !existsSync(killedHome),
  "the next start sweeps the killed process's home",
);

// Homes that cannot be removed do not use up the bound: a removable one among many is still swept.
const starvedTmp = path.join(root, "starved-tmp");
mkdirSync(starvedTmp);
const locked: string[] = [];
for (let i = 0; i < 300; i++) {
  const h = path.join(starvedTmp, `pi-rukas-project-home-${String(dead)}-L${String(i)}`);
  mkdirSync(path.join(h, "locked"), { recursive: true });
  writeFileSync(path.join(h, "locked", "f"), "");
  chmodSync(path.join(h, "locked"), 0o500);
  locked.push(h);
}
const removable = path.join(starvedTmp, `pi-rukas-project-home-${String(dead)}-free`);
mkdirSync(removable);
const starved = child(`const { projectCommandEnv } = await import(${mod}); projectCommandEnv();`, {
  TMPDIR: starvedTmp,
});
assert(
  starved.status === 0 && !existsSync(removable),
  "a removable stale home is swept past unremovable ones",
);
for (const h of locked) chmodSync(path.join(h, "locked"), 0o700);

// ── the old work driver is unchanged ───────────────────────────────────────────────────────────────
assert(verifyChildEnv(base).GH_TOKEN === "FAKESECRET", "the old driver's verify env is unchanged");

rmSync(root, { recursive: true, force: true });
if (failures() > 0) {
  console.log("FAIL test-lean-project-env");
  process.exit(1);
}
console.log("PASS test-lean-project-env");
