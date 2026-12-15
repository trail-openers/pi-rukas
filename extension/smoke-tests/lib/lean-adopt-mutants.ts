/**
 * lib/lean-adopt-mutants — the #2929 AC6 mutant rows: each removes ONE guard from a COPY of the source
 * and reports what the unguarded code did. The AC6 claim is that the adoption's guards stand in front
 * of things that would otherwise run — the machine edge that keeps an adopted walk out of `direct`
 * (whose handler resets the worktree and would throw the adopted bytes away), and the loader's
 * ownership refusal of a `adoptedHead` a caller could forge on another step's outcome (the shape a
 * caller-supplied certificate arrives in).
 *
 * The mutants are edits to a copy — same discipline as `lean-direct-branch-mutants.ts`: `extension/src`
 * is loaded by jiti straight from disk and there is no build to mutate, so "mutate the bytes" means
 * copying `extension/src` (plus `package.json`/`tsconfig.json`) into the scratch tree with
 * `node_modules` symlinked, and editing the copy. Each copy is loaded by a CHILD process through a
 * runner script written into the copy, never by an `import(variable)` in this file — see
 * {@link runInChild} for why that distinction is load-bearing.
 */

import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { gitTestEnv } from "./git-test-env.ts";
import type { makeAssert } from "./lean-engine-fixtures.ts";

/** The two source files the mutants edit, as paths under the extension root. */
const MACHINE = "src/lean/machine.ts";
const OUTCOME = "src/lean/state-outcome.ts";

/** The shipped guard strings, exactly as they stand. A copy that no longer holds one is an error, not a
 * silent no-op mutant — that is what keeps these rows honest across refactors. */
const ADOPTION_EDGE = '          return to(run, "publish", { draft: true });';
const OWNERSHIP_ROW = '  adoptedHead: "ready",';

/** This module's own extension root — the source the copies are cut from. */
const EXTENSION = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * The runner written at the copy's root — the only module the child imports, so both its specifiers are
 * literals that resolve INSIDE the copy (never in the checked-out source).
 *
 * (m1) drives ONE adoption edge through the copy's `next()`: the returned state says whether the
 *      adoption routes to `publish` (shipped) or falls into `direct` (the mutant).
 * (m2) asks the copy's `outcomeProblem` to judge a `publish` step's outcome carrying `adoptedHead`:
 *      the returned problem says whether the ownership row refused it (shipped) or let it through
 *      (the mutant).
 */
const RUNNER = [
  'import { next } from "./src/lean/machine.ts";',
  'import { outcomeProblem } from "./src/lean/state-outcome.ts";',
  "const call = JSON.parse(process.argv[2] ?? \"{}\");",
  "const reply = { threw: undefined, state: undefined, problem: undefined };",
  "if (call.what === \"edge\") {",
  "  try {",
  "    const run = {",
  "      state: \"ready\",",
  "      steps: [],",
  "      counters: { buildAttempts: 0, reviewDone: false, draft: false },",
  "    };",
  "    const moved = next(run, { kind: \"adopted\", adoptedHead: \"d\".repeat(40) });",
  "    reply.state = moved.state;",
  "  } catch (err) {",
  "    reply.threw = String((err && err.message) || err).slice(0, 220);",
  "  }",
  "} else {",
  "  try {",
  "    reply.problem =",
  "      outcomeProblem({ kind: \"done\", adoptedHead: \"d\".repeat(40) }, \"publish\") ?? null;",
  "  } catch (err) {",
  "    reply.threw = String((err && err.message) || err).slice(0, 220);",
  "  }",
  "}",
  'process.stdout.write("\\u0000REPLY\\u0000" + JSON.stringify(reply));',
  "",
].join("\n");

/** The reply the child writes on stdout, delimited so a stray log line cannot be mistaken for it. */
const REPLY_MARK = "\u0000REPLY\u0000";

/** What the child reported for one call. */
interface ChildReply {
  threw?: string;
  state?: string;
  problem?: string | null;
}

/**
 * The two mutants, each removing exactly one guard.
 */
const MUTANTS: Record<string, { file: string; from: string[]; to: string }> = {
  // The adoption edge re-pointed at the build route: `ready` + `adopted` enters `direct`, whose
  // handler resets the worktree to the base — the AC3 defect this row shows the edge prevents.
  "edge-to-direct": {
    file: MACHINE,
    from: [ADOPTION_EDGE],
    to: '          return viaBuild(run, "direct");',
  },
  // BOTH adoption coupling rules in `state-outcome.ts` gone — the ownership row AND the kind/field
  // coupling just below it — because either one alone still refuses a forged publish-step head: the
  // shape a caller-supplied certificate arrives in is accepted only by NEITHER rule standing.
  "ownership-relaxed": {
    file: OUTCOME,
    from: [
      OWNERSHIP_ROW,
      '  if (oc.kind !== "adopted" && oc.adoptedHead !== undefined)\n    return "outcome adoptedHead is carried only by the seeded adopted verdict";',
    ],
    to: "",
  },
};

/** Copy `extension/src` into `dir` under a per-mutant name, apply the mutant, return the copy's root. */
function copyExtension(dir: string, key: string): string {
  const ext = join(dir, `ext-${key}`);
  mkdirSync(ext, { recursive: true });
  cpSync(join(EXTENSION, "src"), join(ext, "src"), { recursive: true });
  for (const f of ["package.json", "tsconfig.json"]) {
    cpSync(join(EXTENSION, f), join(ext, f));
  }
  // `realpathSync` because a relative symlink inside a tree bun resolves as a module root lands the
  // copy's imports outside the copy.
  symlinkSync(realpathSync(join(EXTENSION, "node_modules")), join(ext, "node_modules"), "dir");
  const mutant = MUTANTS[key];
  if (mutant !== undefined) {
    const file = join(ext, mutant.file);
    let src = readFileSync(file, "utf8");
    for (const from of mutant.from) {
      if (!src.includes(from)) {
        throw new Error(`mutant ${key}: ${mutant.file} no longer holds ${JSON.stringify(from.slice(0, 60))}`);
      }
      src = src.replace(from, mutant.to);
    }
    writeFileSync(file, src, "utf8");
  }
  return ext;
}

/**
 * Run one call against one copy (or the shipped source when `key` is "clean").
 *
 * The child exists because the copy's path is built at run time: an `import(variable)` here — even a
 * literal-prefix one — makes this file unlexable to the changed-paths selector, and the driver then
 * falls back to the FULL suite for every change in the repository. A literal
 * `spawnSync(process.execPath, [runner, call])` carries no specifier at all. A child that died before
 * writing its reply is reported as the child's own failure, never as a guard that resolved.
 */
function runInChild(key: string, call: { what: "edge" | "ownership" }): ChildReply {
  const dir = mkdtempSync(join(tmpdir(), `lean-adopt-mutants-${key}-`));
  try {
    const ext = copyExtension(dir, key);
    const runner = join(ext, "mutant-runner.ts");
    writeFileSync(runner, RUNNER, "utf8");
    const r = spawnSync(process.execPath, [runner, JSON.stringify(call)], {
      cwd: ext,
      encoding: "utf8",
      env: { ...gitTestEnv() },
    });
    const out = r.stdout ?? "";
    const at = out.lastIndexOf(REPLY_MARK);
    if (at < 0) {
      const why = (r.stderr ?? "").trim() || `child exited ${String(r.status ?? -1)}`;
      return { threw: `mutant child produced no reply: ${why.slice(0, 200)}` };
    }
    try {
      return JSON.parse(out.slice(at + REPLY_MARK.length)) as ChildReply;
    } catch (err) {
      return { threw: `mutant child replied unreadably: ${String((err as Error).message)}` };
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The shipped-code controls and the mutant reports, as text rows a reader can check.
 *
 * The clean copy is asked through the SAME child path, so control and mutant differ only in the bytes
 * of the copy — a control that passes while its mutant passes too says the mutation reached nothing.
 */
export async function adoptMutants(): Promise<Record<string, string>> {
  const rows: Record<string, string> = {};
  const edge = runInChild("clean", { what: "edge" });
  rows["clean-edge"] = edge.threw ?? `next(ready, adopted) → ${String(edge.state)}`;
  const own = runInChild("clean", { what: "ownership" });
  rows["clean-ownership"] =
    own.threw ?? `publish+adoptedHead refused as ${JSON.stringify(own.problem)}`;
  const m1 = runInChild("edge-to-direct", { what: "edge" });
  rows["edge-to-direct"] = m1.threw ?? `next(ready, adopted) → ${String(m1.state)}`;
  const m2 = runInChild("ownership-relaxed", { what: "ownership" });
  rows["ownership-relaxed"] =
    m2.threw ?? `publish+adoptedHead refused as ${JSON.stringify(m2.problem)}`;
  return rows;
}

/**
 * The assertions the mutant rows make, so the caller's runner reports failures its own way. Each
 * shipped guard's ABSENCE must CHANGE the answer: the edge row starts entering `direct` (the reset
 * that destroys the adopted bytes), and the forged publish-step head starts loading.
 */
export function assertAdoptMutantsBehave(
  reports: Record<string, string>,
  assert: ReturnType<typeof makeAssert>["assert"],
): void {
  assert(
    (reports["clean-edge"] ?? "").includes("→ publish"),
    `(ac6/m1) shipped: the adoption edge keeps the walk out of direct (${reports["clean-edge"]})`,
  );
  assert(
    (reports["edge-to-direct"] ?? "").includes("→ direct"),
    `(ac6/m1) letting the direct step run: without the adoption edge the walk enters direct, whose handler resets the adopted tree (${reports["edge-to-direct"]})`,
  );
  assert(
    (reports["clean-ownership"] ?? "").includes(
      'refused as "outcome adoptedHead is only recorded by a ready step, not a publish step"',
    ),
    `(ac6/m2) shipped: a publish step carrying adoptedHead is refused at load (${reports["clean-ownership"]})`,
  );
  assert(
    (reports["ownership-relaxed"] ?? "").includes("refused as null"),
    `(ac6/m2) accepting a caller-supplied certificate shape: without the ownership row a forged publish-step adoptedHead loads (${reports["ownership-relaxed"]})`,
  );
}

/** Read the report lines back for the console, so a run shows its evidence rather than a bare pass. */
export function adoptReportLines(reports: Record<string, string>): string[] {
  return Object.entries(reports).map(([k, v]) => `  · ${k}: ${v}`);
}
