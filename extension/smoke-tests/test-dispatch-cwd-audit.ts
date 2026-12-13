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
    file: "work-driver-branch-ops.ts",
    site: /runSingleDispatch\(\s*ctx,\s*base,\s*"branch",\s*"ops",\s*"ops"/,
    label: "branch-ops (ops:branch)",
    why: "creates the feature branch and the worktrees — it cannot run inside a worktree it has not made yet",
  },
  {
    file: "work-driver-commit-fallback.ts",
    site: /runSingleDispatch\(\s*ctx,\s*preDispatch,\s*"commit-pr",\s*"ops",\s*"ops:commit-pr"/,
    label: "commit-pr (ops:commit-pr)",
    why: "the ops fallback is pinned to the driver-owned integrate worktree (cwd: integratePath) — the #841 defect was a cwd-less dispatch",
  },
  {
    file: "work-driver-merged.ts",
    site: /runSingleDispatch\(\s*ctx,\s*preDispatch,\s*"merged",\s*"ops",\s*"ops:merge"/,
    label: "merged (ops:merge)",
    why: "the merge acts on the PR at the integration point; worktrees are torn down right after",
  },
  {
    file: "work-driver-stepback-ci.ts",
    site: /runSingleDispatch\(\s*ctx,\s*state,\s*"step-back",\s*"explore",\s*"explore:step-back"/,
    label: "step-back (explore:step-back)",
    why: "a read-only spec-revision analysis of the cycle's findings; nothing of the cycle's work exists yet to pin it to a tree",
  },
  {
    file: "work-driver-stepback-ci.ts",
    site: /runSingleDispatch\(\s*ctx,\s*next,\s*"ci",\s*"ops",\s*"ops:ci"/,
    label: "ci watch (ops:ci)",
    why: "watches the FORGE, not a tree — the worktrees are already committed and pushed at this point",
  },
  {
    file: "work-driver-explore-dispatch.ts",
    // #799 — runExplore (and its dispatch) lives in work-driver-explore-dispatch.ts (#1094 split it out of work-driver-explore-run.ts).
    // A comment sits between the prompt and the opts object, so match across it.
    site: /dispatch\(\s*ctx\.host,\s*\{\s*role:\s*"explore",\s*prompt\s*\},[\s\S]{0,400}?label:\s*"explore",\s*onSlow:/,
    label: "explore (label: explore) — runExplore",
    why: "reads the issue and the code at the integration point before any worktree exists",
  },
  {
    file: "work-driver-plan.ts",
    // #754 — the site now carries the plan step's own bound in the opts
    // object; anchor on the spec + label (timeoutMs is not part of the cwd
    // audit) rather than requiring a bare opts.
    site: /\{\s*role:\s*"explore",\s*prompt\s*\},\s*primaryOpts/,
    label: "plan (label: plan)",
    why: "produces the workstream decomposition; the worktrees it describes do not exist until the branch step",
  },
  {
    // #754 / #1167 (size split) — the site moved with the one-shot corrective
    // into work-driver-plan-quality-pass.ts, and #1756 r2 split the corrective
    // again into work-driver-plan-quality-corrective.ts (§12 line cap). The
    // allowlist reads the file that HOLDS the dispatch, so this row follows the
    // code; the decision it records is unchanged — same step, same reason, no
    // worktree exists yet.
    file: "work-driver-plan-quality-corrective.ts",
    site: /\{\s*role:\s*"explore",\s*prompt:\s*correctivePrompt\s*\}/,
    label: "plan:corrective (label: plan:corrective)",
    why: "the one-shot plan re-dispatch — same step, same reason",
  },
  {
    // #754's kill-triggered corrective moved with the timeout trio from
    // work-driver-plan-helpers.ts to work-driver-plan-timeout.ts (the §12
    // line cap); the decision it records is unchanged — same step, same
    // reason as the quality-gate corrective, no worktrees exist yet.
    file: "work-driver-plan-timeout.ts",
    site: /\{\s*role:\s*"explore",\s*prompt:\s*correctivePrompt\s*\}/,
    label: "plan:corrective (kill-triggered, plan-timeout)",
    why: "the #754 kill-triggered corrective re-dispatch — same step, same reason as the quality-gate corrective",
  },
  {
    file: "work-driver-policy.ts",
    site: /\{\s*role:\s*"explore",\s*prompt,\s*cwd:\s*repoRoot\s*\}/,
    label: "policy judge (spawnSpecialist)",
    why: "read-only, answers one question against doctrine read from disk — cwd IS set, explicitly, to repoRoot",
  },
  {
    file: "work-driver-handoff-ops.ts",
    site: /dispatch\(\s*ctx\.host,\s*\{\s*role:\s*"ops",\s*prompt\s*\},\s*\{\s*label:\s*"ops:handoff"/,
    label: "handoff (ops:handoff)",
    why: "posts the handoff comment to the forge; the cycle's trees are torn down or parked and the operator is being told where to look",
  },
];

// ------------------------------------------- the allowlist sites are real

for (const { file, site, label, why } of ROOT_INTENTIONAL_SITES) {
  const src = read(file);
  assert(site.test(src), `${label} — allowlisted site still present in ${file} (${why})`);
}

// ------------------------------------------- develop fan-out: explicit cwd

{
  const run = read("work-develop-run.ts");
  // The developer dispatch and the speculative-explore dispatch both thread
  // the caller's `cwd` onto their DispatchSpecs.
  const devDispatch = run.match(
    /dispatch\(\s*ctx\.host,\s*\{[\s\S]*?cwd,\s*\},\s*\{[\s\S]*?label:\s*developerLabel[\s\S]*?deck:\s*\{[\s\S]*?\}\s*,?\s*\)/,
  );
  assert(
    devDispatch !== null,
    "canary: the developer dispatch in makeRunOneWorkstream carries the explicit cwd (its VALUE must never be a fallback — sibling audit)",
  );
  const specDispatch = run.match(
    /dispatch\(\s*ctx\.host,\s*\{[\s\S]{0,400}?cwd,\s*\},\s*\{\s*label:[\s\S]{0,120}?explore:speculative/,
  );
  assert(
    specDispatch !== null,
    "canary: the speculative-explore dispatch carries the same explicit cwd",
  );
  // Dependent workstreams dispatch only after a successful deferred
  // worktree creation, with the created path as cwd.
  // The dependent phase moved to work-develop-dependent.ts (500-line
  // headroom) — the canary reads that file now.
  const dep = read("work-develop-dependent.ts");
  assert(
    /runOneWorkstream\(\s*id,\s*createdPath\s*\)/.test(dep),
    "canary: dependent workstreams are dispatched with their freshly created worktree path — no fallback",
  );
}

// ------------------------------------------- adversarial: worktree-scoped cwd

{
  // #1634 fix round — the per-workstream pass moved to
  // work-driver-adversarial-fanout-run.ts (the §12 line cap split it out of
  // the fan-out). The allowlist rows above follow the file that HOLDS the
  // site, and so does this section: the assertions are byte-for-byte the ones
  // that used to read work-driver-adversarial-fanout.ts, and the fan-out is
  // now declared seam plumbing for the same reason — it holds none of them.
  const fanout = read("work-driver-adversarial-fanout-run.ts");
  // The per-workstream adversarial loop is scoped to the workstream's own
  // worktree. The `?? ctx.repoRoot` there is the degenerate last-resort (an
  // id absent from the map), not a cwd-less dispatch — the key is present on
  // the DispatchSpec either way, so spawn.ts never hits the process.cwd()
  // fallback the #741 incident ran on.
  assert(
    /const cwd = state\.pipelineState\.worktrees\?\.\[id\] \?\? ctx\.repoRoot;/.test(fanout),
    "canary: the adversarial loop resolves a per-workstream cwd (worktrees map, repoRoot only as last resort for a missing id)",
  );
  assert(
    /workCwd:\s*cwd,/.test(fanout),
    "canary: ...and threads it to the loop as workCwd — the reviewer never falls back to process.cwd()",
  );
}

// ------------------------------------------- converge corrective: named cwd

{
  const converge = read("work-driver-converge-gate.ts");
  assert(
    /cwd:\s*correctiveCwd,/.test(converge),
    "canary: the converge corrective re-dispatch carries an explicit cwd (the worktree that owns the missing paths)",
  );
}

// ------------------------------------------- lens review + lens-fix: same tree

{
  // The review (work-driver-lens.ts) and the fix (work-driver-lens-fix.ts).
  const lens = read("work-driver-lens.ts") + read("work-driver-lens-fix.ts");
  assert(
    /cwd:\s*lensWorktree\(ctx,\s*state\)/.test(lens),
    "canary: the lens-fix dispatch passes the lens worktree as cwd (the #663 defect)",
  );
  const uses = lens.match(/lensWorktree\(ctx,\s*state\)/g) ?? [];
  assert(
    uses.length >= 2,
    `canary: the lens review and the lens fix resolve the same tree (${uses.length} call sites)`,
  );
  assert(
    /\{[\s\S]{0,200}?cwd:\s*ctx\.repoRoot,\s*timeoutMs:/.test(lens),
    "canary: the lens review exec runs at repoRoot explicitly — the integration tree that holds every workstream's consolidated work",
  );
}

// ------------------------------------------- the consolidated verify: no cwd, intentional

{
  // runConsolidatedVerify is an exec, not a dispatch — it runs its command at
  // repoRoot on purpose (the combined probe tree). It is on the allowlist
  // because decision #5 named "the consolidated verify itself"; the canary
  // pins that it is exec-scoped (cwd: repoRoot) and not an un-cwd'd dispatch.
  const cv = read("work-driver-consolidated-verify.ts");
  assert(
    /execFn\(verifyCmd,\s*\{\s*cwd:\s*repoRoot/.test(cv),
    "canary: the consolidated verify runs at repoRoot by an explicit exec cwd — the combined probe tree lives there",
  );
  assert(
    !/dispatch\(/.test(cv),
    "canary: the consolidated verify does not dispatch — nothing inside it can hit the process.cwd() fallback",
  );
}

// ------------------------------------------- runSingleDispatch: the shared seam

{
  // The shared helper must keep its cwd option: the lens-fix fix only works
  // because the seam can express one.
  // #1789 — the seam moved to work-driver-dispatch-seam.ts (size gate).
  const merged = read("work-driver-dispatch-seam.ts");
  assert(
    // #1655: the opts type may be an intersection (`WriteFenceOpt & {...}`).
    /opts\?:\s*(?:\w+\s*&\s*)?\{[^}]*cwd\?:\s*string/.test(merged),
    "canary: runSingleDispatch still accepts a cwd option — the seam the lens-fix fix relies on",
  );
  assert(
    /\.\.\.\(opts\?\.cwd \? \{ cwd: opts\.cwd \} : \{\}\)/.test(merged),
    "canary: ...and only puts it on the spec when set — callers that pass nothing remain repoRoot-intentional by declaration, not by accident",
  );
}

{
  assert(
    /cwd: input\.worktree/.test(read("issue-spec-check.ts")),
    "canary: the approved-spec check child runs in the PR's worktree (cwd: input.worktree)",
  );
  // #2676 — the direct attempt's seat is a developer child of the same shape as `build`'s: the
  // site is in the step, and the spec it builds names the run's own specify worktree.
  assert(
    /cwd:\s*wt/.test(read("lean-direct-step.ts")),
    "canary: the direct attempt's child runs in the run's specify worktree (cwd: wt)",
  );
  // The one fix round a red own gate buys is a SECOND seat in this file, and it repairs the bytes the
  // attempt's child wrote, so it must run in — and may write only in — the run's own specify worktree.
  // Each half is anchored where it is decided: the dispatch itself, and the fence it is handed. A bare
  // `/cwd:\s*wt/` is satisfied by the attempt's seat alone and would pass vacuously if the round's seat
  // lost its cwd and fell back to `process.cwd()` — the repo root, off-worktree.
  const fixRound = read("lean-direct-step.ts");
  assert(
    /prompt: directGateFixPrompt\([\s\S]{0,400}?cwd: wt,\s*\},\s*\{\s*writeFence: fence/.test(
      fixRound,
    ),
    "canary: the own-gate fix round's child is dispatched with cwd: wt and the step's own write fence — not merely somewhere in the file",
  );
  assert(
    /const fence = directWriteFence\(wt, ctx\.repoRoot, ctx\.issue\)/.test(fixRound),
    "canary: ...and that fence is directWriteFence(wt, …), the run's specify worktree",
  );
  // #2751 — each regex is anchored on the dispatch itself, and the tree's name is pinned to what it is.
  const witness = read("lean-direct-proof-witness.ts");
  assert(
    /deps\.dispatch\(\s*\{\s*role: FIXER_ROLE,\s*cwd: scratch,/.test(witness) &&
      /writeFence: fixWriteFence\(scratch, repoRoot, issue\)/.test(witness),
    "canary: the witness child runs in, and may write only in, the scratch tree (cwd: scratch)",
  );
  const fixer = read("lean-direct-proof-fix.ts");
  assert(
    /deps\.dispatch\(\s*\{\s*role: "developer",\s*cwd: wt,/.test(fixer) &&
      /writeFence: directWriteFence\(wt, repoRoot, issue\)/.test(fixer) &&
      /\bwt = specifyWorktreePath\(/.test(fixer),
    "canary: the proof fixer runs in, and may write only in, the run's specify worktree (cwd: wt)",
  );
}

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

// ------------------------------------------- commit-pr: the #861 fallback is pinned

{
  // #861 — the commit-pr ops fallback (the #841 defect) is no longer
  // repoRoot-intentional: the driver pins it to the driver-owned integrate
  // worktree (ensureIntegrateWorktree) and threads the path as `cwd`. The
  // The commit-pr ops fallback dispatch lives in
  // work-driver-commit-fallback.ts (the driver calls it from
  // work-driver-commit.ts) — that file is cwd-audited, not allowlisted,
  // and the census above must count it.
  const commit = read("work-driver-commit-fallback.ts");
  assert(
    /cwd:\s*integratePath/.test(commit),
    "canary: the commit-pr ops fallback dispatch carries cwd: integratePath (the driver-owned integrate worktree)",
  );
  assert(
    /integrateWorktreePath\(ctx\.repoRoot,\s*ctx\.issue\)/.test(commit),
    "canary: the fallback's cwd resolves to the -integrate worktree, not repoRoot",
  );
}

// ------------------------------------------- merge-and-retry: the #1005 re-dispatch is pinned

{
  // #1005 — the fence merge-and-retry's re-dispatch (the live incident: the
  // merge's re-dispatch ran the developer with the process.cwd() fallback =
  // repoRoot, and a killed developer's files at the root blocked the next
  // cycle's branch step) is pinned to the merged workstream's worktree — the
  // violator's tree, rebased to the owner's tip (the same path the merge
  // rebased). The re-dispatch reads the worktree from the merged worktree
  // map (`worktrees[mergedId]`) and threads it onto the spec as `cwd`.
  const merge = read("work-develop-fence-merge.ts");
  assert(
    /cwd:\s*wt/.test(merge),
    "canary: the merge-and-retry re-dispatch carries an explicit cwd (the merged workstream's worktree — the tree the merge rebased), not the process.cwd() fallback",
  );
  assert(
    /const wt = worktrees\[mergedId\];/.test(merge),
    "canary: the re-dispatch's cwd resolves to the merged workstream's worktree (worktrees[mergedId]) — the violator's tree, rebased to the owner's tip",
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
