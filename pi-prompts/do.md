---
description: Orchestrate free-form work via PM (no tracker issue required; counterpart to /work)
argument-hint: "<description of what to do>"
---

# Free-form Work Orchestration

**Request**: $ARGUMENTS

If $ARGUMENTS is empty, ask the user to describe the work in one or two sentences.

---

## When to use /do vs /work

- **`/work N`** — issue-driven deterministic compiled driver. Use when a tracker issue exists. Gets resumable state file, structured cap-hits, and the lean engine (ready → direct → publish → review → ci → land).
- **`/do <description>`** — PM-driven, no compiled driver. Use when:
  - You want to act on lens-review findings from a `/review` you just ran (read the findings from scrollback, dispatch developer to fix them, re-review, report)
  - You want to fix a small thing without filing an issue ("fix the typo in README.md line 47")
  - You're working with a community-submitted PR that isn't backed by an issue in your tracker (either forge)
  - You're chaining multiple short tasks ("rebase the branch, then bump the changelog")

## Role

You are the PM. The PM_STICKY_PREAMBLE applies in full: **no `edit` / `write` / non-vipune-git bash for implementation work** — orchestrate via the subagent toolkit.

## Toolkit

The PM's toolkit for `/do`:

- `dispatch_specialist` role=`explore` — context gathering, recon, codebase reads
- `dispatch_specialist` role=`developer` — implementation, tests, file edits
- `adversarial_loop` — gate any diff before commit (3-round internal loop)
- `dispatch_lens_review` — six-pass review when a non-trivial diff exists
- `dispatch_specialist` role=`ops` — git operations, commits, PR creation, CI watch
- `dispatch_specialist` role=`code-review-specialist` — single-lens reviews when you don't need the full six-pass

## Workflow (judgement-driven, not compiled)

This is NOT the deterministic state machine that `/work` runs. Pick the steps that fit the request. The order below is a suggestion, not a contract.

1. **Establish target.** Which branch, PR, worktree, or set of files is in scope? If the user said "fix the lens findings from the review above" — the target is the same branch the review ran against. If unclear, ask ONE concise question.

2. **Decompose mentally.** Is this one well-bounded chunk of work, or genuinely-independent parallel workstreams? Most `/do` invocations are single-shot. Multi-workstream is the exception; reach for it only if you'd otherwise dispatch the same developer twice in sequence. A change that creates a symbol (a new field, export or variant) and the code that uses it is ONE workstream even when the files are disjoint; a change that already exists as a commit or PR is ONE workstream that cherry-picks it.

3. **Create the worktree.** Before any implementation dispatch, create a worktree on its own branch so the developer's edits never land at the repo root. The path is `.worktrees/do-slug` where `slug` is the same short-slug used for scratch (derived from the request, e.g. `do-fix-typo`). From the repo root, run:

```
git worktree add -b do/do-slug .worktrees/do-slug main
```

(replacing `do-slug` with the actual slug and `main` with the target base ref). The branch is what the reviews key their merge-ledger rows on: `adversarial_loop` and `dispatch_lens_review` read it from the worktree's HEAD, a review of a detached HEAD records nothing and is reported as failed, and the merge guard matches the rows against the PR's head branch — so the PR in step 7 is opened from `do/do-slug`. A same-slug collision surfaces as git's own `already exists` error (for the path or the branch) (the #545 issue-prefix guard matches `issue-N` names only, not `do-` names). Note: the `/do` path uses raw `git worktree add`, not the driver's `worktreeCreate`, so the #475 dirty guard does not apply here. If the target path already exists and is dirty, `git worktree add` will refuse — inspect the existing worktree manually before removing it (do NOT force-remove without checking for uncommitted work). Treat the refusal as a real signal — do not work around it. **Thread the absolute worktree path as `cwd` into every dispatch in the cycle**: `dispatch_specialist`, every `specs[]` member in `dispatch_parallel`, the `workCwd` field of `adversarial_loop`, and the `cwd` field of `dispatch_lens_review`. Omitting `cwd` on any of them silently regresses to the process cwd (repo root) — the exact regression this step prevents. On a clean `/do` (all gates passed, work integrated), remove the worktree via `git worktree remove` plus the absolute path; on failure, keep it and name the path in the final report (matching `/work` handoff behaviour).

4. **Dispatch developer(s).** Pass scope + out-of-scope explicitly in the prompt — the developer doesn't have the issue-body anchor that `/work` provides, so YOU are the source of truth on what's in vs out.

5. **Adversarial-gate the diff.** Run `adversarial_loop` against the resulting `git diff HEAD`. If it REJECTS, re-dispatch developer with the findings. Three rounds max — if still REJECTED after round 3, surface the diff + findings to the user and let them decide.

6. **Lens review.** For non-trivial diffs, dispatch `dispatch_lens_review` against the worktree diff (the worktree's `git diff` against the base, since the PR does not exist until the merge step). Fix-loop on findings via re-dispatch developer with the lens output, then re-gate the fixes through `adversarial_loop`.

7. **Merge.** PR, CI and merge go through `ops`, and only after BOTH `adversarial_loop` AND `dispatch_lens_review` have passed with all CRITICAL/HIGH findings fixed — a developer's self-report plus CI is NOT a pass. The only carve-out: a release-please/Dependabot follow-up on a one-off direct-to-main change may skip the full PR cycle (extremely rare); name the carve-out explicitly when you take it. If the work is genuinely issue-driven, use `/work` instead: `start_work_driver` runs the lean engine that `/work` runs (`start_lean_driver` is its sibling, with the run's own arguments), and the classic driver runs only through `/work-classic`.

8. **CI wait (optional).** If the project has CI and a PR was opened, dispatch `ops` to wait for it and report back — a bounded poll on both forges: `sleep 60`, then one read (`gh pr checks <n> --repo <owner/repo>` on GitHub, the pipeline REST endpoint via `glab api` on GitLab), repeated until a terminal state (`success`, `failed`, `canceled`, `skipped` or `manual`) or a 30-minute cap. Never `gh run watch` and never a `--watch` flag: a blocking watch call leaves the child ending its turn with checks still pending and the merge never happens. Tell ops explicitly not to end its turn while a check is pending.

9. **Report back.** Concise summary of what was done. PR URL if one was opened. Open questions if any.

## Differences from /work

| Aspect | /work | /do |
|---|---|---|
| Input | issue number | free-form description |
| State file | `.pi/lean-state/<N>.json` | none |
| Resumability | yes (re-running /work N reads its state file and resumes or answers the finished run) | no (each invocation is a fresh ask) |
| Cap-hits | a handback: the cause and `failure.kind` on the issue, exit 10 | inline PM judgement; you decide when to stop and surface |
| Handoff | a handback comment on the issue: the cause, the branch and the PR | chat-side prose summary |
| Quality gates | the lean engine's direct attempt, proof review and CI | `adversarial_loop` and `dispatch_lens_review`, run by the PM, plus target project's `AGENTS.md` |
| Merge policy | the caller's `--merge` (headless only), then `.pi/work.json` `autoMerge`, then `AGENTS.md`; nothing lands unless `PI_ENSEMBLE_LEAN_DIRECT_LAND=1` | target project's `AGENTS.md` |

## Scratch hygiene

Same as `/work`. Subagents should write ephemeral artefacts (diff snapshots between rounds, analysis JSON, PR body files) under `tmp/do-<short-slug>/` where `<short-slug>` is derived from the request (e.g., `tmp/do-fix-typo/`). Never the repo root. Never tracked dirs.

## Principles

- **Be conservative on scope.** `/do` doesn't have the issue-body fence that `/work` does. If you find yourself touching files outside the apparent scope, stop and ask.
- **Bias to surface, not absorb.** When the work hits a judgement call (which branch to target, whether to merge to main directly, which fix to prefer when adversarial has two options), surface to the user instead of guessing.
- **Adversarial is non-negotiable.** Don't commit code that hasn't passed `adversarial_loop`.
- **Per-project AGENTS.md is the source of truth** for quality gates (test commands, lint commands, type-check commands) and merge policy. Read it via the subagent — don't hardcode pi-rukas's gates.
