---
title: "Unknowns"
sources:
  - ".tehas/wiki/log.md"
  - "AGENTS.md, .pi/merge-authors, docs/lean.md"
  - "tehas.toml, tehas-standard v2"
  - "docs/spec-agent-surface-baseline.md"
  - ".pi/extensions/noni.ts, docs/troubleshooting.md"
  - "gh label list, gh api milestones"
verified_at: b403918a5359
---
# Unknowns

> Automatically generated and not verified. Generated 2026-11-30. Updated 2026-12-01.

What nobody knows yet. Never guess these; settle one, then say how in `log.md`.

## Settled by the onboarding (2026-12-01)

Each of these was unknown to a newcomer and is now answered with a source; the full detail is
in the page named.

| Was unknown | Settled as | Where |
|---|---|---|
| Is there a database, an API, or a frontend? | **No** — no DB, no migrations, no OpenAPI/GraphQL/protobuf, no UI, no HTTP routes; the 70 `Route` nodes in the code index are test-fixture strings, not endpoints | `schemas.md`, `frontend.md` |
| Is there a design system? | **No**, and the evidence is stated; the onboarding sweep's "design system: `write-fence-deletion-tokens.ts`" line in `log.md` was a false positive | `design-system.md` |
| How are releases cut, and does the changelog match? | release-please from Conventional Commits, cut from main since #2702; tags on the forge (the local clone is shallow, hence empty `git tag`); `CHANGELOG.md`, both `package.json`s, the manifest and the Latest release all say `0.16.1` | `history.md`, `conventions.md` |
| Why does lean's review look weaker than classic's? | It is measured, deliberately: `docs/lean-review-evidence.md` (the 2026-11 A/B bench: review on direct heads approved 5 unchanged, errored on 2, and both pushed fixes made hidden tests worse) | `history.md`, `practice.md`, `documents.md` |
| Which engine is canonical, lean or classic `/work`? | **Both are live and neither reads the other** — deliberately, not half-migrated (stated in `docs/lean.md` §"Limits today"); which one gets new review work is *still unknown* and is a person's call | `history.md`, `audit.md` A2 |
| What is the versioning scheme? | SemVer under release-please with `bump-minor-pre-major` + `bump-patch-for-minor-pre-major`: `feat:` bumps PATCH while pre-1.0; only `!` moves the minor | `conventions.md` |
| Where do decisions live, given there are no ADRs? | noni at the per-clone `.noni-state` (AGENTS.md §10), the source file's jsdoc header, and evidence files like `docs/lean-review-evidence.md` — no ADRs exist | `documents.md` |
| What are the binding size limits? | `AGENTS.md` 27,998/**28,000 bytes**; `extension/src/lean/` 27,999/**28,000 lines**; timing allowlist 32 entries, shrink-only | `conventions.md`, `audit.md` A7 |
| What does a UAT environment need? | a forge it can authenticate to, a provisioned worktree (`.pi/worktree-setup` symlinks deps and runs `bun run build` for `dist/prompts/`), the prerequisite CLIs the image bakes, model credentials, and a deliberate choice about `vipune` (the full tier **fails** without it) | `runtime.md` |

## Still unknown

Ordered by how much they block. "Who could answer" names the person, not a role, where that
is knowable.

1. **Does #1642 lift, and when?** 103 open issues (30% of the backlog) carry `frozen` —
   "parked, not closed. Not picked up until #1642 lifts it" — and epic #1642 (Driver
   stabilization) is itself still open. Until it is dispositioned, a third of the ticket set
   has no owner, no schedule and no re-triage. *Who: the person (Janni), as the freeze's
   author.* → `roadmap.md`, `tickets.md`
2. **Which merge-authority rule wins?** `AGENTS.md` §9 grants agents squash-merge
   positively (and the driver parses that grant), `.pi/merge-authors` (`randomm`, `janit`)
   vetoes by PR author identity, and lean's `land` reads `.pi/work.json.autoMerge` alone.
   Filed as **#2655**: "a fully-gated PR by a non-listed author parks forever." Nobody knows
   which of the three is intended to govern, so nobody can predict whether a cycle merges.
   *Who: the person.* → `audit.md` A2
3. **Is tehas-standard v2 actually adopted, or only declared?** `tehas.toml` says `v2`, and
   none of the five artifacts v2 §4 requires exists here, nor the `architecture` CI job. Two
   readings, with different work behind them: it is an unimplemented adoption, or it is
   aspirational and should say so. *Who: the person; tehas-standard's own #45 ("tehas metadata
   in `.tehas/`, and the standard owns the architecture check definitions") suggests the shape
   is still being designed upstream.* → `audit.md` A1, `stack.md`
4. **What is `.pi/work.json`'s schema ownership?** The file's own header says `[standard]` and
   `[platform]` are "scripts/architecture.py's for now" — and that script is not in this tree.
   So who may add a field to `tehas.toml`, and against whose validation, is unstated.
   *Who: the person / tehas-standard.* → `schemas.md`, `documents.md`
5. **Should `.tehas/wiki/SCHEMA.md` exist?** `pi-rukas-headless wiki` refuses (exit 40) without
   `--out/SCHEMA.md`, and the page contract (front matter `title`/`sources`/`verified_at`,
   `index.md` lists every page, one new `log.md` entry, relative links, no HTML) is written in
   `extension/src/headless/wiki.ts`'s prompt and in the onboarding ticket. There is no
   `SCHEMA.md` anywhere in this tree (`find . -name SCHEMA.md` → nothing), so pointing the
   product's wiki verb at `.tehas/wiki/` today would fail. Is the file expected from tehas's
   host, or is this repo supposed to keep it? *Who: whoever owns the `wiki` verb (#2456).* →
   `schemas.md`
6. **Which engine gets new work — lean or classic?** Both are current; `docs/lean.md` lists
   what lean lacks (grouping, explore, plan step, merge-authority gate, and a different source
   for the merge grant), while nearly all recent merges are lean. If the intent is "lean is the
   future", the classic driver's open bug cluster is mis-prioritised; if not, every gate is
   being written twice. *Who: the person.* → `history.md`, `roadmap.md`
7. **Is the agent surface as documented?** `docs/spec-agent-surface-baseline.md` states that
   its three canaries are **PLANNED — none exists yet**, and the one existing assertion
   (`mcpCount === 14`) is "a tautology… the honest count of mechanical checks pinning this
   baseline is **zero**". So the real roster, bash map, model and cwd per role are known only
   by running a child. *Who: whoever owns the agent-surface program (#1075–#1078).* →
   `audit.md` A5, `documents.md`
8. **What is the sandbox's target posture, and when?** Today: no egress firewall, host docker
   socket and SSH agent forwarded **by default**, 13 provider keys plus `GH_TOKEN` forwarded.
   `docs/sandbox.md` is honest that v1 does not contain a prompt-injected subagent. Epic #1729
   would change this; audit-spine #2632 **requires** `PI_ENSEMBLE_NO_DOCKER_SOCKET=1` +
   `PI_ENSEMBLE_NO_SSH=1` and so cannot dogfood on today's default. Nobody has said which
   posture is the goal for the next release. *Who: the person.* → `audit.md` A6,
   `infrastructure.md`
9. **What should the 100-odd `frozen` issues become?** They are neither scheduled nor closed,
   and most date to October. If #1642 is simply closed, they need re-triage — but nobody has
   said whether their reported defects are still reproducible against today's lean-first tree.
   *Who: the person, then a triage pass.* → `roadmap.md`
10. **Do milestones mean anything?** Three milestones exist and 324 of 338 open issues sit in
    `0.18`, while `0.16` is shipped yet its milestone is still open. Whether the field is meant
    to be the plan (and is being ignored) or is decoration (and should be retired) is
    unstated. *Who: the person.* → `roadmap.md`
11. **Does a fresh clone have project direction?** `.noni-state` is per-clone, never tracked
    (`.git/info/exclude`), so a new clone has **no** direction file: the noni hook prints one
    line and the session continues without it (documented in `docs/troubleshooting.md`). Is the
    state root meant to be cloned from somewhere, or regenerated? *Who: the person; #2626 wired
    the ledger but not the seed.* → `documents.md`
12. **Are `randomm/pi-worktree` and `randomm/pi-permissions` still alive?** Each is mentioned
    twice in `extension/src` with no explanation of its role; they may be earlier experiments by
    the same author, or live dependencies that nothing documents. *Who: the person.* →
    `related.md`
13. **What is `tehas-billet`'s relationship to this repo?** It is named by tehas onboarding and
    by this ticket's brief as the adopted layout for a project with no code, and it is
    referenced **nowhere** in this tree. If a greenfield tehas repo starts from it, that link is
    undocumented; if not, `tehas.toml`/onboarding should say what to compare against.
    *Who: the person / tehas.* → `related.md`
14. **What is the actual supported Pi version range?** The pins are `~1.4.0` and explicitly not
    a support claim; the single maintained line says "Last verified against 1.4.0 (2026-11-01)";
    this environment runs **1.5.2**. Nobody has stated which Pi versions a user may run and what
    breaks if they drift — the offline tests cannot see a shape change, and
    `test-pi-shape-live.ts` runs only when someone bumps the pin. *Who: the person, when next
    bumping the pin (AGENTS.md §4's recipe).* → `stack.md`
15. **What is the expected quality bar for a *new* tehas-filed ticket's `pi-spec v1` block?**
    Lean refuses a criterion with no red test (`failure.kind: "red-test-gap"`, exit 10), and
    ~20 of the last 100 open issues carry a block — but whether the factory is expected to
    author the block, or `--spec-intake derive` is expected to, differs across issues
    (#2367/#2361 are about the derive path). *Who: the person / whoever files lean tickets.* →
    `schemas.md`
