#!/usr/bin/env bun
/**
 * #2679 — the environment fault through the WHOLE develop gate, and what the
 * off arm of `PI_ENSEMBLE_VERIFY_ENV_FAULT` is required not to do.
 *
 * The unit-level pins (`test-verify-env-fault.ts`,
 * `test-verify-env-fault-switch.ts`) check each function on a hand-built
 * input. This file checks the chain: a real two-workstream cycle whose project
 * verify command prints pytest's all-modules-import-error shape must park as
 * `verify-env:develop` at the gate, and must park as `verify-failed:develop`
 * with the base's sentinel reason when the switch is off — the byte-identical
 * base behaviour the switch owes the operator.
 *
 * The fault is produced by the project's own command, not by a stubbed
 * classifier: `.pi/verify-cmd` runs in each worktree and again on the
 * consolidated tree, and its stderr is the bytes the reporter reads. So the
 * evidence in the assertions is the gate's own output, and the off-arm control
 * fails if the switch is ignored anywhere in the chain.
 *
 * Offline: temp git repos, one `sh -c printf` as the project command.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DriverContext } from "../src/work-driver-context.ts";
import {
  VERIFY_ENV_FAULT_LABEL,
  isVerifyEnvFaultFailure,
} from "../src/work-driver-verify-env-fault.ts";
import {
  developVerifyCap,
  plainVerifyFailure,
} from "../src/work-develop-verify-failure.ts";
import { VERIFY_ENV_FAULT_ENV } from "../src/work-driver-verify-env-fault-switch.ts";

/**
 * The base's handoff wording for a stream that named no check. The off arm
 * must reproduce it: this cycle exists because that sentence indicted a change
 * nobody had run, and the arm the operator falls back to has to answer the way
 * the base answered.
 */
const NO_SPECIFIC_ASSERTION_SENTENCE = "no specific assertion could be extracted";
import { verifyStepOutcome } from "../src/work-driver-verify.ts";
import { gitTestEnv } from "./lib/git-test-env.ts";
import { withEnv } from "./lib/verify-pytest-switch.ts";
import { commitIn, fixture } from "./test-work-driver-verify-consolidated.ts";

gitTestEnv();
// The frontend-only classifier must not skip the chain this test depends on.
process.env.PI_ENSEMBLE_FRONTEND_ONLY_GLOBS = "";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const root = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "pi-ens-2679-gate-"));

/**
 * The field shape: pytest collected the suite and imported nothing. Every line
 * is a collection ERROR (not a test row), all with the same message, and no
 * `FAILED`/`✗` row anywhere — so a classifier reading rows alone extracts
 * nothing and used to print its "no specific failing line" sentinel. Three
 * modules, because the fault's own bar asks for at least that many import
 * errors: a two-module stream is the shape the arm deliberately declines to
 * name, and a fixture under the bar would judge nothing.
 */
const IMPORT_ERROR = [
  "==================================== ERRORS ====================================",
  "_______________________ ERROR collecting tests/test_a.py _______________________",
  "ImportError while importing test module '/w/tests/test_a.py'.",
  "E   ModuleNotFoundError: No module named 'pymodbus'",
  "_______________________ ERROR collecting tests/test_b.py _______________________",
  "ImportError while importing test module '/w/tests/test_b.py'.",
  "E   ModuleNotFoundError: No module named 'pymodbus'",
  "_______________________ ERROR collecting tests/test_c.py _______________________",
  "ImportError while importing test module '/w/tests/test_c.py'.",
  "E   ModuleNotFoundError: No module named 'pymodbus'",
  "!!!!!!!!!!!!!!!!!!! Interrupted: 3 errors during collection !!!!!!!!!!!!!!!!!!!!",
  "3 errors in 0.42s",
].join("\n");

/** Write a project verify command that prints `stream` on stderr and exits 1. */
function installFailingVerifyCmd(repo: string, stream: string): void {
  const b64 = Buffer.from(stream, "utf8").toString("base64");
  writeFileSync(
    path.join(repo, ".pi", "verify-cmd"),
    `sh -c "printf '%s' '${b64}' | base64 -d 1>&2; exit 1"\n`,
  );
}

interface GateOutcome {
  ok: boolean;
  failures: string[];
  notes: string[];
}

/**
 * One full develop gate over the cycle's own worktrees. The state carries the
 * fixture's REAL base sha: the diff-existence gate runs first, and a state
 * with no base makes every worktree look empty, so the run would be judged for
 * the wrong reason and the assertions would describe a different gate.
 */
async function gate(repo: string, issue: number, f: { baseSha: string; worktrees: Record<string, string> }) {
  let s = (await import("../src/workflow-state.ts")).initialState(issue, 1_000_000);
  s = {
    ...s,
    pipelineState: {
      ...s.pipelineState,
      branchName: `feature/issue-${issue}`,
      baseSha: f.baseSha,
      worktrees: f.worktrees,
      workstreams: Object.fromEntries(
        Object.keys(f.worktrees).map((id) => [id, { id, scope: `scope ${id}`, paths: [], outOfScope: [] }]),
      ),
    },
  };
  const ctx = {
    host: { sendUserMessage: () => {} } as never,
    repoRoot: repo,
    issue,
  } as unknown as DriverContext;
  return (await verifyStepOutcome(ctx, s, "develop")) as GateOutcome;
}

/** Commit one file in each worktree so the gate has work to judge. */
async function commitWork(worktrees: Record<string, string>) {
  for (const [id, wt] of Object.entries(worktrees)) {
    writeFileSync(path.join(wt, `${id}.txt`), `${id}\n`);
    await commitIn(wt, `task-${id}`);
  }
}

try {
  // ─────────────────────────────────────────────────────────────────────────
  // 1. The fault reaches the cap through the chain: develop parks verify-env.
  {
    const f = await fixture(root, "on-arm", ["a", "b"], {
      "file-a.ts": "export const a = 1;\n",
      "file-b.ts": "export const b = 2;\n",
    });
    installFailingVerifyCmd(f.repo, IMPORT_ERROR);
    await commitWork(f.worktrees);

    const g = await withEnv(VERIFY_ENV_FAULT_ENV, undefined, () =>
      gate(f.repo, 2679, f),
    );
    assert(!g.ok, `AC2/AC3: the import-fault cycle does not pass its gate (ok=${g.ok})`);
    const all = [...g.failures, ...g.notes].join("\n");
    assert(
      all.includes(VERIFY_ENV_FAULT_LABEL),
      `AC2: the gate's own output carries the named fault (got: ${all.slice(0, 300)})`,
    );
    assert(
      !/no specific failing line could be extracted/.test(all),
      "AC2: the base's sentinel is gone for this shape",
    );
    // What the develop gate owes this shape, in its own vocabulary: every
    // failure string is a no-verdict entry (so `verifyCapFor` cannot fall
    // through to `verify-failed:develop`, the one cap that blames the diff and
    // buys a corrective round), and at least one is the named fault.
    assert(
      g.failures.every((fl) => isVerifyEnvFaultFailure(fl)),
      `AC3: every develop failure is a no-verdict entry — none can read as a code verdict (${g.failures.map((f) => f.slice(0, 60)).join(" || ")})`,
    );
    assert(
      g.failures.every((fl) => !/no specific failing line could be extracted/.test(fl)),
      "AC3: no failure carries the base's sentinel",
    );
    // The per-worktree leg is a SEPARATE producer of this shape: each worktree's
    // own run is judged on its own bytes, and an unlabelled entry there would
    // reach the cap router as a code verdict and spend a corrective round on a
    // diff nobody ran. The consolidated pass does not excuse it (#1005), so an
    // unlabelled per-worktree fault would also decide the cap on its own.
    assert(
      g.notes.filter((n) => n.includes(VERIFY_ENV_FAULT_LABEL)).length >= 2,
      `the per-worktree leg labels its own faults (labelled notes: ${g.notes.filter((n) => n.includes(VERIFY_ENV_FAULT_LABEL)).length})`,
    );
    assert(
      developVerifyCap(g) === "verify-env:develop",
      `AC3: the gate's own cap computation raises verify-env:develop (got ${developVerifyCap(g)})`,
    );
    assert(
      plainVerifyFailure(g) === false,
      "AC3: the fault does not raise the plain verify-failed:develop cap a corrective round answers",
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 2. The off arm: the same cycle, the same bytes, the base's shape.
  {
    const f = await fixture(root, "off-arm", ["a", "b"], {
      "file-a.ts": "export const a = 1;\n",
      "file-b.ts": "export const b = 2;\n",
    });
    installFailingVerifyCmd(f.repo, IMPORT_ERROR);
    await commitWork(f.worktrees);

    const g = await withEnv(VERIFY_ENV_FAULT_ENV, "0", () => gate(f.repo, 2680, f));
    const all = [...g.failures, ...g.notes].join("\n");
    assert(!g.ok, "AC5: the off arm still refuses the failing cycle — a switch never opens a gate");
    assert(
      !all.includes(VERIFY_ENV_FAULT_LABEL),
      "AC5: with the switch off the fault's label never appears",
    );
    // The base's OWN sentence for this shape, not merely "a verify failure":
    // the whole point of the arm is that the base read this stream as a code
    // verdict whose failing line it could not name. An assertion that accepted
    // any verify-failure string would stay green if the off arm lost the
    // classifier's wording altogether.
    assert(
      all.includes(NO_SPECIFIC_ASSERTION_SENTENCE),
      `AC5: the off arm reproduces the base's handoff sentence verbatim (got: ${all.slice(0, 300)})`,
    );
    assert(
      developVerifyCap(g) === "verify-failed:develop",
      `AC5: the off arm parks the base's cap, not the fault's (got ${developVerifyCap(g)})`,
    );
  }

  // ─────────────────────────────────────────────────────────────────────────
  // 3. A real red row beside the import errors is still a code verdict: the
  //    fault must never swallow a failure the run actually reported.
  {
    const f = await fixture(root, "red-row", ["a", "b"], {
      "file-a.ts": "export const a = 1;\n",
      "file-b.ts": "export const b = 2;\n",
    });
    installFailingVerifyCmd(
      f.repo,
      `${IMPORT_ERROR}\nFAILED tests/test_z.py::test_z - assert 1 == 2`,
    );
    await commitWork(f.worktrees);

    const g = await withEnv(VERIFY_ENV_FAULT_ENV, undefined, () =>
      gate(f.repo, 2681, f),
    );
    const all = [...g.failures, ...g.notes].join("\n");
    assert(!g.ok, "a red row still fails the gate");
    assert(
      !all.includes(VERIFY_ENV_FAULT_LABEL),
      "AC3: one real failing row keeps the classifier's verdict, not the fault",
    );
    assert(
      /test_z/.test(all),
      `AC3: the red row the run reported is still in the evidence (got: ${all.slice(0, 300)})`,
    );
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

process.exit(exit);
