/**
 * smoke-tests/test-lean-direct-proof-review-guards — the proof review's containment rows.
 *
 * The reviewer child and the commands its reply names run against a scratch tree that shares the run
 * repo's refs and remotes. Whatever moves the branch — the child or a check — must end the step as
 * `review incomplete: the head moved`, never `done`; and a check runs with the child's scrubbed
 * environment, never the driver's.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { proveFinding } from "../src/lean-direct-proof-review-checks.ts";
import { withEnv } from "./lib/env-scope.ts";
import { type ProofRow, direct, invariants, reviewer } from "./lib/lean-direct-proof-fixture.ts";
import { makeAssert } from "./lib/lean-engine-fixtures.ts";
import {
  BRANCH,
  type DispatchSpec,
  cleanupRoots,
  git,
  result,
} from "./lib/lean-review-fixtures.ts";

const { assert, failures } = makeAssert();

function movedRow(tag: string, r: ProofRow): void {
  invariants(assert, tag, r, { moved: true });
  assert(
    r.outcome?.kind === "error" &&
      /^review incomplete: the head moved/.test(r.outcome?.message ?? "") &&
      (r.outcome?.reason ?? "") !== "",
    `(${tag}) a moved head is incomplete, never done (${r.outcome?.kind}: ${r.outcome?.message ?? r.threw?.message})`,
  );
}

// (G1) the child moves the local branch ref from inside its scratch tree.
{
  const r = await direct(async (spec: DispatchSpec) => {
    git(spec.cwd as string, "update-ref", `refs/heads/${BRANCH}`, "HEAD~1");
    return result({ role: "developer", text: "REVIEW: DONE" });
  }, undefined);
  movedRow("G1 child moves the branch", r);
}

// (G2) a check command pushes origin's branch back.
{
  const push = `git push -q -f origin HEAD~2:refs/heads/${BRANCH} 2>/dev/null; echo "AssertionError: x"; exit 1\n`;
  const r = await direct(
    reviewer(
      { "proof-checks/p.sh": push },
      "FINDING: LOW | proof-checks/p.sh | sh proof-checks/p.sh | pushes\nREVIEW: DONE",
    ),
    undefined,
  );
  movedRow("G2 a check pushes origin", r);
}

// (G3) a check runs with the child's scrubbed env: no forge token, no driver knob.
{
  const root = mkdtempSync(path.join(tmpdir(), "lean-proof-env-"));
  const out = path.join(mkdtempSync(path.join(tmpdir(), "lean-proof-env-out-")), "leak");
  writeFileSync(
    path.join(root, "leak.sh"),
    `printf '%s|%s' "$GH_TOKEN" "$PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW" > ${out}; echo "AssertionError: x"; exit 1\n`,
  );
  await withEnv({ GH_TOKEN: "sekrit-proof", PI_ENSEMBLE_LEAN_DIRECT_PROOF_REVIEW: "1" }, () =>
    proveFinding(
      root,
      { severity: "LOW", check: "leak.sh", command: "sh leak.sh", claim: "x" },
      { timeoutMs: 10_000 },
    ),
  );
  const leaked = readFileSync(out, "utf8");
  assert(leaked === "|", `(G3) the check saw neither the token nor a driver knob (${leaked})`);
  rmSync(root, { recursive: true, force: true });
  rmSync(path.dirname(out), { recursive: true, force: true });
}

cleanupRoots();
if (failures() > 0) process.exit(1);
console.log("✓ test-lean-direct-proof-review-guards");
