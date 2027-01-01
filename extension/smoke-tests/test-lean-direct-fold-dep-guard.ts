#!/usr/bin/env bun
/**
 * test-lean-direct-fold-dep-guard — the direct fold refuses a remainder whose kept files
 * reference paths the fold reverted and deleted (#2987).
 *
 * The defect: an off-factory rehearsal at v0.16.0 delivered a draft whose script called a
 * subcommand whose source the fold had reverted — the kept 7 files, the reverted 4, and a head
 * that cannot work. The guard is the cheap reference scan the issue sketches, not a dependency
 * graph: full path or basename anywhere, the module stem in an import position, and the stem as a
 * bare word only outside a test place — all silenced for generic module words and for stems a
 * kept file owns (a test named for its module is convention, not a reference). Only reverted
 * paths the CHILD CREATED count: a reverted path that existed at the base still exists at head.
 * A hit fails the fold the way any other fold failure does — the tree resets and the run falls
 * through — and `PI_ENSEMBLE_LEAN_DIRECT_FOLD_DEP_GUARD=0` delivers the remainder unscanned.
 *
 * Part 1 asks the scan itself. Part 2 drives the real direct step over real git: the seat is a
 * writer of named files, and the assertions are the delivery verdict, the kept set, and no
 * commit left behind on a refusal.
 */
import { readFileSync } from "node:fs";
import { leanDirectFoldDepGuardEnabled } from "../src/lean-direct-fold-dep-guard-switch.ts";
import { directRevertedReferenceHits } from "../src/lean-direct-fold.ts";
import { directDeps, directOutcome } from "../src/lean-direct-handler.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import type { HandlerCtx } from "../src/lean/engine.ts";
import { renderPiSpec } from "../src/lean/spec.ts";
import { ensureSpecifyWorktreeWithProvision } from "../src/lean/specify-tree.ts";
import { withEnv } from "./lib/env-scope.ts";
import { put } from "./lib/lean-direct-fresh.ts";
import { gitExec, spawnGit } from "./lib/lean-direct-git.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { fakeGhDir, originRepo, withStubForge } from "./lib/lean-seed-fixtures.ts";

const { assert, failures } = makeAssert();
const SWITCH = "PI_ENSEMBLE_LEAN_DIRECT_FOLD_DEP_GUARD";
const LOC = { testDir: "tests", testGlob: "*.test.sh" };

// ── Part 1: the scan.
/** Read from a fixed map; `undefined` answers paths the map does not hold. */
const reader =
  (files: Record<string, string>) =>
  (rel: string): string | undefined =>
    files[rel];
const hit = (
  kept: string[],
  reverted: string[],
  files: Record<string, string>,
  verify = LOC,
): boolean => directRevertedReferenceHits(kept, reverted, reader(files), verify).length > 0;

// The reported shape: a kept script names a new source file the fold reverted.
assert(
  hit(["src/runner.rs"], ["src/export_test.rs"], {
    "src/runner.rs": "fn main() {\n  run export_test --all;\n}\n",
  }),
  "(1) a kept file calling a reverted new file by bare name is a hit",
);
// A source file moved into the test directory: its deletion is kept, and does not own the name.
assert(
  hit(["src/use.ts", "src/util.ts"], ["tests/util.ts"], {
    "src/use.ts": 'import { u } from "../tests/util";\n',
  }),
  "(1) a file importing a moved and reverted file is a hit, although the old path's deletion is kept",
);
// The two specific spellings judge every reverted path.
assert(
  hit(["src/a.ts"], ["tools/only/newtool.py"], {
    "src/a.ts": "open('tools/only/newtool.py')\n",
  }),
  "(1) the full relative path is a hit",
);
assert(
  hit(["src/a.ts"], ["tools/only/newtool.py"], { "src/a.ts": "sh newtool.py\n" }),
  "(1) the basename with its extension is a hit",
);
// The convention: a new test named for the kept module it tests is NOT a reference.
assert(
  !hit(["src/retry.ts", "src/index.ts"], ["tests/retry.test.ts"], {
    "src/retry.ts": "export const retry = () => 1;\n",
    "src/index.ts": 'export * from "./retry";\n',
  }),
  "(1) a kept sibling owning the stem owns the word: the test's name is convention",
);
// Without that sibling, an import position naming the reverted file is the defect.
assert(
  hit(["src/index.ts"], ["tests/deep.ts"], {
    "src/index.ts": 'import { d } from "../tests/deep";\n',
  }),
  "(1) an import segment naming a reverted new file with no kept sibling is a hit",
);
// Inside a test place the name is the file's SUBJECT: a bare mention is not a reference...
assert(
  !hit(["src/a.ts"], ["tests/fixtures.ts"], { "src/a.ts": "const fixtures = 1;\n" }),
  "(1) a bare word naming a reverted file inside a test place is not a hit",
);
// ...but an import position still is.
assert(
  hit(["src/a.ts"], ["tests/deep.rs"], { "src/a.ts": "use deep::helper();\n" }),
  "(1) an import verb naming a reverted test-place file is still a hit",
);
// Generic module words and unreadable bytes judge nothing by stem.
assert(
  !hit(["src/app.ts"], ["src/main.spec.ts"], { "src/app.ts": "call main() at startup\n" }),
  "(1) a generic module stem is not a reference",
);
assert(
  !hit(["src/a.sh"], ["src/a_test.rs"], { "src/a.sh": "sh a\n" }),
  "(1) a one-character stem is too weak to reference anything",
);
assert(
  !hit(["src/a.bin"], ["src/export_test.rs"], { "src/a.bin": "export_test\u0000\0data" }),
  "(1) binary bytes are not scanned",
);
// A document may name anything.
assert(
  !hit(["docs/plan.md"], ["src/export_test.rs"], {
    "docs/plan.md": "The plan runs export_test --all via src/export_test.rs.\n",
  }),
  "(1) a kept document naming a reverted file is not a hit",
);

// ── Part 2: the step over real git, both arms.
const ISSUE = 2987;
const ghDir = fakeGhDir(
  renderPiSpec({
    problem: "The exporter is missing.",
    size: "S",
    criteria: [{ id: "AC1", text: "exports the tree", verify: "test" }],
  }),
);

/** One fresh direct step whose seat writes exactly `files` (plus any `baseFiles` at the base). */
async function runWriting(
  files: Record<string, string>,
  baseFiles: Record<string, string> = {},
  protectedPaths: readonly string[] = [],
): Promise<{ kind: string; files: string; ahead: string }> {
  const repository = originRepo({
    workJson: {
      version: 1,
      verify: { fast: "true", test: "sh {file}", roster: "sh roster.sh {report}", ...LOC },
      lean: { protectedPaths },
    },
    files: { "src/retry.ts": "export const retry = () => {};\n", ...baseFiles },
  });
  const { repoRoot } = repository;
  const exec = (cmd: string, o?: Record<string, unknown>) => gitExec(cmd, { ...(o ?? {}) });
  const base = spawnGit(repoRoot, "rev-parse", "main");
  const ctx: HandlerCtx = {
    repoRoot,
    issue: ISSUE,
    exec: exec as HandlerCtx["exec"],
    run: {
      issue: ISSUE,
      version: "test",
      state: "direct",
      baseSha: base,
      branch: "",
      models: {},
      counters: {
        buildAttempts: 1,
        challengeDone: false,
        reviewDone: false,
        ciFixUsed: false,
        repairsSpent: 0,
      },
      steps: [],
    } as unknown as HandlerCtx["run"],
    steps: [],
    stepKey: `${String(ISSUE)}:direct:1`,
    now: () => 1700000001000,
  };
  const deps: DirectStepDeps = {
    ...directDeps(true, repoRoot, ctx),
    review: undefined,
    exec: exec as never,
    ensureTree: (o) => ensureSpecifyWorktreeWithProvision(exec as never, o) as never,
    dispatch: (async (spec) => {
      for (const [rel, text] of Object.entries(files)) put(spec.cwd as string, rel, text);
      return {
        role: spec.role,
        ok: true,
        text: "done",
        toolUses: [],
        ms: 1,
        exitCode: 0,
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 1 },
      };
    }) as DirectStepDeps["dispatch"],
    arm: () => ({ opts: {}, fired: () => undefined }) as never,
  };
  try {
    const outcome = await withStubForge(ghDir, () => directOutcome(ctx, deps));
    const kept =
      outcome.kind === "delivered"
        ? spawnGit(repoRoot, "diff", "--name-only", base, String(outcome.directHead))
        : "";
    const ahead = spawnGit(
      repoRoot,
      "rev-list",
      "--count",
      `lean/issue-${String(ISSUE)}`,
      "--not",
      base,
    );
    return { kind: outcome.kind, files: kept, ahead };
  } finally {
    repository.dispose();
  }
}

/** The seat's whole write set: a new test-name source file and a kept script that calls it. */
const BROKEN_REMAINDER = {
  "src/export_test.rs": "pub fn export_all() {}\n",
  "src/runner.rs": "fn main() {\n  run export_test --all;\n}\n",
};

const on = await withEnv({ [SWITCH]: undefined }, () =>
  runWriting(BROKEN_REMAINDER, {}, ["src/export_test.rs"]),
);
assert(
  on.kind === "fell-through",
  `(2) the remainder that calls a reverted file is not delivered (${on.kind})`,
);
assert(on.ahead === "0", `(2) the refused fold leaves no commit on the branch (${on.ahead})`);

const off = await withEnv({ [SWITCH]: "0" }, () =>
  runWriting(BROKEN_REMAINDER, {}, ["src/export_test.rs"]),
);
assert(
  off.kind === "delivered",
  `(2) off, the fold delivers the remainder unscanned (${off.kind})`,
);
assert(off.files === "src/runner.rs", `(2) and the head holds only the kept file (${off.files})`);

// The healthy shapes ship untouched, guard on.
const healthy = await withEnv({ [SWITCH]: undefined }, () =>
  runWriting({
    "src/retry.ts": "export const retry = () => 1;\n",
    "tests/retry.test.sh": '#!/bin/sh\ngrep -q "=> 1" src/retry.ts\n',
  }),
);
assert(
  healthy.kind === "delivered" &&
    healthy.files === "src/retry.ts\ntests/retry.test.sh",
  `(2) the module and its test both ship (${healthy.kind}, ${healthy.files})`,
);

const imported = await withEnv({ [SWITCH]: undefined }, () =>
  runWriting({
    "tests/deep.ts": "export const d = 1;\n",
    "src/app.ts": 'import { d } from "../tests/deep";\nexport const app = d;\n',
  }, {}, ["tests/deep.ts"]),
);
assert(
  imported.kind === "fell-through",
  `(2) a kept file importing a reverted helper is refused (${imported.kind})`,
);
assert(imported.ahead === "0", `(2) and nothing is left on the branch (${imported.ahead})`);

const baseTest = await withEnv({ [SWITCH]: undefined }, () =>
  runWriting(
    {
      "tests/old.test.sh": "#!/bin/sh\nexit 0\n",
      "src/a.ts": "echo old\n",
    },
    { "tests/old.test.sh": "#!/bin/sh\nexit 1\n" },
    ["tests/old.test.sh"],
  ),
);
assert(
  baseTest.kind === "delivered" && baseTest.files === "src/a.ts",
  `(2) a reverted path that existed at the base is not a dangling reference (${baseTest.kind}, ${baseTest.files})`,
);

const documented = await withEnv({ [SWITCH]: undefined }, () =>
  runWriting({
    "docs/plan.md": "The exporter lives in src/export_test.rs and runs export_test.\n",
    "src/export_test.rs": "pub fn export_all() {}\n",
  }, {}, ["src/export_test.rs"]),
);
assert(
  documented.kind === "delivered" && documented.files === "docs/plan.md",
  `(2) a document naming the reverted file does not refuse the fold (${documented.kind}, ${documented.files})`,
);

// ── Part 3: the knob and the docs row.
for (const [arm, want] of [
  [undefined, true],
  ["0", false],
  ["", true],
  ["1", true],
] as const) {
  await withEnv({ [SWITCH]: arm }, () =>
    assert(
      leanDirectFoldDepGuardEnabled() === want,
      `(3) switch ${String(arm)} reads ${String(want)}`,
    ),
  );
}
const doc = readFileSync(new URL("../../docs/configuration.md", import.meta.url), "utf8");
assert(doc.includes(`\`${SWITCH}\``), "(3) docs/configuration.md carries a row for the switch");

console.log(failures() === 0 ? "✓ test-lean-direct-fold-dep-guard" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);
