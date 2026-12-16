---
description: Initialise session — load project memory, check git state, report what's open
argument-hint: ""
---

# Session Initialisation

**Mission**: Build YOUR internal context so you can help the user effectively. You are preparing yourself, not reporting to the user.

**Constraint**: READ-ONLY. No commits, no issues, no branches, no pushes.

---

## Steps

**Bash rule for every step below**: run each command as a **separate** bash tool call. Do NOT chain with `&&` / `||` / `;` / `|` / `>` / `` ` `` / `$(…)` — `permission-guard` refuses any command containing those characters (anti-injection invariant) and the combined form falls through to deny. Do NOT prefix with `cd <path>` either — Pi's bash tool already runs in the project cwd.

1. **Branch check** — run each as its own bash call:
   - `git status`
   - `git branch --show-current`
   - `git worktree list`

   If uncommitted changes exist: decide if they belong to current task. Stash or worktree-park if not.

2. **Index the codebase** (if not already indexed): `mcp__codebase_memory__index_repository({repo_path: "."})`. Idempotent — safe to call every /start; the server skips re-indexing if the working tree hasn't changed.

   **Note**: For structural queries during /start (architecture overview, key entry points), use `mcp__codebase_memory__get_architecture({path: "."})` instead of running `mcp__codebase_memory__search_code` for meta-questions.

3. **Context sweep** — dispatch explore specialist. **Do NOT wait for it before starting step 4** — explore and your own bash reads run concurrently.
   - Use the `dispatch_specialist` tool with `role: explore` and prompt:
     "Run the /start synthesis sweep following your `/start synthesis sweep` section. Return only the synthesis tier: the maturity one-line judgment, the gotchas not yet in AGENTS.md, and an architecture/cross-file-dependency note only where genuinely useful. Everything else you would otherwise report — project identity, conventions, quality gates, open work, CI health — I already hold from my own step-4/step-5 reads and from AGENTS.md, which is already in my context. No raw output."

4. **Current state of work** — run these directly IN THE SAME PM TURN as step 3's dispatch (one bash call each, all in parallel):
   - `git log --oneline -10`
   - `git shortlog -sn --no-merges`
   - `git for-each-ref --sort=-committerdate refs/heads --format='%(HEAD) %(refname:short) %(committerdate:relative)'`
   - `git log -1 --format=%cd -- AGENTS.md`
   - `git log -1 --format=%cd -- CLAUDE.md`
   - Forge state — pick by the detected forge (`git remote get-url origin` host: `github.com` → GitHub, `gitlab.com` → GitLab, otherwise skip these and note "forge undetected"), one bash call each:
     - GitHub: `gh issue list --limit 15`, `gh pr list`, `gh run list --branch main --limit 3`
     - GitLab: `glab issue list --limit 15`, `glab mr list`, `glab ci list --limit 3`

   These are read-only — no dispatch, no subagent spawn, no LLM summarisation step. The output is yours to synthesise in step 6.

   **Bounded-timeout doctrine for the forge calls:** `gh`/`glab` can stall on a half-open connection with no error at all, and a stalled forge call blocks the whole readiness sweep. Run every forge call above with a time bound (e.g. `timeout 60 gh issue list --limit 15`) so a stuck call settles on its own instead of hanging the step. A call that exits on its timeout is not a benign absence — it is a **data gap**: report it in the Output section per the rule below ("say so explicitly in the line"), and continue with the sources that worked.

   **AGENTS.md staleness check** (reuses the output already read above — no new command). If the AGENTS.md read came back empty (the file is missing), or its commit date is older than the 10th-most-recent commit from the `git log --oneline -10` output above, note it in the readiness line and point the operator at the sibling `/agents-md` command to regenerate — check-and-pointer only, never run a regenerate yourself. If the AGENTS.md read came back empty AND the CLAUDE.md existence check in the bullet list above is also empty, the readiness line must name that state explicitly: **"auto-merge off: no AGENTS.md/CLAUDE.md — the cycle will park as awaiting-human-merge"**. A repo without doctrine files has nothing for the `/work` policy judge to read at the merged step, so auto-merge is off for every cycle in it — say so rather than only pointing at regeneration.

5. **What `/work` left behind** — run these directly, one call each, alongside step 4. Use the `read` tool for the directory listing — **NOT a bash `ls`**: `ls` is not on the PM's bash allowlist and a refused call is a data gap that must be reported, not narrated around.
   - `read` tool on `.pi/lean-state/` (directory listing — the read tool handles directories; `ls` is not allowlisted for the PM)
   - `read` tool on each `<issue>.json` the listing names, for runs whose `state` is not terminal — the write-ahead a killed run leaves

   This is the most actionable state in the repo and the only part of it that is invisible everywhere else. A handed-back run has no open PR and no issue comment, and its record is the only place its cap and reason are kept.

   The read fails harmlessly in a repo that has never run `/work` (a missing directory is an empty result, not an error). **Absence is silent** — say nothing rather than reporting a missing file as a finding. A *refused or failed* read, by contrast, is a data gap, not an absence — handle it per the rule in the Output section below.

   From the records, carry into step 6: each run's issue number, its terminal state and reason, and how long ago its newest step ended. A record from last week is history, not this morning's queue — say which.

6. **End your turn after step 4's and step 5's reads — do NOT wait or poll.** The explore dispatch's `[ensemble:async]` report auto-delivers when it completes and resumes you; **then** synthesise step 4's raw output + step 5's driver state + explore's synthesis tier into the one readiness line. Never spin on `dispatch_status`. If the report is incomplete or missing its synthesis tier (the maturity judgment, or the not-in-AGENTS.md gotchas), re-dispatch explore once (Reconnaissance Doctrine resilience fallback) and end your turn again.

7. **Store findings**: `vipune add '<project identity, current state, conventions, gotchas>'` (single bash call; quoted argument).

## Output

One readiness line:
- Project (with maturity + team size from telemetry)
- Current status (active work, CI health, hotspots)
- **Anything `/work` parked, named with its action** — "#287 handed back, round-cap at review — needs acceptance criteria". This goes before the general status: it is the only part the operator cannot find any other way, and it is usually why they opened the session.
- "Ready for instructions."

**Report data gaps, don't narrate them away.** If any readiness data source fails or is refused (the `.pi/lean-state/` reads, `gh issue list`, `gh pr list`, the CI check), say so explicitly in the line — e.g. "parked-work status: unavailable (check refused)". Never present a partial readiness summary as complete, and never invent a benign explanation for a failed or refused call — report the failure and continue with the sources that worked.

This is NOT a report — you are confirming readiness.

---

## Principles

- **Parallel first** — explore dispatch (step 3) and direct reads (steps 4 and 5) run concurrently in the same PM turn.
- **End the turn, don't wait** — a dispatch's `[ensemble:async]` report resumes you; the only legitimate `dispatch_status` call is the single pre-`dispatch_kill` check.
- Build on existing knowledge, don't repeat what's in memory.
- Discover, don't assume.
- Focus on what enables productivity.
