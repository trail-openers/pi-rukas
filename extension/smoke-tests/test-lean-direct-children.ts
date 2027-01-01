/**
 * smoke-tests/test-lean-direct-children — the direct step's two developer children, their fold and fall-through.
 *
 * `runDirectAttempt` is driven over a real temp repository with real worktrees and real git. Only the
 * model is faked: each developer child is a function that writes what the case says into the tree it was
 * given. The cases: the first child and then the finisher, in that order, in the run's own tree, and the
 * fold ships what they leave; the finisher sees the first child's tree; a dead finisher keeps the first
 * child's work; a first child with no change is finished; a first child's checkpoint commit stays on HEAD
 * for the finisher; a child with no source change at all falls through; a spent purse buys no child; a file the
 * first child moved is gone from its old path; a finisher that loses the first child's work gives it back;
 * two children that could not run are an error, not an empty attempt.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DIRECT_FINISHER_LEAD, DIRECT_PROMPT_LEAD } from "../src/lean-direct-prompt.ts";
import { DIRECT_FELL_EMPTY } from "../src/lean-direct-step.ts";
import { MAX_BUILD_ATTEMPTS } from "../src/lean/machine.ts";
import { withEnv } from "./lib/env-scope.ts";
import { shipped, visit, write } from "./lib/lean-direct-children-harness.ts";
import { onGitEnv, spawnGit } from "./lib/lean-direct-git.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import { originRepo } from "./lib/lean-seed-fixtures.ts";

const { assert: check, failures } = makeAssert();

await withEnv(onGitEnv(), async () => {
  // (1) The first child, then the finisher, each in the run's own tree; the finisher sees the first
  // child's work, and both children's files ship.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, {
        first: { writes: { "src/retry.ts": "export const retry = 1;\n" } },
        finisher: { writes: { "src/more.ts": "export const more = 1;\n" } },
      });
      check(v.kind === "delivered", `(1) the step delivers (${v.kind}, ${String(v.reason)})`);
      check(
        v.dispatches === 2,
        `(1) two children are dispatched in order (${String(v.dispatches)})`,
      );
      check(
        v.cwds.length === 2 && v.cwds.every((c) => c.endsWith(".worktrees/lean-2777")),
        `(1) both work in the run's own tree (${v.cwds.join(", ")})`,
      );
      check(
        v.prompts[0]?.includes(DIRECT_PROMPT_LEAD) === true &&
          v.prompts[1]?.includes(DIRECT_FINISHER_LEAD) === true,
        "(1) the first child gets the direct brief, the second the finisher's",
      );
      check(v.cleanAtDispatch, "(1) the first child starts on a clean tree at the base");
      check(
        v.finisherSaw?.diffHead.includes("src/retry.ts") === true,
        "(1) the finisher sees the first child's work in the tree",
      );
      const files = shipped(repo.repoRoot, v.head);
      check(
        files.includes("src/retry.ts") && files.includes("src/more.ts"),
        "(1) both children's source ships",
      );
    } finally {
      repo.dispose();
    }
  }

  // (2) The first child changed nothing: the finisher does the whole job and it ships.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, {
        first: { writes: {} },
        finisher: { writes: { "src/whole.ts": "export const whole = 1;\n" } },
      });
      check(
        v.kind === "delivered" &&
          v.dispatches === 2 &&
          shipped(repo.repoRoot, v.head).includes("src/whole.ts"),
        `(2) an empty first child is finished and the finisher's work ships (${v.kind}, ${String(v.dispatches)})`,
      );
    } finally {
      repo.dispose();
    }
  }

  // (3) The finisher dies: the first child's work still ships.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, {
        first: { writes: { "src/keep.ts": "export const keep = 1;\n" } },
        finisher: { writes: {}, throws: true },
      });
      check(
        v.kind === "delivered" && shipped(repo.repoRoot, v.head).includes("src/keep.ts"),
        `(3) a dead finisher does not lose the first child's work (${v.kind})`,
      );
    } finally {
      repo.dispose();
    }
  }

  // (4) The first child committed its own work: the finisher keeps that checkpoint on HEAD.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, {
        first: { writes: { "src/own.ts": "export const own = 1;\n" }, commits: true },
      });
      check(
        v.finisherSaw?.head !== base &&
          v.finisherSaw.diffBase.includes("src/own.ts") === true &&
          v.finisherSaw.status === "" &&
          v.finisherSaw.diffHead === "",
        "(4) a self-committed first child reaches the finisher with its checkpoint intact",
      );
      check(
        v.prompts[1]?.includes(DIRECT_FINISHER_LEAD) === false,
        "(4) a checkpoint-only handover does not claim the tree is uncommitted",
      );
      check(
        v.kind === "delivered" && shipped(repo.repoRoot, v.head).includes("src/own.ts"),
        `(4) and its work ships (${v.kind})`,
      );
    } finally {
      repo.dispose();
    }
  }

  // (4b) The first child plants programs git would run: the parent's git calls run neither.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    const planted = mkdtempSync(path.join(tmpdir(), "lean-direct-plant-"));
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, {
        first: {
          writes: { "src/own.ts": "export const own = 1;\n" },
          commits: true,
          plants: path.join(planted, "ran"),
        },
      });
      check(v.plantRan === false, "(4b) a hook or fsmonitor the first child planted never runs");
    } finally {
      rmSync(planted, { recursive: true, force: true });
      repo.dispose();
    }
  }

  // (5) Neither child keeps a source change: the step falls through as the empty attempt.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, { first: { writes: {} } });
      check(
        v.kind === "fell-through" && v.reason === DIRECT_FELL_EMPTY && v.dispatches === 2,
        `(5) no source change from either child falls through (${v.kind}, ${String(v.reason)})`,
      );
    } finally {
      repo.dispose();
    }
  }

  // (6) The run's build purse is spent: the step buys no child.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const spent = await visit(
        repo.repoRoot,
        base,
        { first: { writes: {} } },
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

  // (7) The first child moves a file: the new path ships and the old one is gone.
  {
    const repo = originRepo({
      files: { "src/a.ts": "export const a = 1;\nexport const b = 2;\n" },
    });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, {
        first: { writes: { "src/lib/keep.ts": "" }, git: [["mv", "src/a.ts", "src/lib/a.ts"]] },
      });
      const files = shipped(repo.repoRoot, v.head);
      check(
        files.includes("src/lib/a.ts") && !files.includes("src/a.ts"),
        `(7) a moved file ships once, at its new path (${files.join(", ")})`,
      );
    } finally {
      repo.dispose();
    }
  }

  // (8) The finisher loses the first child's work: it is put back and ships.
  const losses: Record<string, string[][]> = {
    "stashes and is cut": [["stash", "-u"]],
    "stashes, runs the tests and is cut": [
      ["stash", "-u"],
      ["config", "--file", "coverage.xml", "a.b", "c"],
    ],
    "resets the tree": [
      ["reset", "-q", "--hard"],
      ["clean", "-fdq"],
    ],
    "moves the branch off the base": [
      ["checkout", "-q", "--orphan", "elsewhere"],
      ["commit", "-q", "-m", "another history"],
    ],
  };
  for (const [name, git] of Object.entries(losses)) {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, {
        first: { writes: { "src/keep.ts": "export const keep = 1;\n" } },
        finisher: { writes: {}, git, throws: true },
      });
      const files = shipped(repo.repoRoot, v.head);
      check(
        v.kind === "delivered" && files.includes("src/keep.ts") && !files.includes("coverage.xml"),
        `(8) a finisher that ${name} does not lose the first child's work (${v.kind}, ${String(v.reason)})`,
      );
    } finally {
      repo.dispose();
    }
  }

  // (8b) The first child moved the branch behind the base: its tree lacks merged work and never ships.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      write(repo.repoRoot, "src/merged.ts", "export const merged = 1;\n");
      spawnGit(repo.repoRoot, "add", "-A");
      spawnGit(repo.repoRoot, "commit", "-q", "-m", "merged by somebody else");
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, {
        first: { writes: { "notes.txt": "x\n" }, git: [["reset", "-q", "--hard", "HEAD~1"]] },
        finisher: { writes: { "src/own.ts": "export const own = 1;\n" } },
      });
      check(
        v.kind === "fell-through",
        `(8b) a branch moved behind the base ships nothing (${v.kind})`,
      );
    } finally {
      repo.dispose();
    }
  }

  // (9) Neither child could run: the error comes out, and is not called an empty attempt.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const dead = { writes: {}, throws: true };
      const v = await visit(repo.repoRoot, base, { first: dead, finisher: dead });
      check(
        v.kind === "fell-through" && v.died === "the child died",
        `(9) two dead children are an error (${v.kind}, ${String(v.died)})`,
      );
    } finally {
      repo.dispose();
    }
  }

  // (10) A kill after the first child answers stops the finisher and every later fold.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const controller = new AbortController();
      const v = await visit(
        repo.repoRoot,
        base,
        {
          first: { writes: { "src/first.ts": "export const first = 1;\n" } },
          finisher: { writes: { "src/second.ts": "export const second = 1;\n" } },
        },
        { signal: controller.signal, killOnFirst: () => controller.abort() },
      );
      check(v.dispatches === 1, `(10) a killed visit dispatches only the first child (${v.dispatches})`);
      check(
        v.dispatchSignals[0] === controller.signal,
        "(10) the first child receives the run's kill signal",
      );
      check(v.execAfterKill === 0, `(10) a killed visit makes no handover or fold git calls (${v.execAfterKill})`);
      check(v.kind === "fell-through" && v.head === undefined, `(10) a killed visit does not deliver a fold (${v.kind})`);
    } finally {
      repo.dispose();
    }
  }
});

console.log(failures() === 0 ? "✓ test-lean-direct-children" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);
