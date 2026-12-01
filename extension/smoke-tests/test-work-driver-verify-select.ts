#!/usr/bin/env bun
/**
 * #1647 — the develop verify's test selector (work-driver-verify-select.ts).
 *
 * Every selection rule is driven against a fixture extension tree: a changed
 * module selects the tests that reach it through static imports, re-exports,
 * literal dynamic imports and path literals; a changed test selects itself;
 * anything the graph cannot judge falls back to the full suite with the reason
 * recorded. The always-run set, computed from the tree's own smoke tests, is
 * present in every selection.
 *
 * The #2766 rows write a new test into the tree and select on it: the selector's
 * answer is judged against the tree it actually read, and the field failure was a
 * plan built on a tree that did not hold the added file.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { CycleContext } from "../src/work-driver-context.ts";
import { textReadingTests } from "../src/work-driver-verify-always-run.ts";
import { planDevelopVerify } from "../src/work-driver-verify-select-develop.ts";
import {
  edgesOf,
  selectVerifyTests,
  selectedVerifyCommand,
} from "../src/work-driver-verify-select.ts";

let exit = 0;
const assert = (c: boolean, m: string) => {
  if (c) console.log(`✓ ${m}`);
  else {
    console.error(`✗ ${m}`);
    exit = 1;
  }
};

const root = mkdtempSync(path.join(tmpdir(), "pi-verify-select-"));
const ext = path.join(root, "extension");
const write = (rel: string, text: string) => {
  const file = path.join(ext, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
};

write("src/a.ts", "export const a = 1;\n");
write("src/b.ts", 'import { a } from "./a.ts";\nexport const b = a;\n');
// Multi-line static import and a re-export: both are static edges.
write("src/h.ts", "export const h = 2;\n");
write("src/g.ts", 'export * from "./h.ts";\n');
write("src/c.ts", "export const c = 3;\n");
write("src/d.ts", "export const d = 4;\n");
write("src/orphan.ts", "export const o = 5;\n");
// A module with a non-literal dynamic import, and one that imports it.
write("src/loader.ts", "export async function load(spec: string) {\n  return import(spec);\n}\n");
// A multi-line static import of `leaf`, plus a template-literal dynamic import
// (non-literal), so a change to `leaf` must not trust hub2's edges.
write("src/leaf.ts", "export const leaf = 6;\n");
write(
  "src/hub2.ts",
  'import {\n  leaf,\n} from "./leaf.ts";\nexport async function hub() {\n  return [leaf, await import(`./${"x"}.ts`)];\n}\n',
);
write("smoke-tests/test-a.ts", 'import { a } from "../src/a.ts";\nvoid a;\n');
write("smoke-tests/test-b.ts", 'import { b } from "../src/b.ts";\nvoid b;\n');
write("smoke-tests/test-reexp.ts", 'import { g } from "../src/g.ts";\nvoid g;\n');
write("smoke-tests/test-dyn.ts", 'const m = await import("../src/c.ts");\nvoid m;\n');
write("smoke-tests/test-path.ts", 'const reads = "src/d.ts";\nvoid reads;\n');
write("smoke-tests/test-nonlit.ts", "const name = process.argv[2];\nawait import(name);\n");
write("smoke-tests/test-hub2.ts", 'import { hub } from "../src/hub2.ts";\nvoid hub;\n');
write("smoke-tests/test-unrelated.ts", "export {};\n");
// A template literal that only looks like a dynamic import is a string, not a call.
write(
  "smoke-tests/test-generated.ts",
  'import { c } from "../src/c.ts";\nconst child = `const m = await import(${JSON.stringify(x)});`;\nvoid [c, child];\n',
);

// A repository text reader: the computed always-run set of this fixture tree is
// exactly this file (every other fixture test reaches src only through an import).
write(
  "smoke-tests/test-reader.ts",
  'import { readFileSync } from "node:fs";\nvoid readFileSync("src/a.ts", "utf8");\n',
);

// A top-level module reached by a test only through a nested module (#1647 review).
write("src/trace2.ts", "export const t2 = 9;\n");
write("src/headless/inputs2.ts", 'import { t2 } from "../trace2.ts";\nexport const i2 = t2;\n');
write("smoke-tests/test-nested.ts", 'import { i2 } from "../src/headless/inputs2.ts";\nvoid i2;\n');

write("src/k.ts", "export const k = 7;\n");
write(
  "smoke-tests/test-comment.ts",
  'import {\n  k, // a comment inside the import list\n} from "../src/k.ts";\nvoid k;\n',
);
const offArm = <T>(body: () => T): T => {
  const prior = process.env.PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS;
  process.env.PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS = "0";
  try {
    return body();
  } finally {
    if (prior === undefined) delete process.env.PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS;
    else process.env.PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS = prior;
  }
};

const sel = (changed: string[]) => selectVerifyTests(ext, changed);

// --- comments, deletions and path-joined sources ------------------------------
assert(
  sel(["src/k.ts"]).tests.includes("smoke-tests/test-comment.ts"),
  "a comment inside a multi-line import list does not hide the import edge",
);
// A separate tree: a path-joined src reader depends on every src module, which
// would leave no module in the main fixture without a selected test.
const spawnRoot = mkdtempSync(path.join(tmpdir(), "pi-verify-select-spawn-"));
const spawnExt = path.join(spawnRoot, "extension");
mkdirSync(path.join(spawnExt, "src"), { recursive: true });
mkdirSync(path.join(spawnExt, "smoke-tests"), { recursive: true });
writeFileSync(path.join(spawnExt, "src", "q.ts"), "export const q = 8;\n");
writeFileSync(
  path.join(spawnExt, "smoke-tests", "test-spawn.ts"),
  'const file = path.join(ext, "src", "q.ts");\nvoid file;\n',
);
assert(
  selectVerifyTests(spawnExt, ["src/q.ts"]).tests.includes("smoke-tests/test-spawn.ts"),
  "a smoke test that builds a src path with path.join depends on every src module",
);
rmSync(spawnRoot, { recursive: true, force: true });
const deleted = offArm(() => sel(["smoke-tests/test-deleted.ts"]));
assert(
  deleted.mode === "full" &&
    deleted.tests.length === 0 &&
    deleted.fallbackReason?.startsWith("no-selected-tests") === true,
  "a deleted smoke test is not selected (it cannot run); the selection falls back rather than running a missing file",
);
// The same answer with the rules on: a file the table cannot place keeps its reason.
assert(
  sel(["weird/unplaceable.bin"]).fallbackReason === "outside-graph:weird/unplaceable.bin",
  "an unclassified path keeps outside-graph and the full suite",
);

// --- static, re-export, dynamic-literal and path-literal edges ---------------
const a = sel(["src/a.ts"]);
assert(a.mode === "selected", "a changed module with importers selects tests");
assert(
  a.tests.includes("smoke-tests/test-a.ts") && a.tests.includes("smoke-tests/test-b.ts"),
  "static import: the direct importer and its transitive importer are both selected",
);
assert(
  !a.tests.includes("smoke-tests/test-unrelated.ts"),
  "an unrelated test is not selected by a module it does not reach",
);
assert(
  sel(["src/h.ts"]).tests.includes("smoke-tests/test-reexp.ts"),
  "export * from: a re-exported module selects the test that imports the re-exporter",
);
assert(
  sel(["src/c.ts"]).tests.includes("smoke-tests/test-dyn.ts"),
  "literal dynamic import(): the target module selects the importing test",
);
assert(
  sel(["src/d.ts"]).tests.includes("smoke-tests/test-path.ts"),
  "a src/ path string literal in a smoke test selects it",
);
assert(
  sel(["src/c.ts"]).tests.includes("smoke-tests/test-generated.ts"),
  "a static import of a module is selected even beside a template that quotes an import",
);

// --- a changed test selects itself -----------------------------------------
assert(
  sel(["src/trace2.ts"]).tests.includes("smoke-tests/test-nested.ts"),
  "a module imported by a nested module selects the test that reaches it through that nested module",
);
assert(
  sel(["src/headless/inputs2.ts"]).tests.includes("smoke-tests/test-nested.ts"),
  "a change to a nested module selects the test that imports it",
);
const self = sel(["smoke-tests/test-unrelated.ts"]);
assert(
  self.mode === "selected" && self.tests.includes("smoke-tests/test-unrelated.ts"),
  "a changed or added test file always selects itself",
);

// --- #2766: a test file the change ADDS is selectable from the tree that holds it ---
// The field shape: a cycle adds one smoke test and edits a module it imports, and the
// develop round ran the whole suite because the selection refused the added name. The
// rows below write each file into `ext` before selecting on it, so the tree the
// selector reads is the tree that holds the change — the distinction that produced the
// fallback. Existence stays `graph.nodes.has(name)`: a name this fixture never wrote is
// the deleted-test case, asserted above and in `test-verify-select-verdict.ts`.
{
  // AC1 — a change that adds a smoke test AND edits a source file: the new test and the
  // existing importers of that module both run, and the round is not the full suite. The
  // new test reads the module through `path.join`, the way a test that opens a source file
  // by name does, so it is genuinely one of the module's importers rather than the empty
  // file the golden row uses. (The golden row stays empty-bodied on purpose: a file with
  // edges would widen the off-arm gate's shared union selection for its sibling rows.)
  write(
    "smoke-tests/test-added-2766.ts",
    'import { readFileSync } from "node:fs";\nvoid readFileSync("src/a.ts", "utf8");\n',
  );
  const added = sel(["src/a.ts", "smoke-tests/test-added-2766.ts"]);
  assert(
    added.mode === "selected" &&
      added.tests.includes("smoke-tests/test-added-2766.ts") &&
      added.tests.includes("smoke-tests/test-a.ts") &&
      added.fallbackReason === undefined,
    `#2766 a change that adds a test file and edits a module it imports selects the new test and its existing importers (got ${added.mode}/${added.fallbackReason ?? "-"}/${JSON.stringify(added.tests)})`,
  );
  // AC2 — a change whose only new file is a test: the new file is the selection, and the
  // only other names it may carry are ones the selector owes every selection regardless of
  // the diff — the tree's dynamic-import floor and its always-run readers. An exact
  // `tests.length === 1` would be a claim about this fixture's floor, not about the rule.
  const only = sel(["smoke-tests/test-added-2766.ts"]);
  const floor = sel(["smoke-tests/test-nonlit.ts"]);
  assert(
    only.mode === "selected" &&
      only.tests.includes("smoke-tests/test-added-2766.ts") &&
      only.tests.every(
        (t) =>
          t === "smoke-tests/test-added-2766.ts" ||
          floor.tests.includes(t) ||
          only.alwaysRun.includes(t),
      ),
    `#2766 a change whose only touched file is a new test selects that file, and nothing but the standing dynamic-import floor and the always-run set beside it (got ${only.mode}/${JSON.stringify(only.tests)})`,
  );
  // AC3 — the reason for a new test whose reach the graph cannot judge is the reason
  // the graph already emits for an untrusted node, naming the doubtful file. Written
  // from pieces so this gate is not itself an exact namer of the module it selects on.
  const dynMod = `src/${"loader"}.ts`;
  write(
    "smoke-tests/test-added-dyn-2766.ts",
    `import { load } from "../${dynMod}";\nvoid load;\n`,
  );
  const dyn = sel([dynMod, "smoke-tests/test-added-dyn-2766.ts"]);
  assert(
    dyn.mode === "full" && dyn.fallbackReason === `non-literal-specifier:${dynMod}`,
    `#2766 a new test that reaches a non-literal dynamic import falls back with the graph's own reason, naming it (got ${dyn.mode}/${dyn.fallbackReason ?? "-"})`,
  );
  // A test name the read tree does not hold keeps its fallback, so a deleted test can
  // never reach verify-loop even when it is named beside a module that selects fine.
  const missing = sel(["src/a.ts", "smoke-tests/test-never-written-2766.ts"]);
  assert(
    missing.mode === "full" &&
      missing.fallbackReason === "outside-graph:smoke-tests/test-never-written-2766.ts" &&
      missing.tests.length === 0,
    `#2766 a touched test the read tree lacks falls back and is never selected (got ${missing.mode}/${missing.fallbackReason ?? "-"})`,
  );
  rmSync(path.join(ext, "smoke-tests", "test-added-2766.ts"));
  rmSync(path.join(ext, "smoke-tests", "test-added-dyn-2766.ts"));
}

// --- full-suite fallbacks, each with its reason -----------------------------
// #2649 split these: a changed helper is now a graph node (asserted in
// `test-verify-select-classify.ts`), and a markdown module or `agents.json` is
// classified rather than refused. The PRE-#2649 answers are pinned here under the
// switch's off arm, so the escape hatch's behaviour stays an assertion and not a
// reading.
const helper = offArm(() => sel(["smoke-tests/lib/verify-loop.sh"]));
assert(
  helper.mode === "full" && helper.fallbackReason?.startsWith("smoke-test-helper:") === true,
  "with the switch at 0 a change under smoke-tests/lib/ falls back to the full suite",
);
const manifest = offArm(() => sel(["agents.json"]));
assert(
  manifest.mode === "full" && manifest.fallbackReason === "outside-graph:agents.json",
  "with the switch at 0 a file that is not a graph node (agents.json) falls back to the full suite",
);
const prompt = offArm(() => sel(["modules/x.md"]));
assert(
  prompt.mode === "full" && prompt.fallbackReason === "outside-graph:modules/x.md",
  "with the switch at 0 a markdown module change falls back to the full suite",
);
// With the rules ON, the same three paths answer the new way — and `agents.json`
// is configuration, so it still runs everything, under a reason that names it.
assert(
  sel(["agents.json"]).fallbackReason === "config-file:agents.json",
  `agents.json is configuration and falls back with its own reason (got ${sel(["agents.json"]).fallbackReason ?? "-"})`,
);
{
  write("modules/x.md", "# x\n");
  const r = sel(["modules/x.md"]);
  // The selection a text-file change may never exceed: the always-run set, the tests
  // that name the file exactly, and the standing dynamic-import floor (a test that
  // can load anything runs whatever the diff touched). Nothing else.
  // The fixture's dynamic-import floor: `test-nonlit.ts` reaches `src/loader.ts`,
  // whose import call takes a computed name. The floor is anchored on that module,
  // because a change to an unrelated file selects nothing at all — it has no importers.
  const floor = sel(["smoke-tests/test-nonlit.ts"]);
  assert(
    floor.mode === "selected" && floor.tests.includes("smoke-tests/test-nonlit.ts"),
    "a test that reaches a module with a non-literal dynamic import is selected for that module's change",
  );
  assert(
    r.mode === "selected" &&
      r.alwaysRun.length > 0 &&
      r.tests.every(
        (t) => r.alwaysRun.includes(t) || floor.tests.includes(t) || t === "smoke-tests/test-hub2.ts",
      ),
    `a markdown module change selects only the always-run set and tests that reach a dynamic-import node (got ${r.mode}/${r.fallbackReason ?? "-"}/${JSON.stringify(r.tests)})`,
  );
  assert(
    r.mode === "selected" &&
      !r.tests.includes("smoke-tests/test-unrelated.ts") &&
      !r.tests.includes("smoke-tests/test-a.ts"),
    "an unrelated test is not selected for a module change it neither reads nor imports",
  );
}
const orphan = sel(["src/orphan.ts"]);
assert(
  orphan.mode === "full" && orphan.fallbackReason === "no-selected-tests:src/orphan.ts",
  "a module that selects zero tests falls back with no-selected-tests",
);
const loader = sel(["src/loader.ts"]);
assert(
  loader.mode === "full" && loader.fallbackReason === "non-literal-specifier:src/loader.ts",
  "a changed module with a non-literal dynamic import falls back with non-literal-specifier",
);
const hub = sel(["src/leaf.ts"]);
assert(
  hub.mode === "full" && hub.fallbackReason === "non-literal-specifier:src/hub2.ts",
  "a non-literal specifier on the path (hub2 imports leaf) falls back with non-literal-specifier",
);
assert(
  sel([]).mode === "full" && sel([]).fallbackReason === "no-changed-files",
  "an empty change set falls back to the full suite",
);

// --- a non-literal test is always selected, even when unreached -------------
const nonlit = sel(["src/d.ts"]);
assert(
  nonlit.tests.includes("smoke-tests/test-nonlit.ts"),
  "a test with a non-literal dynamic import runs on every selection (its target is unknowable)",
);

// --- the computed always-run set is in every selection ----------------------
// The set is computed from the tree, so a fixture tree's set is its own reader,
// not the shipped repository's ~330 readers carried along.
const computed = textReadingTests(ext);
assert(
  computed.length === 1 && computed[0] === "smoke-tests/test-reader.ts",
  "a selection's always-run set is computed from its own tree, not the shipped one",
);
assert(
  a.mode === "selected" &&
    a.alwaysRun.length === computed.length &&
    computed.every((t) => a.alwaysRun.includes(t)),
  "every selection carries the always-run set computed for its own tree",
);
// The develop plan merges both halves before building the command, so the command
// can only name tests the tree has (the merge is in work-driver-verify-select-develop).
const command = selectedVerifyCommand([...a.tests, ...a.alwaysRun]);
assert(
  computed.every((t) => command.includes(`"$PWD/${t}"`)),
  "the selected command runs every always-run test of its tree",
);
assert(
  command.includes('"$PWD/smoke-tests/test-a.ts"') &&
    command.startsWith(
      "cd extension && node node_modules/typescript/bin/tsc --noEmit -p tsconfig.smoke-tests.json && bash smoke-tests/lib/verify-loop.sh",
    ),
  "the selected command typechecks the smoke tree, then runs verify-loop on the selected tests",
);

// --- edge extraction ----------------------------------------------------------
assert(
  edgesOf("src/x.ts", "// await import(spec)\nconst s = 'import(y)';\n")?.dynamic === false,
  "a dynamic-import call inside a comment or a string is not a non-literal call",
);
assert(
  edgesOf("src/x.ts", "await import(spec);\n")?.dynamic === true,
  "a dynamic import through a variable is a non-literal call",
);
assert(
  edgesOf("src/x.ts", "const t = `await import(${spec})`;\n")?.dynamic === false,
  "a template literal that quotes import(${…}) is a string, not a call",
);
assert(
  edgesOf("smoke-tests/t.ts", 'import x from "./y.js";\n')?.specifiers.includes("./y.js") === true,
  "a relative specifier is read as written, for the resolver to place",
);
assert(
  edgesOf("smoke-tests/t.ts", 'import chalk from "chalk";\n')?.specifiers.length === 0,
  "a bare package specifier is not an edge",
);

// --- the develop plan: selected by default, the full command under the escape hatch
const repo = mkdtempSync(path.join(tmpdir(), "pi-verify-select-plan-"));
const planFile = (rel: string, text: string) => {
  mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  writeFileSync(path.join(repo, rel), text, "utf8");
};
planFile(".pi/verify-cmd", "cd extension && echo full-suite\n");
planFile(".pi/verify-cmd-fast", "cd extension && echo fast-tier\n");
planFile(".pi/verify-select", "");
planFile("extension/src/a.ts", "export const a = 1;\n");
planFile("extension/smoke-tests/test-a.ts", 'import { a } from "../src/a.ts";\nvoid a;\n');
// The planner needs only a repo root from the cycle context.
const ctx = { repoRoot: repo } as unknown as CycleContext;
const plan = async (env: string | undefined) => {
  const prior = process.env.PI_ENSEMBLE_VERIFY_SELECT;
  if (env === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_VERIFY_SELECT");
  else process.env.PI_ENSEMBLE_VERIFY_SELECT = env;
  try {
    const notes: string[] = [];
    const planned = await planDevelopVerify(
      ctx,
      ["extension/src/a.ts"],
      {},
      undefined,
      () => Promise.resolve({ stdout: "" }),
      notes,
    );
    planned.finish();
    return { cmd: planned.cmd, notes };
  } finally {
    if (prior === undefined) Reflect.deleteProperty(process.env, "PI_ENSEMBLE_VERIFY_SELECT");
    else process.env.PI_ENSEMBLE_VERIFY_SELECT = prior;
  }
};
const selected = await plan(undefined);
assert(
  selected.cmd?.startsWith("cd extension && node node_modules/typescript/bin/tsc") === true &&
    selected.notes.some((n) => n.startsWith("verify selection ran")),
  "the develop plan runs the selected command for a src change, and says so in its notes",
);
const escaped = await plan("0");
assert(
  escaped.cmd === "cd extension && echo full-suite" &&
    escaped.notes.some((n) => n.includes("PI_ENSEMBLE_VERIFY_SELECT=0")),
  "PI_ENSEMBLE_VERIFY_SELECT=0 restores the full .pi/verify-cmd exactly",
);
// Without the opt-in file the develop round is the pre-#1647 one: the full command, and no selection note.
rmSync(path.join(repo, ".pi", "verify-select"));
const notOptedIn = await plan(undefined);
assert(
  notOptedIn.cmd === "cd extension && echo full-suite" && notOptedIn.notes.length === 0,
  "a project without .pi/verify-select gets the full develop command with no selection note",
);
planFile(".pi/verify-select", "");

rmSync(repo, { recursive: true, force: true });
rmSync(root, { recursive: true, force: true });
process.exit(exit);
