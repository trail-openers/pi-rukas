#!/usr/bin/env bun
/**
 * #1095 — every driver network git call runs through `runNetGit`, with the
 * non-interactive environment and a bounded wait.
 *
 * Three things pinned here:
 *   1. The env contract: GIT_TERMINAL_PROMPT=0; an operator's GIT_SSH_COMMAND
 *      is kept verbatim, and `-o BatchMode=yes` / `-o ConnectTimeout=30` are
 *      appended only when absent (no duplicates).
 *   2. The wrapper hands every call the env, the timeout bound and the argv
 *      form, and passes non-timeout failures through unchanged.
 *   3. Enumeration: no driver source file runs a network git command (fetch,
 *      pull, push, ls-remote) directly through an exec function. Each file
 *      that does so must route through `runNetGit`, and the per-file call
 *      counts are pinned, so a new call site fails here until it is listed.
 *
 * The real-git hang behaviour lives in test-work-driver-net-git-timeout.ts
 * and test-plan-base-tree.ts.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  NET_GIT_TIMEOUT_DEFAULT_MS,
  NET_GIT_TIMEOUT_ENV,
  NetGitTimeoutError,
  isNetGitTimeout,
  netGitEnv,
  netGitTimeoutMs,
  netRefProblem,
  resetSshConfigCache,
  runNetGit,
  splitShellWords,
  withSshDefaults,
} from "../src/work-driver-net-git.ts";

let failures = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`  ✓ ${msg}`);
  else {
    console.log(`  ✗ ${msg}`);
    failures++;
  }
}

console.log("1. env contract");
const bare = netGitEnv({});
assert(bare.GIT_TERMINAL_PROMPT === "0", "GIT_TERMINAL_PROMPT=0");
assert(
  bare.GIT_SSH_COMMAND === "ssh -o BatchMode=yes -o ConnectTimeout=30",
  "no operator ssh: default ssh with BatchMode and ConnectTimeout",
);
const operator = netGitEnv({ GIT_SSH_COMMAND: "ssh -i /keys/deploy" });
assert(
  operator.GIT_SSH_COMMAND === "ssh -i /keys/deploy -o BatchMode=yes -o ConnectTimeout=30",
  "operator GIT_SSH_COMMAND preserved; defaults appended",
);
// core.sshCommand outranks GIT_SSH but not GIT_SSH_COMMAND; a repo-configured
// key must survive the wrapper (#1095 review).
for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"]) {
  delete process.env[k];
}
const cfgRepo = mkdtempSync(path.join(tmpdir(), "net-git-cfg-"));
execFileSync("git", ["init", "-q", cfgRepo]);
execFileSync("git", ["-C", cfgRepo, "config", "core.sshCommand", "ssh -i /keys/cfg"]);
assert(
  netGitEnv({}, cfgRepo).GIT_SSH_COMMAND ===
    "ssh -i /keys/cfg -o BatchMode=yes -o ConnectTimeout=30",
  "core.sshCommand honoured when no GIT_SSH_COMMAND is set",
);
assert(
  netGitEnv({ GIT_SSH_COMMAND: "ssh -i /keys/deploy" }, cfgRepo).GIT_SSH_COMMAND ===
    "ssh -i /keys/deploy -o BatchMode=yes -o ConnectTimeout=30",
  "GIT_SSH_COMMAND outranks core.sshCommand",
);
execFileSync("git", [
  "-C",
  cfgRepo,
  "config",
  "core.sshCommand",
  "ssh -i /keys/cfg -o BatchMode=no",
]);
resetSshConfigCache();
assert(
  netGitEnv({}, cfgRepo).GIT_SSH_COMMAND ===
    "ssh -i /keys/cfg -o BatchMode=no -o ConnectTimeout=30",
  "core.sshCommand keeps its existing option and gets only the missing one",
);
rmSync(cfgRepo, { recursive: true, force: true });
// Only OpenSSH takes the -o defaults; a plink-style program is kept verbatim.
assert(
  netGitEnv({ GIT_SSH_COMMAND: "plink -i /keys/deploy" }).GIT_SSH_COMMAND ===
    "plink -i /keys/deploy",
  "non-OpenSSH GIT_SSH_COMMAND is not given -o flags",
);
// GIT_SSH is exec'd directly by git, but GIT_SSH_COMMAND is shell-parsed: a
// path with spaces must be quoted when it becomes the command.
assert(
  netGitEnv({ GIT_SSH: "/opt/my ssh/ssh" }).GIT_SSH_COMMAND ===
    "'/opt/my ssh/ssh' -o BatchMode=yes -o ConnectTimeout=30",
  "GIT_SSH path with spaces is shell-quoted before the defaults",
);
// A quoted OpenSSH path with spaces is still recognised as ssh (program is the
// unquoted word), so the -o defaults are appended.
assert(
  netGitEnv({ GIT_SSH_COMMAND: "'/opt/my ssh/ssh' -i /k" }).GIT_SSH_COMMAND ===
    "'/opt/my ssh/ssh' -i /k -o BatchMode=yes -o ConnectTimeout=30",
  "quoted OpenSSH path in GIT_SSH_COMMAND still gets BatchMode/ConnectTimeout",
);
assert(
  splitShellWords(`"/opt/a b/ssh" -o 'X=1 2' \\ x`).join("|") === "/opt/a b/ssh|-o|X=1 2| x",
  "splitShellWords: double quotes, single quotes and escaped space",
);
// core.sshCommand is read once per cwd, not once per call.
const cacheRepo = mkdtempSync(path.join(tmpdir(), "net-git-cache-"));
execFileSync("git", ["init", "-q", cacheRepo]);
execFileSync("git", ["-C", cacheRepo, "config", "core.sshCommand", "'/opt/my ssh/ssh' -i /k"]);
resetSshConfigCache();
assert(
  netGitEnv({}, cacheRepo).GIT_SSH_COMMAND ===
    "'/opt/my ssh/ssh' -i /k -o BatchMode=yes -o ConnectTimeout=30",
  "quoted core.sshCommand keeps its quoting and gets the defaults",
);
execFileSync("git", ["-C", cacheRepo, "config", "core.sshCommand", "ssh -i /other"]);
assert(
  (netGitEnv({}, cacheRepo).GIT_SSH_COMMAND ?? "").startsWith("'/opt/my ssh/ssh'"),
  "second call in the same cwd reuses the cached core.sshCommand",
);
resetSshConfigCache();
assert(
  (netGitEnv({}, cacheRepo).GIT_SSH_COMMAND ?? "").startsWith("ssh -i /other"),
  "after a reset the new core.sshCommand is read",
);
rmSync(cacheRepo, { recursive: true, force: true });
const already = withSshDefaults("ssh -o BatchMode=no -o ConnectTimeout=5");
assert(
  already === "ssh -o BatchMode=no -o ConnectTimeout=5",
  "operator options are not duplicated",
);
assert(
  netGitEnv({ GIT_SSH_COMMAND: already }).GIT_SSH_COMMAND === already,
  "an operator command carrying both options is retained verbatim",
);
assert(
  withSshDefaults("ssh -o BatchMode=yes") === "ssh -o BatchMode=yes -o ConnectTimeout=30",
  "only the absent option is appended",
);

console.log("2. timeout bound");
const saved = process.env[NET_GIT_TIMEOUT_ENV];
delete process.env[NET_GIT_TIMEOUT_ENV];
assert(netGitTimeoutMs() === NET_GIT_TIMEOUT_DEFAULT_MS, "unset → 300000 default");
assert(NET_GIT_TIMEOUT_DEFAULT_MS === 300_000, "default constant is 300000");
process.env[NET_GIT_TIMEOUT_ENV] = "5000";
assert(netGitTimeoutMs() === 5000, "positive integer honoured");
for (const bad of ["abc", "0", "-1", "1.5"]) {
  process.env[NET_GIT_TIMEOUT_ENV] = bad;
  assert(netGitTimeoutMs() === NET_GIT_TIMEOUT_DEFAULT_MS, `"${bad}" → default`);
}
process.env[NET_GIT_TIMEOUT_ENV] = "4321";

console.log("3. runNetGit applies env, bound and argv");
type SeenOpts = {
  argv?: string[];
  timeout?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
};
type Seen = { cmd: string; opts: SeenOpts | undefined };
const seen: Seen[] = [];
const stub = async (cmd: string, opts?: SeenOpts) => {
  seen.push({ cmd, opts });
  return { stdout: "ok\n" };
};
const out = await runNetGit(stub, "git fetch origin main", { cwd: "/repo" });
assert(out.stdout === "ok\n", "resolves with the executor's result");
const call = seen[0];
assert(call?.cmd === "git fetch origin main", "shell form passes the command");
assert(call?.opts?.cwd === "/repo", "cwd forwarded");
assert(call?.opts?.timeout === 4321, "timeout = PI_ENSEMBLE_GIT_NET_TIMEOUT_MS");
assert(
  (call?.opts?.env as NodeJS.ProcessEnv | undefined)?.GIT_TERMINAL_PROMPT === "0",
  "env carries GIT_TERMINAL_PROMPT=0",
);
await runNetGit(stub, "git", { cwd: "/repo", argv: ["fetch", "origin", "b"] });
assert(seen[1]?.opts?.argv?.join(" ") === "fetch origin b", "argv form forwarded");
await runNetGit(stub, "git ls-remote", { cwd: "/repo", timeoutMs: 10_000 });
assert(seen[2]?.opts?.timeout === 4321, "per-call bound above the env ceiling is clamped to it");
await runNetGit(stub, "git ls-remote", { cwd: "/repo", timeoutMs: 100 });
assert(seen[3]?.opts?.timeout === 100, "per-call bound below the ceiling is honoured");
delete process.env[NET_GIT_TIMEOUT_ENV];
await runNetGit(stub, "git", {
  cwd: "/repo",
  argv: ["fetch", "origin", "main"],
  timeoutMs: 120_000,
});
assert(
  seen[4]?.opts?.timeout === 120_000,
  "an explicit 120000ms bound is not replaced by the 300000ms default",
);
process.env[NET_GIT_TIMEOUT_ENV] = "4321";

const boom = new Error("Permission denied (publickey)");
let passed: unknown;
try {
  await runNetGit(async () => {
    throw boom;
  }, "git fetch origin main");
} catch (err) {
  passed = err;
}
assert(passed === boom, "non-timeout failure passes through unchanged");
assert(!isNetGitTimeout(passed), "…and is not mistaken for a timeout");

let hung: unknown;
process.env[NET_GIT_TIMEOUT_ENV] = "50";
try {
  await runNetGit(() => new Promise<never>(() => {}), "git push origin b");
} catch (err) {
  hung = err;
}
assert(hung instanceof NetGitTimeoutError, "a never-settling executor is cut off at the bound");
assert(
  hung instanceof Error && hung.message.startsWith("network git timed out after 50ms"),
  "named cause leads the message (survives the 200-char callers' slice)",
);
if (saved === undefined) delete process.env[NET_GIT_TIMEOUT_ENV];
else process.env[NET_GIT_TIMEOUT_ENV] = saved;

console.log("4. enumeration of driver network git call sites");
const SRC = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../src");
const netGitHeader = readFileSync(path.join(SRC, "work-driver-net-git.ts"), "utf8");
assert(
  netGitHeader.includes("Every driver network git call goes through `runNetGit`") &&
    netGitHeader.includes("tighter per-call `timeoutMs`"),
  "the header states the wrapped-call and per-call timeout invariants",
);
// Raw = a network git exec issued directly: a shell string, or the argv form
// (`execFn("git", { … argv: ["fetch", …] })`). The wrapper's own argv sits
// inside `runNetGit(execFn, "git", {`, which the leading `runNetGit(` keeps out.
const RAW =
  /(?:\bexecFn|\bexecp|\bexec|\bverifyExec|\bexecFileP)\(\s*["'`]git (?:fetch|pull|push|ls-remote)\b|\bexecFn\(\s*["']git["'],\s*\{[\s\S]{0,240}?argv:\s*\[\s*["'](?:fetch|pull|push|ls-remote)["']/g;
// Also see a network verb in an argv array passed to a promisified execFile.
const RAW_ARGV =
  /\b(?:execFn|execp|exec|verifyExec|execFileP|execFile)\(\s*["']git["'],\s*\[[^\]]*["'](?:fetch|pull|push|ls-remote)["']/g;
// A local git helper can hide the verb in `args`; correlate its raw execFileP
// argv form with a network verb passed to that helper.
const RAW_HELPER =
  /\bexecFileP\(\s*["']git["'],\s*\[\s*["']-C["'][^\n]*\.\.\.args[\s\S]{0,20000}?\bgit\(\s*[^,]+,\s*\[\s*["'](?:fetch|pull|push|ls-remote)["']/g;
const WRAPPED = /\brunNetGit\(/g;

// Failing-direction fixtures: the gate must see both the original helper
// indirection and a direct argv-form execFile call, not merely pass on source
// that happens not to contain either shape.
const argvHelperFixture = [
  "const git = async (cwd, args) => {",
  '  await execFileP("git", ["-C", cwd, ...args], { timeout: 120_000 });',
  "};",
  'await git("/repo", ["fetch", "origin", "main"]);',
].join("\n");
assert(
  [...argvHelperFixture.matchAll(RAW_HELPER)].length === 1,
  "argv-form promisify(execFile) helper network calls are recognized",
);
assert(
  [...'execFileP("git", ["fetch", "origin", "main"]);'.matchAll(RAW_ARGV)].length === 1,
  "direct argv-form network git exec calls are recognized",
);

// Pinned per-file call counts of runNetGit. Adding a network git call site
// means adding a row here — deliberately, so it cannot skip the wrapper.
const EXPECTED: Record<string, number> = {
  // The plan base fetch keeps its own 120 s bound while using the same env and
  // process-group kill seam as the other driver network calls.
  "plan-base-tree.ts": 1,
  // #1529 — the merge-time protected read fetches `<remote>/<branch>` and
  // `<remote>/<mainline>` before it trusts a diff, and the guard's own fetch now
  // lives in merge-guard-reads-git.ts (split from merge-guard.ts for the
  // 500-line cap; the row follows the call). Both go through the wrapper, so a
  // wedged fetch is a bounded refusal rather than a merge step that never
  // answers.
  "merge-protected-paths.ts": 1,
  "merge-guard-reads-git.ts": 1,
  "lens-review-residuals.ts": 1,
  // #2255 — the publishable-branch guard's origin probe is a network git read on the
  // path that decides whether a force-push happens, so it goes through the wrapper
  // like every other one: the probe's non-interactive env, process-group kill and
  // bound are what make a wedged probe a refusal rather than a publish that never
  // answers.
  "publish-deps.ts": 1,
  // #2279 — the handback's origin reads are `git ls-remote` calls on the reporting
  // step's path, and every one of them reaches the wrapper through the file's single
  // `originRead` helper: the branch read on the record's behalf, the held head before the
  // push, the refusal re-read, and the branch/keeping-ref pair that decide success — four
  // reads, one routed call site. The row is the count of call sites the sweep can find,
  // which is what makes a call site that skips the wrapper fail here: the RAW sweep
  // refuses any `exec("git", { argv: ["ls-remote"… ] })` issued directly, so a read that
  // stopped routing could not hide in this number. What the wrapper supplies — the
  // non-interactive env, the process-group kill and the bound — is what makes a wedged
  // read a lost read rather than a lost trial, and the reads that carry them are pinned
  // per call by test-lean-handback-origin-net-git-env.ts.
  "handback-rewind.ts": 1,
  // #2972 — the lean base resolution's fetch of the remote default branch, and the `ls-remote` that decides
  // whether a refused fetch means "that branch does not exist" or "the remote would not answer". Both are
  // network git on the path that decides what a whole cycle builds on, so both go through the wrapper: its
  // non-interactive env, its process-group kill and its bound are what make a wedged fetch a named stop at
  // exit 10 rather than a seed step that never answers.
  // #2972 — the lean base resolution's fetch of the remote default branch, and the `ls-remote` that decides
  // whether a refused fetch means "that branch does not exist" or "the remote would not answer": two routed
  // call sites, one per network read. Both are network git on the path that decides what a whole cycle builds
  // on, so both go through the wrapper: its non-interactive env, its process-group kill and its bound are what
  // make a wedged fetch a named stop at exit 10 rather than a seed step that never answers.
  "base-fetch.ts": 2,
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return name.endsWith(".ts") && !name.endsWith(".test.ts") ? [full] : [];
  });
}

const rawHits: string[] = [];
const wrappedCounts: Record<string, number> = {};
// A runNetGit caller whose executor is promisify(exec) ignores killGroup and
// argv, so the timeout cannot kill the ssh process group. Callers must use the
// exec.ts execp (or receive an injected one).
const promisifyCallers: string[] = [];
for (const file of sourceFiles(SRC)) {
  const base = path.basename(file);
  const lines = readFileSync(file, "utf8").split("\n");
  const code = lines.filter((l) => !/^\s*(?:\/\/|\*)/.test(l)).join("\n");
  for (const pattern of [RAW, RAW_ARGV, RAW_HELPER]) {
    for (const m of code.matchAll(pattern)) {
      const line = code.slice(0, m.index).split("\n").length;
      rawHits.push(`${base}:${line}`);
    }
  }
  if (base === "work-driver-net-git.ts") continue; // the definition, not a caller
  const text = lines.filter((l) => !l.trim().startsWith("//")).join("\n");
  const n = text.match(WRAPPED)?.length ?? 0;
  if (n > 0) wrappedCounts[base] = n;
  if (n > 0 && /promisify\(exec\)/.test(text)) promisifyCallers.push(base);
}

assert(rawHits.length === 0, `no raw network git exec in src (${rawHits.join(", ") || "none"})`);
assert(
  promisifyCallers.length === 0,
  `no runNetGit caller uses a promisify(exec) executor (${promisifyCallers.join(", ") || "none"})`,
);
const unexpected = Object.keys(wrappedCounts).filter((f) => !(f in EXPECTED));
const missing = Object.keys(EXPECTED).filter((f) => !(f in wrappedCounts));
const mismatched = Object.keys(EXPECTED).filter(
  (f) => f in wrappedCounts && wrappedCounts[f] !== EXPECTED[f],
);
assert(
  unexpected.length === 0,
  `no unlisted runNetGit caller (${unexpected.join(", ") || "none"})`,
);
assert(missing.length === 0, `every listed caller still wraps (${missing.join(", ") || "none"})`);
assert(
  mismatched.length === 0,
  `per-file call counts match (${mismatched.map((f) => `${f}: ${wrappedCounts[f]}≠${EXPECTED[f]}`).join(", ") || "none"})`,
);

console.log(failures === 0 ? "\nAll network-git env checks passed" : `\n${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
