/**
 * lean-direct-parts-cargo — what the judge of a Rust break runs and reads, with no process of its
 * own: the package of a file, the counted argv, nextest's JUnit report and the doc tests' lines, the
 * files a build compiled, and the verdict of one break.
 *
 * The argv is the counted judge's, exactly, settled in writing for both arms of the proof:
 *
 *     cargo nextest run --locked --no-fail-fast --workspace -E 'package(<crate>)'
 *     cargo test --doc --locked --no-fail-fast -p <crate>
 *
 * with no `--features`: the workspace's own choice of features, the broken crate's tests only. The
 * names of nextest's tests come from its JUnit report, read by the roster's own reader
 * (`parseJUnitCases`): each is `<binary id>::<test>`, so two binaries' `tests::x` stay apart.
 *
 * The verdict (the program decides, never the model): a break is held only when the SAME test of the
 * package is red in both runs with the break and green at the clean head; red in one run only is not
 * judged. Before that, the break's probe must be green at the clean head and red in both runs with the
 * break, the break must compile, and no test of the clean run may go without a result. With no red
 * test, a package that has red tests at the clean head is not judged either: one of them may be the
 * test that holds the part. Otherwise the part is unseen.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { JUDGE_FAULT } from "./lean-direct-parts-record.ts";
import { parseJUnitCases } from "./lean/verify-roster-command.ts";

export const nextestArgv = (crate: string): string[] => [
  "nextest",
  "run",
  "--locked",
  "--no-fail-fast",
  "--workspace",
  "-E",
  `package(${crate})`,
];

export const docTestArgv = (crate: string): string[] => [
  "test",
  "--doc",
  "--locked",
  "--no-fail-fast",
  "-p",
  crate,
];

/** A Cargo package: its name, and its directory and its workspace's, relative to the tree. */
export interface CargoPackage {
  name: string;
  dir: string;
  workspace: string;
}

const manifestAt = (tree: string, dir: string): string | undefined => {
  const file = path.join(tree, dir, "Cargo.toml");
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
};

/** The `[package]` table's `name`, or `undefined` for a manifest with no package. */
export function packageName(manifest: string): string | undefined {
  const table = /^\[package\][ \t]*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(manifest)?.[1];
  return table === undefined ? undefined : /^\s*name\s*=\s*"([^"]+)"/m.exec(table)?.[1];
}

/** The nearest `Cargo.toml` above `file` and its package, with the nearest workspace that holds it. */
export function cargoPackageOf(tree: string, file: string): CargoPackage | undefined {
  let dir = path.posix.dirname(file);
  for (;;) {
    const manifest = manifestAt(tree, dir);
    if (manifest !== undefined) {
      const name = packageName(manifest);
      return name === undefined ? undefined : { name, dir, workspace: workspaceOf(tree, dir) };
    }
    if (dir === ".") return undefined;
    dir = path.posix.dirname(dir);
  }
}

function workspaceOf(tree: string, dir: string): string {
  for (let at = dir; ; at = path.posix.dirname(at)) {
    if (/^\[workspace\]/m.test(manifestAt(tree, at) ?? "")) return at;
    if (at === ".") return dir;
  }
}

/** The file name the config gives the JUnit report. */
export const JUNIT_NAME = "lean-plant-junit.xml";

/** The first `key = "value"` of a table of a TOML text, or `undefined`. */
const tableValue = (text: string, table: string, key: string): string | undefined => {
  const at = new RegExp(
    `^\\[${table.replace(/\./g, "\\.")}\\][ \\t]*$([\\s\\S]*?)(?=^\\[|(?![\\s\\S]))`,
    "m",
  );
  const body = at.exec(text)?.[1];
  return body === undefined
    ? undefined
    : new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, "m").exec(body)?.[1];
};

/**
 * The workspace's nextest config with a JUnit report on its default profile, and where the report
 * lands: `report` under the store, and the store the config names (`[store] dir`, from the workspace
 * root), or `undefined` for nextest's own, `nextest` under the target. A config that already names a
 * report keeps it; nothing else is changed.
 */
export function withJUnit(config: string | undefined): {
  text: string;
  report: string;
  store?: string;
} {
  const text = config ?? "";
  const dir = tableValue(text, "store", "dir");
  const store = dir === undefined ? {} : { store: dir };
  const named = tableValue(text, "profile.default.junit", "path");
  if (named !== undefined) return { text, report: path.posix.join("default", named), ...store };
  const table = /^\[profile\.default\.junit\][ \t]*$([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(text);
  const line = `path = "${JUNIT_NAME}"`;
  const next =
    table === null
      ? `${text}${text === "" || text.endsWith("\n") ? "" : "\n"}\n[profile.default.junit]\n${line}\n`
      : text.replace(table[0], () => `${table[0].trimEnd()}\n${line}\n\n`);
  return { text: next, report: path.posix.join("default", JUNIT_NAME), ...store };
}

/** One cargo call as the judge saw it. */
export interface CargoRun {
  code: number | null;
  timedOut: boolean;
  out: string;
}

/** The tests one run of both commands gave: passed and failed names, or why it gave none. */
export type SuiteRead =
  | { ran: true; passed: Set<string>; failed: Set<string> }
  | { ran: false; why: "timeout" | "compile" | "other"; said: string };

/**
 * Cargo's own line when a crate of the build did not compile. A rustc error in a test's captured
 * output (a trybuild case, a doc test) is a red of that test, not a build that failed: a run counts as
 * not compiled only on this line with no report of the tests.
 */
export const COULD_NOT_COMPILE = /^error(?:\[E\d+\])?: could not compile `[^`]+`/m;
const tail = (s: string): string => s.trim().split("\n").slice(-3).join(" / ").slice(0, 300);

/**
 * The doc tests' verdicts, `doc:` before each name; `undefined` when the doc tests did not run. A doc
 * test is named by its file and item WITHOUT its line, and by its place among the same-named ones in
 * line order (` #2` on); a break that adds or takes a line above it keeps its name.
 */
function docTests(run: CargoRun): { passed: string[]; failed: string[] } | undefined {
  if (/no library targets found/.test(run.out)) return { passed: [], failed: [] };
  const seen = new Map<string, { line: number; ok: boolean }[]>();
  for (const m of run.out.matchAll(/^test (.+?) \.\.\. (ok|FAILED)$/gm)) {
    const at = /^(.*) \(line (\d+)\)(.*)$/.exec(m[1] ?? "");
    const key = at === null ? (m[1] ?? "") : `${at[1] ?? ""}${at[3] ?? ""}`;
    seen.set(key, [...(seen.get(key) ?? []), { line: Number(at?.[2] ?? 0), ok: m[2] === "ok" }]);
  }
  const passed: string[] = [];
  const failed: string[] = [];
  for (const [key, all] of seen)
    for (const [i, t] of [...all].sort((a, b) => a.line - b.line).entries())
      (t.ok ? passed : failed).push(`doc:${key}${i === 0 ? "" : ` #${String(i + 1)}`}`);
  if (run.code !== 0 && failed.length === 0) return undefined;
  return { passed, failed };
}

/** One run of both commands read: the JUnit report of nextest and the doc tests' lines. */
export function readSuite(nextest: CargoRun, doc: CargoRun | undefined, junit?: string): SuiteRead {
  if (nextest.timedOut || doc?.timedOut === true) return { ran: false, why: "timeout", said: "" };
  const cases = junit === undefined ? undefined : parseJUnitCases(junit);
  if (cases === undefined || cases.passed.length + cases.failed.length === 0)
    return COULD_NOT_COMPILE.test(nextest.out)
      ? { ran: false, why: "compile", said: tail(nextest.out) }
      : { ran: false, why: "other", said: `nextest wrote no report: ${tail(nextest.out)}` };
  const docs = doc === undefined ? undefined : docTests(doc);
  if (docs === undefined && doc !== undefined && COULD_NOT_COMPILE.test(doc.out))
    return { ran: false, why: "compile", said: tail(doc.out) };
  if (docs === undefined)
    return { ran: false, why: "other", said: `the doc tests did not run: ${tail(doc?.out ?? "")}` };
  return {
    ran: true,
    passed: new Set([...cases.passed, ...docs.passed]),
    failed: new Set([...cases.failed, ...docs.failed]),
  };
}

/**
 * The build's own word on what it compiled: cargo's `compiler-artifact` messages of the clean run's
 * build, asked after it in the same target. It builds nothing new: every unit is fresh by then.
 */
export const locateArgv = (): string[] => [
  "test",
  "--no-run",
  "--locked",
  "--workspace",
  "--message-format=json",
];

/** Cargo's word on the workspace root, the folder rustc runs in and a dep-info file is relative to. */
export const rootArgv = (): string[] => [
  "locate-project",
  "--workspace",
  "--message-format",
  "plain",
];

/** The real path of a file, or `undefined` when there is none. */
export function realOf(file: string): string | undefined {
  try {
    return realpathSync(file);
  } catch {
    return undefined;
  }
}

/**
 * The dep-info file beside one artifact cargo named: `<crate>-<hash>.d` in the artifact's folder, for
 * `lib<crate>-<hash>.rlib` and the test binary `<crate>-<hash>` alike. Its folder is cargo's to choose
 * (`deps/` before 1.91, `build/<package>/<hash>/out/` since), so it is never guessed.
 */
function depInfoOf(artifact: string): string {
  const base = path.basename(artifact);
  const lib = /^lib(.+)\.(?:rlib|rmeta|so|a|dylib)$/.exec(base)?.[1];
  const stem = lib ?? base.replace(/\.(?:exe|rlib|rmeta|so|a|dylib|dll|wasm)$/, "");
  return path.join(path.dirname(artifact), `${stem}.d`);
}

/**
 * The source files a build compiled, as real paths, and how many dep-info files said so: each
 * `compiler-artifact` message of `messages` names its artifacts, and each artifact's dep-info file its
 * sources. rustc writes a source of the workspace relative to the workspace root cargo names (`root`),
 * where cargo runs it, and any other source as an absolute path.
 */
export function compiledSources(
  messages: string,
  root: string,
): { files: Set<string>; records: number } {
  const files = new Set<string>();
  const seen = new Set<string>();
  let records = 0;
  for (const line of messages.split("\n")) {
    if (!line.startsWith("{")) continue;
    let m: { reason?: unknown; filenames?: unknown };
    try {
      m = JSON.parse(line) as typeof m;
    } catch {
      continue;
    }
    if (m.reason !== "compiler-artifact" || !Array.isArray(m.filenames)) continue;
    for (const f of m.filenames) {
      const info = typeof f === "string" ? depInfoOf(f) : undefined;
      if (info === undefined || seen.has(info)) continue;
      seen.add(info);
      const deps = depInfoSources(info);
      if (deps === undefined) continue;
      records++;
      for (const dep of deps) {
        const found = realOf(path.resolve(root, dep));
        if (found !== undefined) files.add(found);
      }
    }
  }
  return { files, records };
}

/**
 * The files the clean run's build compiled, from cargo's two answers, or why the judge cannot say: a
 * fault of the judge ({@link JUDGE_FAULT}), never a verdict on a break. A build that left no record the
 * judge can read is such a fault, so a judge that cannot find cargo's files never reads as a build
 * that did not compile the file of a break.
 */
export function compiledFrom(root: CargoRun, said: CargoRun): Set<string> | string {
  const at = root.out
    .split("\n")
    .map((l) => l.trim())
    .find((l) => path.isAbsolute(l) && l.endsWith("Cargo.toml"));
  if (root.code !== 0 || root.timedOut || at === undefined)
    return `${JUDGE_FAULT}: cargo named no workspace root`;
  if (said.code !== 0 || said.timedOut)
    return `${JUDGE_FAULT}: cargo test --no-run ${said.timedOut ? "timed out" : `exit ${String(said.code)}`}`;
  const got = compiledSources(said.out, path.dirname(at));
  return got.records === 0 ? JUDGE_FAULT : got.files;
}

/** The files one dep-info file lists, as written; `undefined` when it cannot be read. */
function depInfoSources(file: string): string[] | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8").replace(/\\\n/g, " ");
  } catch {
    return undefined;
  }
  const out: string[] = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("#")) continue;
    const colon = line.search(/:(?:\s|$)/);
    if (colon < 0) continue;
    for (const dep of line.slice(colon + 1).split(/(?<!\\)\s+/))
      if (dep !== "") out.push(dep.replace(/\\ /g, " "));
  }
  return out;
}

/** The names of a probe module's tests among `names`. */
export const probeTests = (names: Iterable<string>, probe: string): string[] =>
  [...names].filter((n) => n.includes(`::${probe}::`));

/** Why the clean run cannot judge a break whose probe is `probe`, or `undefined`. */
export function cleanProblem(clean: SuiteRead & { ran: true }, probe: string): string | undefined {
  const q = probeTests([...clean.passed, ...clean.failed], probe);
  if (q.length === 0) return "its probe ran no test at the clean head";
  if (q.some((n) => clean.failed.has(n))) return "its probe is not green at the clean head";
  return undefined;
}

/** Why a run with the break (the first, `k = 0`, or the second) cannot judge it, or `undefined`. */
export function brokenProblem(
  clean: SuiteRead & { ran: true },
  run: SuiteRead,
  probe: string,
  k: number,
): string | undefined {
  if (!run.ran)
    return run.why === "timeout"
      ? "a run with the break timed out"
      : run.why === "compile"
        ? "the break does not compile"
        : run.said;
  const ran = run.passed.size + run.failed.size;
  const before = clean.passed.size + clean.failed.size;
  if (ran < before)
    return `${String(before - ran)} tests of the clean run gave no result with the break`;
  const q = probeTests(clean.passed, probe);
  if (q.every((n) => run.failed.has(n))) return undefined;
  return k === 0
    ? "the fault was not shown to change behaviour"
    : "its probe was green in the second run with the break";
}

/** The tests of the package a run with the break turned red: green at the clean head, no probe's. */
export const redBy = (
  clean: SuiteRead & { ran: true },
  run: SuiteRead & { ran: true },
  probes: readonly string[],
): Set<string> =>
  new Set(
    [...run.failed].filter(
      (n) => clean.passed.has(n) && !probes.some((p) => n.includes(`::${p}::`)),
    ),
  );

/** How many names of a held break the row names before it says "broad". */
const BROAD = 10;
/** How many of the twice-red tests a row writes down. */
export const REDS_MAX = 20;

/** The verdict of a break from its two runs' red tests; a held one writes down its twice-red tests. */
export function brokenVerdict(
  clean: SuiteRead & { ran: true },
  reds: readonly [Set<string>, Set<string>],
  probes: readonly string[],
  pkg: string,
): { class: "held" | "unseen" | "not-judged"; why: string; reds?: string[] } {
  const [one, two] = reds;
  const twice = [...one].filter((n) => two.has(n)).sort();
  const once = [...new Set([...one, ...two])].filter((n) => !twice.includes(n)).sort();
  const names = { reds: twice.slice(0, REDS_MAX) };
  if (twice.length > BROAD)
    return { class: "held", why: `held (broad, ${String(twice.length)} tests)`, ...names };
  if (twice.length > 0) return { class: "held", why: `held by ${twice[0] ?? ""}`, ...names };
  if (once.length > 0)
    return { class: "not-judged", why: `red once, not again: ${once.slice(0, 3).join("; ")}` };
  const redAtHead = [...clean.failed].filter((n) => !probes.some((p) => n.includes(`::${p}::`)));
  if (redAtHead.length > 0)
    return {
      class: "not-judged",
      why: `${String(redAtHead.length)} tests of ${pkg} are red at the clean head`,
    };
  return { class: "unseen", why: `no test of ${pkg} went red with the break, in two runs` };
}
