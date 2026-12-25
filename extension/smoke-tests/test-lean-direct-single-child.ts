/**
 * smoke-tests/test-lean-direct-single-child — the direct step's one developer child, its fold and its fall-through.
 *
 * `runDirectAttempt` is driven over a real temp repository with real worktrees and real git. Only the
 * model is faked: the developer child is a function that writes what the case says into the tree it was
 * given. The cases: one child is dispatched into the run's own tree and its work ships; a child with no
 * source change falls through as the empty attempt; a child that died with work on its tree still ships;
 * a child that committed its own work still ships; a spent purse buys no child.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execp } from "../src/exec.ts";
import { DIRECT_FELL_EMPTY, runDirectAttempt } from "../src/lean-direct-step.ts";
import type { DirectStepDeps } from "../src/lean-direct-step.ts";
import { DIRECT_PROMPT_LEAD } from "../src/lean-direct-prompt.ts";
import { headSha } from "../src/lean/build-git.ts";
import { MAX_BUILD_ATTEMPTS } from "../src/lean/machine.ts";
import { parsePiSpec, renderPiSpec } from "../src/lean/spec.ts";
import type { PiSpec } from "../src/lean/spec.ts";
import { ensureSpecifyWorktreeWithProvision, specifyBranch } from "../src/lean/specify-tree.ts";
import type { DispatchResult, DispatchSpec } from "../src/types.ts";
import { withEnv } from "./lib/env-scope.ts";
import { onGitEnv, spawnGit } from "./lib/lean-direct-git.ts";
import { originRepo } from "./lib/lean-seed-fixtures.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";

const { assert: check, failures } = makeAssert();
const ISSUE = 2777;
const NOW = 1700000000000;

/** What the case's fake child does to the tree it is given. */
interface Script {
  /** Files the child writes. */
  writes: Record<string, string>;
  /** The child dies after it wrote. */
  throws?: boolean;
  /** The child commits its own work, against its brief. */
  commits?: boolean;
}

/** A finished visit, read back from the step's verdict and the fake child's record. */
interface Visit {
  kind: string;
  head?: string;
  reason?: string;
  dispatches: number;
  cwds: string[];
  prompts: string[];
  cleanAtDispatch: boolean;
}

const answer = (ok: boolean): DispatchResult =>
  ({ role: "developer", ok, text: "done", toolUses: [], stopReason: "end_turn" }) as DispatchResult;

function write(dir: string, rel: string, text: string): void {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text, "utf8");
}

/** Drive one visit: provision the run's own tree at the base, then run the step over the fake child. */
async function visit(
  repoRoot: string,
  baseSha: string,
  script: Script,
  opts: { buildAttempts?: number } = {},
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
  const record: Visit = {
    kind: "",
    dispatches: 0,
    cwds: [],
    prompts: [],
    cleanAtDispatch: true,
  };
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
    ensureTree: (o) => ensureSpecifyWorktreeWithProvision(execp, o),
    configure: async () => ({ verify: {} }),
    arm: () => ({ opts: {}, fired: () => undefined }),
    dispatch: async (spec: DispatchSpec) => {
      record.dispatches++;
      record.cwds.push(spec.cwd ?? "");
      record.prompts.push(spec.prompt);
      // The step puts the run's tree at the base before the child starts: nothing is left in it.
      record.cleanAtDispatch =
        record.cleanAtDispatch &&
        spawnGit(spec.cwd ?? "", "status", "--porcelain") === "" &&
        spawnGit(spec.cwd ?? "", "rev-parse", "HEAD") === headBefore;
      for (const [rel, text] of Object.entries(script.writes)) write(spec.cwd ?? "", rel, text);
      if (script.commits === true) {
        spawnGit(spec.cwd ?? "", "add", "-A");
        spawnGit(spec.cwd ?? "", "commit", "-q", "-m", "its own commit");
      }
      if (script.throws === true) throw new Error("the child died");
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
    ...record,
    kind: verdict.kind,
    ...(verdict.head === undefined ? {} : { head: verdict.head }),
    ...(verdict.reason === undefined ? {} : { reason: verdict.reason }),
  };
}

await withEnv(onGitEnv(), async () => {
  // (1) One child, in the run's own tree, and its work ships.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, {
        writes: { "src/retry.ts": "export const retry = 1;\n" },
      });
      check(v.kind === "delivered", `(1) the step delivers (${v.kind}, ${String(v.reason)})`);
      check(v.dispatches === 1, `(1) exactly one child is dispatched (${String(v.dispatches)})`);
      check(
        v.cwds.length === 1 && v.cwds[0]?.endsWith(".worktrees/lean-2777") === true,
        `(1) the child works in the run's own tree (${v.cwds.join(", ")})`,
      );
      check(
        v.prompts[0]?.includes(DIRECT_PROMPT_LEAD) === true,
        "(1) the child gets the direct brief",
      );
      check(v.cleanAtDispatch, "(1) the child starts on a clean tree at the base");
      const files = v.head === undefined ? "" : spawnGit(repo.repoRoot, "ls-tree", "-r", "--name-only", v.head);
      check(files.split("\n").includes("src/retry.ts"), "(1) the child's source ships");
    } finally {
      repo.dispose();
    }
  }

  // (2) A child that kept no source change falls through as the empty attempt.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, { writes: {} });
      check(
        v.kind === "fell-through" && v.reason === DIRECT_FELL_EMPTY,
        `(2) a child with no source change falls through (${v.kind}, ${String(v.reason)})`,
      );
      check(v.dispatches === 1, "(2) the one child was still the only dispatch");
    } finally {
      repo.dispose();
    }
  }

  // (3) A child that died with work on its tree still ships what it wrote.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, {
        writes: { "src/half.ts": "export const half = 1;\n" },
        throws: true,
      });
      check(v.kind === "delivered", `(3) a dead child with work still ships (${v.kind})`);
      const files = v.head === undefined ? "" : spawnGit(repo.repoRoot, "ls-tree", "-r", "--name-only", v.head);
      check(files.split("\n").includes("src/half.ts"), "(3) the work it left is the delivered change");
    } finally {
      repo.dispose();
    }
  }

  // (4) A child that committed its own work still ships it.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const v = await visit(repo.repoRoot, base, {
        writes: { "src/own.ts": "export const own = 1;\n" },
        commits: true,
      });
      const files = v.head === undefined ? "" : spawnGit(repo.repoRoot, "ls-tree", "-r", "--name-only", v.head);
      check(
        v.kind === "delivered" && files.split("\n").includes("src/own.ts"),
        `(4) work a child committed itself ships (${v.kind})`,
      );
    } finally {
      repo.dispose();
    }
  }

  // (5) The run's build purse is spent: the step buys no child.
  {
    const repo = originRepo({ files: { "src/a.ts": "export const a = 1;\n" } });
    try {
      const base = spawnGit(repo.repoRoot, "rev-parse", "HEAD");
      const spent = await visit(repo.repoRoot, base, { writes: {} }, { buildAttempts: MAX_BUILD_ATTEMPTS });
      check(
        spent.kind === "fell-through" && spent.dispatches === 0,
        "(5) a spent purse buys no child",
      );
    } finally {
      repo.dispose();
    }
  }
});

console.log(failures() === 0 ? "✓ test-lean-direct-single-child" : "FAILURES");
process.exit(failures() === 0 ? 0 : 1);
