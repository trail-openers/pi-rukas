/**
 * smoke-tests/test-lean-direct-candidates — the direct step's candidates, final child and fallback.
 *
 * `runDirectAttempt` is driven over a real temp repository with real worktrees and real git. Only the
 * model is faked: each developer child is a function that writes what the case says into the tree it
 * was given. The cases are the design's "Done when" list: three candidates and one final child, the
 * shipped head, the fallback to the first competing candidate, no candidate tree or branch left behind
 * (also after a throw), a killed visit's leftovers removed at entry, and one build round billed per visit.
 */
import assert from "node:assert";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import {
  DIRECT_CANDIDATES,
  candidateBranch,
  candidateName,
  candidatesDir,
} from "../src/lean-direct-candidates.ts";
import { DIRECT_FELL_EMPTY, runDirectAttempt } from "../src/lean-direct-step.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import { headSha } from "../src/lean/build-git.ts";
import { MAX_BUILD_ATTEMPTS } from "../src/lean/machine.ts";
import { parsePiSpec, renderPiSpec } from "../src/lean/spec.ts";
import type { PiSpec } from "../src/lean/spec.ts";
import {
  ensureSpecifyWorktreeWithProvision,
  specifyBranch,
  specifyWorktreePath,
} from "../src/lean/specify-tree.ts";
import type { DispatchResult, DispatchSpec } from "../src/types.ts";
import { withEnv } from "./lib/env-scope.ts";
import { onGitEnv, spawnGit } from "./lib/lean-direct-git.ts";
import { originRepo } from "./lib/lean-seed-fixtures.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert: check, failures } = makeAssert();
const ISSUE = 2777;
const NOW = 1700000000000;

/** What a case's fake children do: the file each candidate writes (by number), and what the final child writes. */
interface Script {
  candidates: Record<number, Record<string, string>>;
  final: Record<string, string>;
  /** Candidate numbers whose child throws instead of answering. */
  throwing?: number[];
  /** Candidate numbers whose child commits its own work, against its brief. */
  committing?: number[];
  /** The final child was cut off after it wrote `final`. */
  finalCut?: boolean;
}

/** A finished run's facts, read back from git and from the step's verdict. */
interface Visit {
  kind: string;
  head?: string;
  reason?: string;
  dispatches: number;
  finalPrompt?: string;
  prompts: { cwd: string; prompt: string; scratch?: string }[];
  leftovers: string[];
}

const answer = (ok: boolean): DispatchResult =>
  ({ role: "developer", ok, text: "done", toolUses: [], stopReason: "end_turn" }) as DispatchResult;

/** Each lean-direct tree or branch of this issue that still exists in the repository. */
function leftoversOf(repoRoot: string): string[] {
  const trees = spawnGit(repoRoot, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((l) => l.startsWith("worktree ") && l.includes(candidatesDir(ISSUE)));
  const branches = spawnGit(repoRoot, "branch", "--list", `lean/issue-${String(ISSUE)}-candidate-*`)
    .split("\n")
    .filter((b) => b.trim() !== "");
  return [...trees, ...branches];
}

/** Drive one visit: provision the run's own tree at the base, then run the step over the fake children. */
async function visit(
  repoRoot: string,
  baseSha: string,
  script: Script,
  opts: { buildAttempts?: number; beforeStep?: () => Promise<void>; ensureFails?: number } = {},
): Promise<Visit> {
  const branch = specifyBranch("", ISSUE);
  const own = await ensureSpecifyWorktreeWithProvision(execp, {
    repoRoot,
    issue: ISSUE,
    fromRef: baseSha,
    branch,
    allowAheadOfBase: true,
  });
  const headBefore = await headSha(execp, own.wt);
  await opts.beforeStep?.();
  const prompts: { cwd: string; prompt: string; scratch?: string }[] = [];
  const parsed = parsePiSpec(
    renderPiSpec({
      problem: "Add a retry helper for transient failures.",
      size: "S",
      criteria: [{ id: "AC1", text: "retries once", verify: "test" }],
    } as PiSpec),
  );
  if (!parsed.ok) throw new Error(`spec did not parse: ${parsed.reason}`);
  const deps: DirectStepDeps = {
    exec: (cmd, o) => execp(cmd, o ?? {}),
    ensureTree: (o) => {
      if (opts.ensureFails !== undefined && o.name === candidateName(ISSUE, opts.ensureFails))
        return Promise.reject(new Error("the candidate tree could not be made"));
      return ensureSpecifyWorktreeWithProvision(execp, o);
    },
    configure: async () => ({ verify: {} }),
    arm: () => ({ opts: {}, fired: () => undefined }),
    dispatch: async (spec: DispatchSpec, o) => {
      prompts.push({ cwd: spec.cwd ?? "", prompt: spec.prompt, scratch: o.writeFence?.scratch });
      const k = /-candidates\/(\d+)$/.exec(spec.cwd ?? "")?.[1];
      if (k === undefined) {
        for (const [rel, text] of Object.entries(script.final)) write(spec.cwd ?? "", rel, text);
        return answer(script.finalCut !== true);
      }
      const n = Number(k);
      for (const [rel, text] of Object.entries(script.candidates[n] ?? {}))
        write(spec.cwd ?? "", rel, text);
      if (script.committing?.includes(n)) {
        spawnGit(spec.cwd ?? "", "add", "-A");
        spawnGit(spec.cwd ?? "", "commit", "-q", "-m", "its own commit");
      }
      if (script.throwing?.includes(n)) throw new Error("the child died");
      return answer(true);
    },
    buildAttempts: opts.buildAttempts ?? 1,
    maxBuildAttempts: MAX_BUILD_ATTEMPTS,
  };
  const verdict = await runDirectAttempt(
    {
      repoRoot,
      issue: ISSUE,
      exec: deps.exec,
      now: () => NOW,
      run: { branch, baseSha, deadlineMs: undefined, notConfigured: true },
    },
    deps,
    own.wt,
    headBefore,
    parsed.spec,
  );
  return {
    kind: verdict.kind,
    ...(verdict.head === undefined ? {} : { head: verdict.head }),
    ...(verdict.reason === undefined ? {} : { reason: verdict.reason }),
    dispatches: verdict.dispatches?.length ?? 0,
    finalPrompt: prompts.find((p) => p.cwd === own.wt)?.prompt,
    prompts,
    leftovers: leftoversOf(repoRoot),
  };
}

function write(dir: string, rel: string, text: string): void {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text, "utf8");
}

const candidateCwds = (v: Visit) => v.prompts.filter((p) => p.cwd !== "").map((p) => p.cwd);

await withEnv(onGitEnv(), async () => {
  // (1) Three candidates, each on its own tree, then the final child in the run's own tree: the final
  // child's change is what ships, and nothing a candidate made is left behind.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, {
        candidates: {
          1: { "src/c1.ts": "export const c1 = 1;\n" },
          2: { "src/c2.ts": "x\n" },
          3: { "src/c3.ts": "x\n" },
        },
        final: { "src/final.ts": "export const final = 1;\n" },
      });
      check(v.kind === "delivered", `(1) the step delivers (${v.kind}, ${String(v.reason)})`);
      check(
        v.dispatches === DIRECT_CANDIDATES + 1,
        `(1) three candidates and one final child (${v.dispatches})`,
      );
      const cw = candidateCwds(v);
      check(
        cw.length === DIRECT_CANDIDATES + 1 && new Set(cw).size === DIRECT_CANDIDATES + 1,
        `(1) each child has its own tree (${cw.length} distinct)`,
      );
      for (let k = 1; k <= DIRECT_CANDIDATES; k++)
        check(
          cw.some((c) => c.endsWith(candidateName(ISSUE, k))),
          `(1) candidate ${String(k)} worked in its own named tree`,
        );
      check(
        v.finalPrompt !== undefined &&
          [1, 2, 3].every((k) => (v.finalPrompt ?? "").includes(candidateBranch(ISSUE, k))),
        "(1) the final child's brief names every candidate branch",
      );
      const scratch = v.prompts.find((p) => p.prompt === v.finalPrompt)?.scratch ?? "";
      const trees = v.prompts.filter((p) => p.prompt !== v.finalPrompt);
      check(
        scratch !== "" && trees.every((t) => t.cwd.startsWith(`${scratch}/`)),
        "(1) the final child may write in every candidate tree: they are in its scratch directory",
      );
      check(
        trees.every((t) => t.scratch !== scratch),
        "(1) a candidate may not write in the other candidates' trees",
      );
      check(
        v.head !== undefined &&
          spawnGit(repo.repoRoot, "show", `${v.head}:src/final.ts`).includes("final"),
        "(1) the shipped head carries the final child's change",
      );
      check(
        v.leftovers.length === 0,
        `(1) no candidate tree or branch left (${v.leftovers.join(", ")})`,
      );
    } finally {
      repo.dispose();
    }
  }

  // (1b) A candidate that committed its own work leaves a clean tree, and still competes.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, {
        candidates: { 2: { "src/c2.ts": "export const c2 = 1;\n" } },
        committing: [2],
        final: {},
      });
      check(
        v.head !== undefined &&
          spawnGit(repo.repoRoot, "show", `${v.head}:src/c2.ts`).includes("c2"),
        `(1b) work a candidate committed itself ships (${v.kind}, ${String(v.reason)})`,
      );
    } finally {
      repo.dispose();
    }
  }

  // (1c) A final child cut off half way decided nothing, and a killed visit's leftovers do not ship.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(
        repo.repoRoot,
        base,
        {
          candidates: { 1: { "src/c1.ts": "export const c1 = 1;\n" } },
          final: { "src/half.ts": "export const half =" },
          finalCut: true,
        },
        {
          beforeStep: async () => {
            const own = specifyWorktreePath(repo.repoRoot, ISSUE);
            write(own, "src/leftover.ts", "x\n");
            write(own, "src/a.ts", "broken\n");
          },
        },
      );
      const files = spawnGit(repo.repoRoot, "diff", "--name-only", base, v.head ?? base).trim();
      check(files === "src/c1.ts", `(1c) only the first candidate's change ships (${files})`);
    } finally {
      repo.dispose();
    }
  }

  // (2) The final child kept no source change: the first competing candidate's content ships.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, {
        candidates: {
          1: {},
          2: { "src/c2.ts": "export const c2 = 2;\n" },
          3: { "src/c3.ts": "x\n" },
        },
        final: {},
      });
      check(v.kind === "delivered", `(2) the fallback delivers (${v.kind})`);
      const files =
        v.head === undefined ? "" : spawnGit(repo.repoRoot, "ls-tree", "-r", "--name-only", v.head);
      check(
        files.split("\n").includes("src/c2.ts") && !files.split("\n").includes("src/c3.ts"),
        "(2) the first candidate that competes stands in: candidate 2's file ships, candidate 3's does not",
      );
      check(v.leftovers.length === 0, "(2) the fallback leaves no candidate tree or branch");
    } finally {
      repo.dispose();
    }
  }

  // (3) No candidate changes anything: the step falls through as the empty attempt, with no final child.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, { candidates: {}, final: {} });
      check(
        v.kind === "fell-through" && v.reason === DIRECT_FELL_EMPTY,
        `(3) no candidate, no delivery (${v.kind}, ${String(v.reason)})`,
      );
      check(v.dispatches === DIRECT_CANDIDATES, `(3) no final child is bought (${v.dispatches})`);
      check(v.leftovers.length === 0, "(3) the empty visit leaves no candidate tree or branch");
    } finally {
      repo.dispose();
    }
  }

  // (4) A candidate whose child dies still competes with what it wrote; a tree that cannot be made
  // throws, and the visit still leaves no candidate tree or branch behind.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const died = await visit(repo.repoRoot, base, {
        candidates: {
          1: { "src/c1.ts": "export const c1 = 1;\n" },
          2: { "src/c2.ts": "x\n" },
          3: { "src/c3.ts": "x\n" },
        },
        final: {},
        throwing: [2],
      });
      check(
        died.kind === "delivered" && (died.finalPrompt ?? "").includes(candidateBranch(ISSUE, 2)),
        `(4) a child that died with work on its tree still competes (${died.kind})`,
      );
      check(died.leftovers.length === 0, "(4) a died child leaves no candidate tree or branch");
      let threw = false;
      try {
        await visit(repo.repoRoot, base, { candidates: {}, final: {} }, { ensureFails: 2 });
      } catch {
        threw = true;
      }
      check(threw, "(4) a candidate tree that cannot be made throws out of the step");
      check(
        leftoversOf(repo.repoRoot).length === 0,
        "(4) and the throw leaves no candidate tree or branch",
      );
    } finally {
      repo.dispose();
    }
  }

  // (5) A killed earlier visit's candidate tree is removed at entry, and this visit runs on a clean slate.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(
        repo.repoRoot,
        base,
        {
          candidates: { 1: { "src/c1.ts": "export const c1 = 1;\n" } },
          final: { "src/final.ts": "x\n" },
        },
        {
          beforeStep: async () => {
            await ensureSpecifyWorktreeWithProvision(execp, {
              repoRoot: repo.repoRoot,
              issue: ISSUE,
              fromRef: base,
              branch: candidateBranch(ISSUE, 1),
              name: candidateName(ISSUE, 1),
            });
          },
        },
      );
      check(
        v.kind === "delivered",
        `(5) a visit over a killed visit's leftover delivers (${v.kind})`,
      );
      check(v.leftovers.length === 0, "(5) and leaves nothing behind");
    } finally {
      repo.dispose();
    }
  }

  // (6) One build round per visit: the purse check is the table's counter, not this step's dispatches.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const spent = await visit(
        repo.repoRoot,
        base,
        { candidates: {}, final: {} },
        { buildAttempts: MAX_BUILD_ATTEMPTS },
      );
      check(
        spent.kind === "fell-through" && spent.dispatches === 0,
        "(6) a spent purse buys no child",
      );
    } finally {
      repo.dispose();
    }
  }
});

check(DIRECT_CANDIDATES === 3, "(0) the design names three candidates");
console.log(failures() === 0 ? "✓ test-lean-direct-candidates" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);
