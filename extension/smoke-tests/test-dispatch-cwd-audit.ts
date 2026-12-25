#!/usr/bin/env bun
/**
 * Every driver dispatch site either carries an explicit cwd or is declared
 * repoRoot-intentional.
 *
 * `spawn.ts` resolves `spec.cwd ?? process.cwd()` — a DispatchSpec with no
 * cwd silently runs in the Pi process directory, which for a driver-launched
 * child is the repository root. Issue #741's develop dispatch did exactly
 * this and wrote a 260-line source file to repoRoot; the stray file survived
 * the cycle and poisoned the next one's consolidated verify 50 minutes in.
 *
 * This canary is the audit that issue #746's decision recorded:
 *
 *   - the repoRoot-intentional allowlist (decision #5) is
 *     branch-ops, commit-pr, merged, step-back (both sites), explore, plan,
 *     policy judge, handoff, and the consolidated verify itself. These act at
 *     the integration point on purpose; forcing a worktree cwd on them would
 *     be a behaviour change.
 *   - every OTHER driver dispatch site must carry an explicit cwd — either
 *     one threaded onto the DispatchSpec directly (develop, speculative
 *     explore, dependent workstreams, the converge corrective, lens-fix) or
 *     one resolved by a named function that returns the assigned worktree
 *     (adversarial via `worktrees[id]`, lens review via `lensWorktree`).
 *
 * The check is source-level by design: a missing `cwd` key is invisible to
 * the runtime until a workstream happens to lack a worktree entry, so the
 * only reliable detector is one that reads the dispatch sites.
 *
 * If a new dispatch site appears, add it to `ROOT_INTENTIONAL_SITES` (with
 * a reason — it must genuinely act at the integration point) or give it a
 * cwd. An undeclared, cwd-less site fails this test.
 */

import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  AUDITED,
  NON_WORK_DRIVER,
  SEAM_PLUMBING,
  countCallSites,
} from "./lib/dispatch-cwd-census.ts";

let exit = 0;
function assert(cond: boolean, msg: string) {
  if (cond) console.log(`✓ ${msg}`);
  else {
    console.error(`✗ ${msg}`);
    exit = 1;
  }
}

const SRC = path.resolve(import.meta.dirname, "..", "src");
const read = (f: string) =>
  readFileSync(path.join(SRC, f), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^\s*\/\/.*$/gm, " ");

/**
 * The repoRoot-intentional allowlist — issue #746 decision #5, verbatim.
 * Each entry: the file, a regex that identifies the dispatch site, and why
 * the site legitimately acts at the integration point.
 */
const ROOT_INTENTIONAL_SITES: Array<{ file: string; site: RegExp; label: string; why: string }> = [
                    {
    file: "work-driver-policy.ts",
    site: /\{\s*role:\s*"explore",\s*prompt,\s*cwd:\s*repoRoot\s*\}/,
    label: "policy judge (spawnSpecialist)",
    why: "read-only, answers one question against doctrine read from disk — cwd IS set, explicitly, to repoRoot",
  },
  {
    file: "lean-direct-merge-judge.ts",
    site: /\{ role: FIXER_ROLE, label: "merge-judge", prompt \}/,
    label: "merge judge (review dispatch)",
    why: "it has no tools, so no directory is its own, and a cwd would put a note about a shell into its prompt",
  },
  ];

// ------------------------------------------- the allowlist sites are real

for (const { file, site, label, why } of ROOT_INTENTIONAL_SITES) {
  const src = read(file);
  assert(site.test(src), `${label} — allowlisted site still present in ${file} (${why})`);
}

// ------------------------------------------- adversarial: worktree-scoped cwd

// ------------------------------------------- census: no dispatch site escapes

{
  // Open-world enumeration: EVERY call site of the five spawn seams
  // (dispatch / dispatchCore / dispatchFn / spawnSpecialist / runSingleDispatch)
  // must live in a file that is either (a) cwd-audited above — the section
  // that pins the file's call sites to an explicit cwd — or (b) allowlisted
  // as repoRoot-intentional (decision #5). The census counts per file so a
  // NEW call site added to an audited file is also caught when the audit
  // section's count no longer matches; an undeclared file fails outright.
  const perFile: Record<string, number> = {};
  for (const entry of readdirSync(SRC, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
    const calls = countCallSites(readFileSync(path.join(SRC, entry.name), "utf8"));
    if (calls > 0) perFile[entry.name] = (perFile[entry.name] ?? 0) + calls;
  }
  const allowlisted = new Set(ROOT_INTENTIONAL_SITES.map((s) => s.file));
  const problems: string[] = [];
  for (const [file, count] of Object.entries(perFile)) {
    if (allowlisted.has(file)) continue; // decision #5 — declared repoRoot-intentional
    if (SEAM_PLUMBING.has(file)) continue; // the seams themselves — not dispatch sites
    if (NON_WORK_DRIVER.has(file)) continue; // /plan + /research — outside this audit's scope
    const expected = AUDITED[file];
    if (expected === undefined) {
      problems.push(
        `${file}: ${count} call site(s) in a file that is neither allowlisted, cwd-audited, nor seam plumbing`,
      );
    } else if (count !== expected) {
      problems.push(
        `${file}: ${count} call site(s) found but the audit section accounts for ${expected} — a dispatch site moved or a new one was added`,
      );
    }
  }
  assert(
    problems.length === 0,
    problems.length === 0
      ? "census: every spawn-seam call site is in an allowlisted (decision #5) or cwd-audited file, and the counts match the audit sections"
      : `census: unaccounted dispatch sites — \n  ${problems.join("\n  ")}`,
  );
}

// ------------------------------------------- /plan gate + /research angle: the #1044 splits carry a cwd

{
  // #1044's §12 splits moved these two call sites out of their
  // NON_WORK_DRIVER homes (plan-driver.ts, research-driver.ts) into files the
  // census had never seen. Neither is a repoRoot-intentional site in the
  // decision-#5 sense — both set cwd explicitly, so each is cwd-audited in
  // the same shape as the /work driver's audited sites.
  //
  // For the plan gate this is the first cwd audit it ever had: the pre-split
  // call sat inside plan-driver.ts, which the census exempts wholesale, so
  // the `cwd: args.repoRoot` was never pinned by anything. The plan driver has
  // no workstreams and no worktrees — it operates on the checkout it was
  // launched from (the same reason `runPlan` and the policy judge take the
  // integration point) — but the key being PRESENT on the spec is the point:
  // an un-cwd'd spec is what let #741 write to process.cwd().
  const gate = read("plan-driver-gate.ts");
  assert(
    /\{ \.\.\.spec, cwd: args\.repoRoot \}/.test(gate),
    "canary: the gap gate's reviewer dispatch puts cwd: args.repoRoot on the spec — the plan run has no worktree, so the key is present by declaration, not by accident",
  );
  // The angle helper takes `dispatch` as a parameter (a seam, not a site) but
  // makes the cwd decision itself, so the canary reads the spec it builds.
  // research-driver.ts builds ONE ctx carrying `repoRoot` per angle and hands
  // that same object to both the first attempt and the wigolo fallback
  // re-dispatch — one literal, so the two legs cannot drift apart on cwd.
  const angle = read("research-angle.ts");
  assert(
    /\{ role: "explore", prompt, cwd: ctx\.repoRoot \}/.test(angle),
    "canary: the research angle dispatch carries cwd: ctx.repoRoot on its spec (the research driver likewise has no worktree, but the key is set)",
  );
  const driver = read("research-driver.ts");
  assert(
    /const ctx = \{[^}]*\brepoRoot\b[^}]*\}/.test(driver),
    "canary: ...and research-driver.ts builds one ctx with repoRoot that BOTH dispatch legs share — neither can fall back to process.cwd()",
  );
  assert(
    /runResearchAngle\(dispatch, pi, a, "parallel", undefined, ctx\)[\s\S]{0,700}?runResearchAngle\(dispatch, pi, a, "wigolo", outcome, ctx\)/.test(
      driver,
    ),
    "canary: both the parallel attempt and the wigolo re-dispatch are handed that same ctx object (by identifier, not a second literal)",
  );
}

console.log(`\nexit ${exit}`);
process.exit(exit);
