/**
 * The fake cargo of the Rust break judge's tests (`test-lean-direct-parts-judge*.ts`): a plant tree
 * laid from a fixture, and a cargo that writes the JUnit report and the dep-info files nextest and
 * rustc would, from what the tree holds, with no real build. The dep-info lies where cargo 1.100
 * puts it, and only cargo's own messages (`cargo test --no-run --message-format=json`) say where. Lives in `lib/` and runs no case itself.
 *
 * What a nextest run says comes from the case's `rule`, asked with the package's Rust text and how
 * many runs with a break came before (`-1` for a clean run), the package and the workspace's text. The fake honours the workspace's nextest config (the report's
 * name and the `[store] dir`) and the run's timeout, as nextest does. With no `[store] dir` it writes
 * the report below `<workspace root>/target/nextest`, not `CARGO_TARGET_DIR`, as nextest 0.9.152 does.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  type JudgeAt,
  type JudgeIo,
  judgeRustParts,
  plantTree,
} from "../../src/lean-direct-parts-judge.ts";
import type { PartRow } from "../../src/lean-direct-parts-record.ts";
import type { PartPlant } from "../../src/lean-direct-parts.ts";

export const MIN = 60_000;

export const LIB = [
  "pub fn add(a: u32, b: u32) -> u32 {",
  "    a + b",
  "}",
  "",
  "pub fn twice(a: u32) -> u32 {",
  "    a * 2",
  "}",
  "",
  "#[cfg(test)]",
  "mod tests {",
  "    #[test]",
  "    fn adds() { assert_eq!(super::add(1, 2), 3); }",
  "}",
  "",
].join("\n");
export const CONFIG =
  '[profile.default]\nslow-timeout = { period = "60s", terminate-after = 20 }\n';
export const FIXTURE: Record<string, string> = {
  "console/Cargo.toml": '[workspace]\nmembers = ["core"]\n',
  "console/.config/nextest.toml": CONFIG,
  "console/core/Cargo.toml": '[package]\nname = "tehas-core"\nversion = "0.1.0"\n',
  "console/core/src/lib.rs": LIB,
  "console/core/src/extra.rs": "pub fn extra() -> u32 { 1 }\n",
  "console/core/src/more.rs": "pub fn more() -> u32 { 5 }\n",
};
export const LIB_PATH = "console/core/src/lib.rs";
export const probe = (word: string, body = "assert!(true);") =>
  `#[cfg(test)]\nmod probe_${word} {\n    #[test]\n    fn t() { ${body} }\n}\n`;

export const plant = (
  word: string,
  old: string,
  broken: string,
  file = LIB_PATH,
  probeFile = LIB_PATH,
): PartPlant => ({
  row: { criterion: "AC1", text: "adds", part: `the ${word}`, class: "not-judged", why: "" },
  file,
  old,
  new: broken,
  probeFile,
  probe: probe(word),
});

/**
 * What one nextest run says: its red tests by name, tests that gave no result, more green tests,
 * extra output, the doc tests' lines; or that it did not compile or timed out.
 */
export type Say = {
  failed?: string[];
  missing?: string[];
  extra?: string[];
  out?: string;
  doc?: string;
  compile?: true;
  timedOut?: true;
  /** The run writes no report, as a nextest that stops before it does. */
  noReport?: true;
  ms?: number;
};
export interface Call {
  argv: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  /** The text of `LIB_PATH`, and of every Rust file of the package run, when the call came. */
  lib: string;
  text: string;
  config: string;
  /** A report was already where this run writes its own when it started. */
  stale: boolean;
}

/** Every file of `dir` below it, but the plant target, as `rel -> text`. */
export function filesOf(dir: string, under = ""): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(path.join(dir, under))) return out;
  for (const name of readdirSync(path.join(dir, under))) {
    const rel = under === "" ? name : `${under}/${name}`;
    if (name.startsWith(".lean-plant-target")) continue;
    if (statSync(path.join(dir, rel)).isDirectory()) Object.assign(out, filesOf(dir, rel));
    else out[rel] = readFileSync(path.join(dir, rel), "utf8");
  }
  return out;
}

const value = (text: string, table: string, key: string): string | undefined => {
  const i = text.indexOf(`[${table}]`);
  if (i < 0) return undefined;
  const body = text.slice(i).split(/\n\[/)[0] ?? "";
  return new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, "m").exec(body)?.[1];
};

export async function judge(
  plants: readonly PartPlant[],
  rule: (text: string, faulted: number, pkg: string, all: string) => Say,
  o: {
    stop?: () => string | undefined;
    left?: () => number;
    fixture?: Record<string, string>;
    open?: boolean;
    /** What cargo's `--no-run` call answers, in place of the build's messages. */
    locate?: { code: number; out: string };
  } = {},
) {
  const fixture = o.fixture ?? FIXTURE;
  const repoRoot = mkdtempSync(path.join(tmpdir(), "parts-judge-"));
  let now = 0;
  let faulted = 0;
  const calls: Call[] = [];
  const cleanOf = new Map<string, string>();
  let closed: string | undefined;
  let closedFiles: Record<string, string> = {};
  let opened = 0;
  let last: Say = {};
  /** What the build of the last nextest run said, as cargo's `compiler-artifact` messages. */
  const built = { messages: "" };
  const dirOf = (name: string): string | undefined =>
    Object.entries(fixture)
      .find(([rel, t]) => rel.endsWith("/Cargo.toml") && t.includes(`name = "${name}"`))?.[0]
      .replace(/\/Cargo\.toml$/, "");
  const io: JudgeIo = {
    now: () => now,
    open: async (_root, tree) => {
      opened++;
      if (o.open === false) return false;
      for (const [rel, text] of Object.entries(fixture)) {
        mkdirSync(path.dirname(path.join(tree, rel)), { recursive: true });
        writeFileSync(path.join(tree, rel), text);
      }
      return true;
    },
    close: (tree) => {
      closedFiles = filesOf(tree);
      closed = closedFiles[LIB_PATH];
      rmSync(tree, { recursive: true, force: true });
    },
    env: () => ({ env: { PATH: process.env.PATH }, dispose: () => {} }),
    cargo: async (argv, c) => {
      const tree = path.dirname(c.cwd);
      const name =
        argv[0] === "nextest"
          ? (/package\((.+)\)/.exec(argv[6] ?? "")?.[1] ?? "")
          : (argv[5] ?? "");
      const dir = dirOf(name) ?? "";
      const rs = Object.entries(filesOf(tree, dir)).filter(([rel]) => rel.endsWith(".rs"));
      const text = rs.map(([, t]) => t).join("");
      const lib = existsSync(path.join(tree, LIB_PATH))
        ? readFileSync(path.join(tree, LIB_PATH), "utf8")
        : "";
      const cfgFile = path.join(c.cwd, ".config", "nextest.toml");
      const config = existsSync(cfgFile) ? readFileSync(cfgFile, "utf8") : "";
      const store = value(config, "store", "dir");
      const junit = value(config, "profile.default.junit", "path") ?? "junit.xml";
      const at = path.resolve(c.cwd, store ?? path.join("target", "nextest"), "default", junit);
      const stale = existsSync(at);
      calls.push({
        argv,
        cwd: c.cwd,
        env: c.env,
        timeoutMs: c.timeoutMs,
        lib,
        text,
        config,
        stale,
      });
      if (argv[0] === "locate-project")
        return { code: 0, timedOut: false, out: `${path.join(c.cwd, "Cargo.toml")}\n` };
      if (argv.includes("--no-run"))
        return { timedOut: false, ...(o.locate ?? { code: 0, out: built.messages }) };
      if (argv[0] !== "nextest") {
        const out = last.doc ?? "test result: ok. 0 passed";
        return { code: /FAILED/.test(out) ? 101 : 0, timedOut: false, out };
      }
      if (!cleanOf.has(name)) cleanOf.set(name, text);
      const all = Object.entries(filesOf(tree, "console"))
        .filter(([rel]) => rel.endsWith(".rs"))
        .map(([, t]) => t)
        .join("");
      const say = rule(text, cleanOf.get(name) === text ? -1 : faulted++, name, all);
      last = say;
      const ms = say.ms ?? MIN;
      if (say.timedOut || ms > c.timeoutMs) {
        now += Math.min(ms, c.timeoutMs);
        return { code: null, timedOut: true, out: "" };
      }
      now += ms;
      if (say.compile)
        return {
          code: 101,
          timedOut: false,
          out: `error[E0308]: mismatched types\nerror: could not compile \`${name}\` (lib test)`,
        };
      const tests = [
        ...(text.includes("fn adds()") ? ["tests::adds"] : []),
        ...[...text.matchAll(/mod (probe_\w+)/g)].map((m) => `${m[1]}::t`),
        ...(say.extra ?? []),
      ].filter((t) => !(say.missing ?? []).includes(t));
      const cases = tests.map((t) =>
        (say.failed ?? []).includes(t)
          ? `<testcase classname="${name}" name="${t}"><failure message="red"/></testcase>`
          : `<testcase classname="${name}" name="${t}"/>`,
      );
      if (say.noReport !== true) {
        mkdirSync(path.dirname(at), { recursive: true });
        writeFileSync(
          at,
          `<testsuites><testsuite name="${name}">${cases.join("")}</testsuite></testsuites>`,
        );
      }
      built.messages = depInfo(c.env.CARGO_TARGET_DIR as string, c.cwd, dir, name, rs);
      const red = (say.failed ?? []).length > 0;
      return { code: red ? 100 : 0, timedOut: false, out: say.out ?? "" };
    },
  };
  const at: JudgeAt = {
    repoRoot,
    head: "h".repeat(40),
    issue: 7,
    stop: o.stop ?? (() => undefined),
    left: o.left ?? (() => Number.POSITIVE_INFINITY),
  };
  const rows = await judgeRustParts(plants, at, io);
  const tree = plantTree(repoRoot, 7);
  return { rows, calls, closed, closedFiles, opened, tree, repoRoot };
}

/**
 * The dep-info cargo 1.100 writes for one package, and its `compiler-artifact` messages: no `deps`
 * folder, each unit's `.d` file in `debug/build/<package>/<hash>/out/`, beside its artifact, and its
 * sources relative to the workspace root. `extra.rs` is a file no build compiles.
 */
function depInfo(
  target: string,
  root: string,
  dir: string,
  name: string,
  rs: [string, string][],
): string {
  const crate = name.replace(/-/g, "_");
  const tree = path.dirname(root);
  const sources = rs
    .map(([rel]) => path.relative(root, path.join(tree, rel)))
    .filter((r) => !r.endsWith("extra.rs"));
  const manifest = path.join(tree, dir, "Cargo.toml");
  return ["0a1b", "2c3d"]
    .map((hash, i) => {
      const out = path.join(target, "debug", "build", name, hash, "out");
      mkdirSync(out, { recursive: true });
      const file = i === 0 ? `lib${crate}-${hash}.rlib` : `${crate}-${hash}`;
      writeFileSync(
        path.join(out, `${crate}-${hash}.d`),
        `${path.join(out, file)}: ${sources.join(" ")}\n\n${sources.map((s) => `${s}:`).join("\n")}\n`,
      );
      const filenames = [path.join(out, file)];
      return JSON.stringify({ reason: "compiler-artifact", manifest_path: manifest, filenames });
    })
    .concat(JSON.stringify({ reason: "build-finished", success: true }))
    .join("\n");
}

export const show = (rows: PartRow[]) =>
  rows.map((r) => `${r.part}: ${r.class}: ${r.why}`).join(" / ");
export const nextest = (calls: Call[]) => calls.filter((c) => c.argv[0] === "nextest");
