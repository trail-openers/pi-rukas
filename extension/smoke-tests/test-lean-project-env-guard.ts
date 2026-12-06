#!/usr/bin/env bun
/**
 * The guard on lean's project command environment (#2676, #2800). A positive rule: every call by an
 * executor's name in lean's sources (`src/lean/**`, `src/lean-*.ts`, `src/oracle-repair-*.ts`) whose command
 * is not a literal `git`/`gh`/`glab` — bare, a method, `?.(`, by index, with any number of arguments — is
 * LISTED below as a project seat, the proof seat, a driver call, an adapter that forwards its caller's
 * options, or not an executor at all, and each listing is asserted against the call it names: a project
 * seat's `env` must BE `projectCommandEnv()`, with nothing spread after it. An unlisted call fails, and so
 * does a listed call that is gone, an executor held under another name, Bun's shell, and a git alias that
 * runs a shell command. Every other route an env takes to a command (`runTestFile` limits, `runLimits`,
 * `commandCriteriaOutcome`, the compiler canary, provisioning imports) is held to the same exact value.
 *
 * What it cannot see: shared modules outside those globs that lean reaches (the old driver's helpers run
 * only the driver's own git there), a command built and run through a function it does not name, and a
 * file under `src/` that a new lean module imports. The behavioural rows in `test-lean-project-env-sites.ts`
 * are the real protection; this list keeps the known seats from drifting.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert, failures } = makeAssert();
const SRC = path.join(import.meta.dirname, "..", "src");

/** Lean's sources: its directory, its siblings, and the oracle repair and blocked-build runners it calls. */
const SCOPE = [
  ...readdirSync(path.join(SRC, "lean"), { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".ts"))
    .map((f) => path.join("lean", f)),
  ...readdirSync(SRC).filter(
    (f) =>
      /^(?:lean-.*|oracle-repair-.*)\.ts$/.test(f) &&
      !/^lean-project-(?:env|provision|home)\.ts$/.test(f),
  ),
];

type Kind = "project" | "proof" | "driver" | "adapter" | "not-an-executor";
/** Every executor call in scope, by file and `receiver.callee(firstArg`, with what it is. */
const LISTED: ReadonlyArray<readonly [string, string, Kind]> = [
  ["lean/verify-steps.ts", "exec(cmd", "project"],
  ["lean/verify-baseline.ts", "exec(cmd", "project"],
  ["lean/verify-tier-rerun.ts", "exec(cmd", "project"],
  ["lean/verify-roster-command.ts", "exec(opts.bin", "project"],
  ["lean/specify.ts", "exec(fast", "project"],
  ["lean/specify-proof.ts", "exec(bin", "project"],
  ["lean/freeze-check.ts", "exec(cmd", "project"],
  ["lean/ci-tier.ts", "deps.exec(cmd", "project"],
  ["lean-caller-verify-run.ts", 'execp("sh"', "project"],
  ["lean-direct-proof-review-checks.ts", "execp(command", "proof"],
  ["lean/ci-tier.ts", "deps.exec(c", "driver"],
  ["lean/build.ts", "execp(cmd", "adapter"],
  ["lean/review-deps.ts", "execp(cmd", "adapter"],
  ["lean/review-deps.ts", "execp(cmd", "adapter"],
  ["lean/ci-deps.ts", "execp(cmd", "adapter"],
  ["lean/challenge.ts", "execp(cmd", "adapter"],
  ["lean/publish-deps.ts", "exec(cmd", "adapter"],
  ["lean/publish-deps.ts", "execp(cmd", "adapter"],
  ["lean/verify-deps.ts", "execp(cmd", "adapter"],
  ["lean/command.ts", "execp(cmd", "adapter"],
  ["oracle-repair-wiring.ts", "execp(cmd", "adapter"],
  ["lean-direct-handler.ts", "execp(cmd", "adapter"],
  ["lean-direct-proof-fix-gate.ts", "r.deps.exec(cmd", "adapter"],
  ["lean-direct-verify.ts", "execp(cmd", "adapter"],
  // A RegExp parameter and an AsyncLocalStorage: the same names, no process.
  ["lean/verify-red-attribution.ts", "pattern.exec(reason", "not-an-executor"],
  ["lean-caller-verify.ts", "scope.run(s", "not-an-executor"],
];

/** Every name a process is started by, in Node, in this repository's executors and in Bun. */
const NAMES =
  "exec|execp|execFn|groupExecp|execGroup|execTree|execShell|spawn|spawnSync|execFile|execFileP|execFileSync|execSync|fork|run";
/** A call by name, as a method (`deps.exec(`, `deps\n.exec(`, `deps.exec?.(`) or by index (`deps["exec"](`). */
const CALL = new RegExp(
  `(?<![\\w$])(?:([\\w$.]+|/(?:[^/\\n\\\\]|\\\\.)+/[a-z]*)\\s*\\??\\.\\s*)?(${NAMES})\\s*(?:\\?\\.)?\\(|([\\w$.]+)\\[\\s*["'\`](${NAMES})["'\`]\\s*\\]\\s*(?:\\?\\.)?\\(`,
  "g",
);

/** A receiver that is a regular expression: a literal, a constant, or a name the file declares as one. */
function isRegex(src: string, recv: string): boolean {
  if (recv.startsWith("/") || /^[A-Z][A-Z0-9_]*$/.test(recv.split(".").pop() ?? "")) return true;
  const name = recv.replace(/[.$]/g, "\\$&");
  return new RegExp(`\\b${name}\\s*(?::\\s*RegExp\\b|=\\s*(?:/[^/*]|new RegExp))`).test(src);
}

function callText(src: string, at: number): string {
  let depth = 0;
  for (let i = src.indexOf("(", at); i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(at, i + 1);
  }
  return src.slice(at);
}

/** Top-level comma-separated parts of a bracketed text (arguments, or an object literal's properties). */
function parts(text: string, open: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  const inner = text
    .slice(text.indexOf(open) + 1, text.trimEnd().length - 1)
    .replace(/^\s*\/\/.*$/gm, "");
  for (const ch of inner) {
    if ("([{".includes(ch)) depth++;
    if (")]}".includes(ch)) depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim() !== "") out.push(cur.trim());
  return out;
}
const args = (text: string): string[] => parts(text, "(");

/**
 * Whether an object literal's `env` IS `expected`: the property is there with exactly that value and
 * nothing spread after it, so `{ env: projectCommandEnv(), ...o }` and `env: { ...projectCommandEnv(),
 * ...process.env }` both fail.
 */
function envIs(obj: string, expected: string): boolean {
  const t = obj.trim();
  if (!t.startsWith("{")) return false;
  const props = parts(t, "{");
  const at = props.findIndex((p) => /^env\s*:/.test(p));
  if (at < 0) return false;
  const value = (props[at] ?? "").replace(/^env\s*:\s*/, "").trim();
  return value === expected && !props.slice(at + 1).some((p) => p.startsWith("..."));
}

/** An adapter's options: its caller's, untouched, or with an env chosen for a `git` call alone. */
const FORWARDED =
  /^(?:\w+(?: \?\? \{\})?|\{\s*\.\.\.\(\w+ \?\? \{\}\),\s*\.\.\.\(cmd === "git" && [^]*\)\s*,?\s*\})$/;
/** The one project seat whose env is its caller's limits, else the project env. */
const ROUTED_SEAT: Record<string, string> = {
  "lean/specify-proof.ts": "opts.limits?.env ?? projectCommandEnv()",
};

function judgeCall(file: string, src: string, text: string, kind: Kind): string | undefined {
  const opts = args(text)[1] ?? "";
  if (kind === "project" && !envIs(opts, ROUTED_SEAT[file] ?? "projectCommandEnv()"))
    return `${file}: a project command's env is not exactly projectCommandEnv(): ${text.split("\n")[0]}`;
  // The proof seat's env is its `env` parameter, which the file fills from proofCheckEnv().
  if (
    kind === "proof" &&
    !(
      envIs(opts.replace(/^\{\s*cwd,\s*env,/, "{ cwd, env: env,"), "env") &&
      src.includes("proofCheckEnv()")
    )
  )
    return `${file}: a proof check runs outside proofCheckEnv`;
  if (kind === "driver" && !envIs(opts, "verifyHostEnv()"))
    return `${file}: a driver call runs without the host env`;
  if (kind === "adapter" && !FORWARDED.test(opts))
    return `${file}: an adapter does more than forward its caller's options: ${opts.slice(0, 80)}`;
  return undefined;
}

/** An executor held under another name, which a call by that name would hide from the list. */
const ALIASED = NAMES.replace("|run", "");
const ALIAS = new RegExp(
  `(?:\\b(?:const|let|var)\\s+[\\w$]+\\s*(?::[^=]+)?=\\s*(?:[\\w$.]+\\.)?(?:${ALIASED})\\b\\s*(?:[;,)\\n]|$)|\\{[^}]*\\b(?:${ALIASED})\\s*:\\s*[\\w$]+[^}]*\\}\\s*=\\s*[\\w$.]+)`,
  "m",
);

/** One file's calls and its own problems: read once per distinct content, however many shapes reuse it. */
interface FileScan {
  calls: { key: string; text: string }[];
  problems: string[];
}
const scans = new Map<string, FileScan>();

function scanFile(file: string, src: string): FileScan {
  const cached = scans.get(`${file}\0${src}`);
  if (cached !== undefined) return cached;
  const calls: FileScan["calls"] = [];
  const out: string[] = [];
  for (const m of src.matchAll(CALL)) {
    const recv = m[1] ?? m[3];
    const name = m[2] ?? m[4] ?? "";
    if (name === "run" && recv === undefined) continue;
    if (name === "exec" && recv !== undefined && m[3] === undefined && isRegex(src, recv)) continue;
    const text = callText(src, m.index ?? 0);
    const a = args(text);
    if (/^"(?:git|gh|glab)"$/.test(a[0] ?? "")) continue;
    calls.push({
      key: `${file}|${recv === undefined ? "" : `${recv}.`}${name}(${a[0] ?? ""}`,
      text,
    });
  }
  if (ALIAS.test(src)) out.push(`${file}: holds an executor under another name`);
  if (/\bBun\s*\.\s*\$|import\s*\{[^}]*\$[^}]*\}\s*from\s*"bun"/.test(src))
    out.push(`${file}: runs a command through Bun's shell`);
  if (/alias\.[\w.-]+=!/.test(src))
    out.push(`${file}: defines a git alias that runs a shell command`);
  for (const m of src.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*"([^"]+)"/g)) {
    const names = (m[1] ?? "").split(",").map((n) => n.trim().replace(/^type\s+/, ""));
    if (names.includes("verifyChildEnv")) out.push(`${file}: imports verifyChildEnv`);
    if (/\/worktree(?:-provision(?:-hook)?)?\.ts$/.test(m[2] ?? ""))
      for (const n of names.filter((x) =>
        ["provisionWorktree", "runHookProvisioning", "worktreeCreate"].includes(x),
      ))
        out.push(`${file}: imports ${n} from ${m[2]}, not lean-project-provision.ts`);
  }
  if (/\benv:\s*(?:process\.env\b|\{\s*\})/.test(src))
    out.push(`${file}: hands a command the raw or an empty env`);
  out.push(...routeProblems(file, src));
  const scan = { calls, problems: out };
  scans.set(`${file}\0${src}`, scan);
  return scan;
}

/** What in lean's sources runs repository or caller text outside the project env. */
function guardProblems(sources: ReadonlyMap<string, string>, listed = LISTED): string[] {
  const out: string[] = [];
  const left = new Map<string, Kind[]>();
  for (const [file, call, kind] of listed)
    left.set(`${file}|${call}`, [...(left.get(`${file}|${call}`) ?? []), kind]);
  for (const [file, src] of sources) {
    const scan = scanFile(file, src);
    for (const { key, text } of scan.calls) {
      const kind = left.get(key)?.shift();
      if (kind === undefined)
        out.push(`${file}: an unlisted executor call: ${text.split("\n")[0]}`);
      else if (kind !== "not-an-executor") {
        const problem = judgeCall(file, src, text, kind);
        if (problem !== undefined) out.push(problem);
      }
    }
    out.push(...scan.problems);
  }
  for (const [key, kinds] of left)
    if (kinds.length > 0) out.push(`${key}: listed, but no such call`);
  const limits = sources.get("oracle-repair-prove.ts") ?? "";
  const body =
    /export function runLimits[^]*?\{\s*return\s*(\{[^]*?\});\s*\n\}/.exec(limits)?.[1] ?? "";
  if (!envIs(body, "projectCommandEnv()"))
    out.push("oracle-repair-prove.ts: runLimits does not carry exactly projectCommandEnv()");
  return out;
}

/** The other routes an env takes to a command, each held to exactly the project env. */
function routeProblems(file: string, src: string): string[] {
  const out: string[] = [];
  for (const route of ["runTestFile(", "commandCriteriaOutcome(", "guardCompilerIntegrity("])
    for (let at = src.indexOf(route); at >= 0; at = src.indexOf(route, at + 1)) {
      if (/function\s+$/.test(src.slice(Math.max(0, at - 16), at))) continue;
      const a = args(callText(src, at));
      const ok =
        route === "commandCriteriaOutcome("
          ? a.length === 7 && a[6] === "projectCommandEnv()"
          : route === "guardCompilerIntegrity("
            ? envIs(a[0] ?? "", "projectCommandEnv()")
            : limitsOk(file, a[1] ?? "");
      if (!ok) out.push(`${file}: ${route} routes an env other than exactly projectCommandEnv()`);
    }
  return out;
}

/** A runTestFile's limits: none or no env (the runner's own default), runLimits, or exactly the project env. */
function limitsOk(file: string, opts: string): boolean {
  if (!/\benv\b/.test(opts)) return true;
  if (file === "lean/verify-commands.ts" && opts.includes("...(env === undefined ? {} : { env })"))
    return true;
  const limits = parts(opts, "{").find((p) => /^limits\s*:/.test(p));
  const value = (limits ?? "").replace(/^limits\s*:\s*/, "");
  return value === "runLimits(budget)" || envIs(value, "projectCommandEnv()");
}

const sources = new Map(SCOPE.map((f) => [f, readFileSync(path.join(SRC, f), "utf8")]));
const problems = guardProblems(sources);
assert(
  problems.length === 0,
  `every lean seat is listed and uses its env (${problems.join("; ")})`,
);

// ── the guard shown red on each shape it refuses, against the real sources with one file changed ─────
const withFile = (file: string, edit: (s: string) => string): Map<string, string> =>
  new Map([...sources].map(([f, s]) => [f, f === file ? edit(s) : s]));
const SHAPES: ReadonlyArray<readonly [string, string, (s: string) => string]> = [
  [
    "a new method-form call with no env",
    "lean/verify.ts",
    (s) => `${s}\nawait deps.exec(cmd, { cwd: wt });\n`,
  ],
  ["a new bare call with no env", "lean/verify.ts", (s) => `${s}\nawait exec(cmd, { cwd: wt });\n`],
  [
    "a listed seat back on the driver's env",
    "lean/ci-tier.ts",
    (s) => s.replace("env: projectCommandEnv()", "env: verifyHostEnv()"),
  ],
  [
    "a runTestFile limit on another env",
    "lean/verify-roster-edited.ts",
    (s) => s.replace("env: projectCommandEnv()", "env: hostEnv"),
  ],
  [
    "command criteria on another env",
    "lean/verify.ts",
    (s) => s.replace("projectCommandEnv(),", "hostEnv,"),
  ],
  [
    "the canary without the env",
    "lean/specify.ts",
    (s) => s.replace("env: projectCommandEnv(),", ""),
  ],
  [
    "runLimits without the env",
    "oracle-repair-prove.ts",
    (s) => s.replace("env: projectCommandEnv()", "env: hostEnv"),
  ],
  [
    "the old scrub imported",
    "lean/verify.ts",
    (s) => `import { verifyChildEnv } from "../work-driver-verify-cmd.ts";\n${s}`,
  ],
  [
    "the shared hook runner imported",
    "lean/verify-roster.ts",
    (s) => s.replace("../lean-project-provision.ts", "../worktree-provision-hook.ts"),
  ],
  ["an empty env", "lean-direct-command.ts", (s) => `${s}\nconst o = { env: {} };\n`],
  [
    "an adapter that sets an env",
    "lean/ci-deps.ts",
    (s) => s.replace("execp(cmd, opts ?? {})", "execp(cmd, { ...opts, env: process.env })"),
  ],
  ["a listed call removed", "lean/freeze-check.ts", (s) => s.replace("exec(cmd, {", "run(cmd, {")],
  ["a one-argument call", "lean/verify.ts", (s) => `${s}\nawait exec(cmd);\n`],
  ["a one-argument method call", "lean/verify.ts", (s) => `${s}\nawait deps.exec(cmd);\n`],
  ["execSync", "lean/verify.ts", (s) => `${s}\nexecSync(cmd);\n`],
  [
    "an executor under another name",
    "lean/verify.ts",
    (s) => `${s}\nconst go = deps.exec;\nawait go(cmd, { cwd });\n`,
  ],
  [
    "a destructured executor renamed",
    "lean/verify.ts",
    (s) => `${s}\nconst { exec: go } = deps;\nawait go(cmd, { cwd });\n`,
  ],
  ["opts.run", "lean/verify.ts", (s) => `${s}\nawait opts.run(cmd, { cwd });\n`],
  ["an optional call", "lean/verify.ts", (s) => `${s}\nawait deps.exec?.(cmd, { cwd });\n`],
  ["a call by index", "lean/verify.ts", (s) => `${s}\nawait deps["exec"](cmd, { cwd });\n`],
  ["execFile", "lean/verify.ts", (s) => `${s}\nexecFile("x", [], { cwd });\n`],
  ["execFileP", "lean/verify.ts", (s) => `${s}\nawait execFileP("x", []);\n`],
  ["execGroup", "lean/verify.ts", (s) => `${s}\nawait execGroup(cmd, { cwd });\n`],
  ["fork", "lean/verify.ts", (s) => `${s}\nfork("x");\n`],
  ["Bun.spawn in object form", "lean/verify.ts", (s) => `${s}\nBun.spawn({ cmd: ["x"] });\n`],
  ["Bun.spawn with one argument", "lean/verify.ts", (s) => `${s}\nBun.spawn(["x"]);\n`],
  ["Bun's shell", "lean/verify.ts", (s) => `${s}\nawait Bun.$\`x\`;\n`],
  [
    "a git alias that runs a shell",
    "lean/verify.ts",
    (s) => `${s}\nawait exec("git", { argv: ["-c", "alias.t=!sh x", "t"] });\n`,
  ],
  [
    "the project env with the driver's spread after it",
    "lean/verify-steps.ts",
    (s) =>
      s.replace(
        "    env: projectCommandEnv(),\n  }).catch",
        "    env: { ...projectCommandEnv(), ...process.env },\n  }).catch",
      ),
  ],
  [
    "a spread after the env",
    "lean-caller-verify-run.ts",
    (s) => s.replace("env: projectCommandEnv() }", "env: projectCommandEnv(), ...extra }"),
  ],
  [
    "a runTestFile limit with a spread inside its env",
    "lean/verify-roster-edited.ts",
    (s) =>
      s.replace("env: projectCommandEnv() }", "env: { ...projectCommandEnv(), ...process.env } }"),
  ],
  [
    "the canary's env with a spread",
    "lean/specify.ts",
    (s) =>
      s.replace(
        "    env: projectCommandEnv(),\n  });\n  if (guard",
        '    env: { ...projectCommandEnv(), X: "1" },\n  });\n  if (guard',
      ),
  ],
];
for (const [label, file, edit] of SHAPES) {
  const changed = withFile(file, edit);
  assert(changed.get(file) !== sources.get(file), `the shape "${label}" changes ${file}`);
  assert(guardProblems(changed).length > 0, `the guard refuses ${label}`);
}
assert(
  guardProblems(
    withFile(
      "lean/verify.ts",
      (s) => `${s}\nawait deps.exec("git", { argv, cwd });\nconst m = RE.exec(line);\n`,
    ),
  ).length === 0,
  "the guard admits a driver git call and a regex",
);

if (failures() > 0) {
  console.log("FAIL test-lean-project-env-guard");
  process.exit(1);
}
console.log("PASS test-lean-project-env-guard");
