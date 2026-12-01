---
title: "Audit"
sources:
  - "tehas.toml ([standard] version = v2)"
  - "tehas-standard v2/coding.md R1-R10, v2/architecture.md A1-A6, v2/contracts.md C1-C3"
  - "AGENTS.md (the repository's own standards)"
  - ".pi/verify-cmd, .pi/verify-cmd-full, .pi/work.json, .github/workflows/ci.yml"
  - "extension/src, extension/smoke-tests (counts and greps)"
  - "docs/audit-spec.md, docs/audit-code-search-policy.md, docs/audit-vipune-policy.md"
  - "pi-prompts/audit.md"
verified_at: b403918a5359
---
# Audit

> Automatically generated and not verified. Generated 2026-12-01.

Standards-first audit of the whole repository. **Nothing was fixed here**; each finding is
listed with its evidence and, where work is warranted, as a **proposed ticket for the person
to open**.

## How the audit was run, and its limitation

`/audit` was not executed: the `tehas` and `pi-rukas` binaries for the verb are not on this
dispatch's `$PATH` (`command -v tehas` → not found; the verb lives behind
`pi-rukas-headless`, and `/audit` is a PM-level command, which this role is not). So the
audit was performed by hand, following **pi-rukas's own standards-first playbook** —
`pi-prompts/audit.md` (Phase 1 standards discovery → Phase 2 parallel passes → Phase 3
synthesis) with `docs/audit-spec.md`, `docs/audit-code-search-policy.md` and
`docs/audit-vipune-policy.md`.

**Limitation, carried into every finding below, as the playbook requires**: the three
standard passes (convention drift & dead code / bugs & risky assumptions / architecture
drift & test gaps) were run by **one context instead of three disjoint specialists**, and
the audit-v2 evidence spine (#2632) that would make findings harness-verified does not exist
yet. So: **no finding here is graded CRITICAL**, and every high-severity row states its own
evidence rather than resting on a claim. Counts are mechanically measured; judgements are
marked.

Standards were derived from the repository itself, in this precedence: `AGENTS.md`
(documented) → the enforced gates (`.pi/verify-cmd*`, `.pi/work.json`, `ci.yml`, biome,
tsconfig, the ratchet tests) → `tehas-standard v2` as named by `tehas.toml` → inference
from code, labelled as such.

## Verdict

**ISSUES_FOUND — the repository is healthy on discipline and incomplete on conformance.**
Its own standards are enforced by real, canaried gates and are among the strongest
engineering conventions the auditor has seen in a repo this size: no suppression escape
hatches in use, 474k lines of test against 284k of source, shrink-only ratchets instead of
new knobs, every gate shipped with a test proving it can fail.

Where it falls short is **the standard it says it follows**: `tehas.toml` declares
`[standard] version = "v2"`, and tehas-standard v2 §4 requires five artifacts plus a CI job
that this repository does not have (A1). The second theme is **one standard, two
implementations** — lean and classic `/work` enforce review, budget and merge authority
differently, and both are current (A2). The third is the **unenforced claim**: several
surfaces (the agent-surface baseline; the AGENTS.md merge grant vs `.pi/merge-authors`)
assert things that nothing checks.

## Findings

Format: category · severity · confidence · standard source · evidence · why · proposed next action.

### A1 — the declared standard's required artifacts are absent

- **architecture-drift / quality-gate** · **high** · confidence **high** · standard: *documented*
  (tehas-standard v2 `coding.md` §4 and §5).
- Evidence: `tehas.toml` → `version = "v2"`. v2 §4: "A repository at `v2` keeps `AGENTS.md`'s
  architecture section, `docs/architecture.md` (the knowledge map, ports, departures,
  grades), `docs/architecture-review.md`, `docs/architecture-rubric.md`, `architecture.toml`
  and `scripts/architecture.py`, and runs the `architecture` job on every pull request."
  In this tree: `ls docs/architecture* architecture.toml scripts` → **none exist**;
  `.github/workflows/` holds `ci.yml`, `cleanup-images.yml`, `publish-image.yml`,
  `release-please.yml` — **no `architecture` job**. `AGENTS.md` contains no mention of
  tehas-standard at all (`rg -n 'tehas-standard|tehas.toml' AGENTS.md` → 0 hits); the pointer
  lives in `.tehas/README.md` instead of "its first section" as §4 requires.
- Why it matters: §5's ratchet ("one check per piece of knowledge with a grep-findable name,
  its files allowed, its `max`, and a `why` when the `max` is above zero"; a count *below*
  its max also fails) is the mechanism that keeps R1/R2/R4 from decaying. Without it,
  conformance is unverifiable and the declaration is decorative. It also means **no CI job
  fails when a supplier's path or an untyped value is added**, so findings A3 and A4 below
  will regrow.
- **Proposed ticket**: "Adopt tehas-standard v2's architecture test: vendor
  `scripts/architecture.py`, write `architecture.toml` with today's counts as the ratchet
  floors, add the `architecture` job to `ci.yml`, and add `docs/architecture.md` (knowledge
  map, ports, departures, grades)." Note `.github/` is a **gate file**, so the CI half needs
  an operator to admit the path. This is the single highest-value conformance change
  available.

### A2 — one standard, two engines: review, budgets and merge authority differ

- **architecture-drift** · **high** · confidence **high** · standard: *documented*
  (AGENTS.md §7, "one doctrine, do not fork a third tool-running spine" from #2632's own
  sequencing guardrail; tehas-standard R1 "one owner for each piece of knowledge").
- Evidence: `docs/lean.md` §"Limits today" states it: the old driver is
  `extension/src/work-driver.ts` (state `.pi/work-state/<issue>.json`) and lean is
  `extension/src/lean/` (state `.pi/lean-state/<issue>.json`), "Neither reads the other,
  and lean has no grouping, no explore, no plan step and no merge-authority gate", and
  "`land` takes the merge grant from `.pi/work.json`, not from `AGENTS.md`" whereas `/work`
  resolves it from doctrine at the base sha **plus executed forge evidence**. Meanwhile
  lean's review is disclose-only on direct heads (#2741, #2737) while classic runs the
  adversarial loop + six lenses (AGENTS.md §1). Both engines are actively merged into.
- Why it matters: three different answers to "who may merge" (AGENTS.md grant /
  `.pi/merge-authors` / `work.json.autoMerge`) and two different review bars is R1 violated
  at the system level, and it is already producing tickets: **#2655** is exactly this
  contradiction ("AGENTS.md grants agents squash-merge authority but `.pi/merge-authors`
  vetoes by PR author identity, so a fully-gated PR by a non-listed author parks forever").
- **Proposed ticket**: "Name one merge-authority owner: one module that reads
  `AGENTS.md`'s grant, `.pi/merge-authors` and `.pi/work.json.autoMerge` and returns one
  answer to both drivers; both drivers consume it." Land #2655 and #2629 inside it rather
  than as separate patches. A second ticket should record, in `docs/lean.md` and
  `AGENTS.md` §7, which engine new review work belongs to.

### A3 — untyped data crosses seams (R4)

- **drift** · **medium** · confidence **medium** (a count is mechanical; "does it cross a
  seam" is a judgement the auditor did not read all 69 files to confirm) · standard:
  *documented* (tehas-standard R4 "No untyped value… travels past the adapter"; AGENTS.md
  §12 "Avoid `any` — use `unknown` and narrow with type guards. If you must cast, comment
  WHY").
- Evidence: `rg -c ': any|as any' extension/src` → **69 files**. `rg 'biome-ignore'
  extension/src` → 13 lines. Zero `@ts-ignore` / `@ts-expect-error` / `eslint-disable` /
  `# noqa` (the two apparent hits are literal advice strings in
  `extension/src/agents-md/scaffold.ts:185,222`, i.e. boilerplate text about those very
  flags — **not** suppressions; checked, because a false count here would have been the
  finding's own failure mode).
- Why it matters: R4's checking mechanism is a count "kept until it is zero", which is A1's
  missing ratchet. Note the honest counter-evidence: this is a harness whose most dangerous
  surfaces (`headless/cli.ts`, `lean/config.ts`, `forge-*-mapping-shapes.ts`,
  `pi-event-shapes.ts`) do parse at the edge and refuse, and `headless.md` documents typed
  error objects (`failure.kind`, `error.code`) plus a `--capabilities` contract. So the
  realistic band is **partial**, not absent.
- **Proposed ticket**: none on its own — fold a `untyped` check into A1's `architecture.toml`
  with today's count as the floor and a `why`.

### A4 — dead code and duplicated doctrine, mostly in the prose layer

- **dead-code** · **medium** · confidence **medium** · standard: *inferred* + AGENTS.md §6
  ("Prefer deleting to adding").
- Evidence, each verified:
  - `docs/README.md`'s MCP line still describes "installing `pi-mcp-adapter`" while
    `docs/mcp.md` states there is **no bridge to install** since Pi 1.0.0's native MCP
    (migration note: re-run `./install.sh`). One file contradicts the other; `install.sh` is
    the current truth.
  - `docs/audit-vipune-policy.md` header: "Status: **Draft** — Addresses #36" — it is the
    policy this ticket's own storage rules depend on, still Draft.
  - `#2433` (open) — "prune prompts that no manifest names after a successful build": by
    its own title there are prompt modules assembled by nothing.
  - **`.tehas/wiki/log.md`: "design system: extension/src/write-fence-deletion-tokens.ts"**
    — a mechanical sweep false positive recorded as a finding in the onboarding log (that
    file is write-fence logic). Left in place (log entries are never rewritten); corrected in
    `design-system.md`.
  - Positive finding worth stating: **there is no stale-comment or TODO graveyard** —
    `rg 'TODO|FIXME|HACK' extension/src` → 4 lines, all quoted prompt/boilerplate strings.
- **Proposed tickets**: (1) fix the stale `docs/README.md` MCP description and set
  `audit-vipune-policy.md`'s status honestly (a 10-minute docs change, and cheap trust);
  (2) land #2433 so unmanifested prompts cannot accumulate.

### A5 — surfaces that assert without a check

- **quality-gate** · **medium** · confidence **high** · standard: *documented* (AGENTS.md §7:
  "A gate checks executed evidence, never a child's claim"; "Prose is convention; a hook or a
  test is enforcement").
- Evidence: `docs/spec-agent-surface-baseline.md` states its own enforcement status verbatim:
  "the three canaries below are **PLANNED — none exists yet**, so every count in this
  document is an unenforced assertion today… the honest count of mechanical checks pinning
  this baseline is **zero**", and the one assertion that exists
  (`mcpCount === 14` in `test-codemode-activation.ts`) "is a tautology". The consequence is
  documented in the same file: a lens-fix developer was told to run `bunx tsc --noEmit` and
  its bash map grants neither `bunx` nor `node`.
- Also in this finding, and cheaper: `AGENTS.md` §1's own command block
  (`bash smoke-tests/lib/verify-loop.sh smoke-tests/test-*.ts`, no `--jobs-from-host`, no
  timing ceiling) differs from the shipped gate `.pi/verify-cmd`; `.tehas/README.md` quotes
  the full form and `AGENTS.md` does not. Both are "the §1 gate" and they are not the same
  command.
- **Proposed ticket**: "Write the three agent-surface canaries that
  `docs/spec-agent-surface-baseline.md` already specifies (prompt claims ↔ runtime roster,
  bash-map completeness for the commands role prompts name, and the MCP/codemode
  grant-vs-declaration check), replacing the tautological `mcpCount === 14`." This closes a
  class of wasted dispatches rather than one bug. **Do not** also add a prose rule.

### A6 — sandbox posture is weaker than the doctrine's own language implies

- **drift** · **medium** · confidence **high** · standard: *documented* (AGENTS.md §3
  "Confine with it; don't trust it as a fence"; `docs/sandbox.md` "v1 does NOT include"
  egress filtering).
- Evidence: `devcontainer.json` forwards the docker socket and SSH agent **by default**
  (`PI_ENSEMBLE_NO_DOCKER_SOCKET=1` / `PI_ENSEMBLE_NO_SSH=1` to opt out) and `runArgs: []`
  with the comment "v1 ships without an egress firewall — the container can reach any
  network"; `remoteEnv` forwards 13 provider keys plus `GH_TOKEN`/`GITHUB_TOKEN`. The repo
  is honest about this in three places, so this is not concealment — it is a gap between the
  honest default and the two open epics that would change it (#1729 Level-2 cage, #1721–#1728;
  and audit-spine #2632, which **refuses** today's posture: it requires both opt-outs).
- Why it matters for the roadmap specifically: **#2632 cannot be dogfooded on the default
  sandbox**, and it is the next release's centrepiece in `roadmap.md`.
- **Proposed ticket**: "Decide the sandbox default before the audit spine dogfoods: either
  ship a `--cage`/profile that sets `PI_ENSEMBLE_NO_DOCKER_SOCKET=1` + `PI_ENSEMBLE_NO_SSH=1`
  with the host-side broker from #1724, or record that the spine runs only in a host-run
  confined profile." Sequence with #1729 rather than duplicating it.

### A7 — three capacity walls are about to bind

- **quality-gate** · **medium** · confidence **high** (all three measured now) · standard:
  *enforced* (the ratchet tests themselves).
- Evidence: `extension/src/lean/` = **27,999 lines against a 28,000 hard cap**
  (`test-lean-size-cap.ts`); `AGENTS.md` = **27,998 bytes against a 28,000 ceiling**
  (`test-agents-md-static.ts`) — **two bytes of headroom**; `extension/timing-allowlist.json`
  `baseline_count: 32`, shrink-only.
- Why it matters: these are not bugs, they are **the design constraints that any next change
  must respect**, and they explain behaviours that otherwise look odd (why the tehas sections
  live in `.tehas/README.md`, why #2753 says "This change should shrink it"). A contributor
  adding one sentence to AGENTS.md fails CI and will not know why.
- **Proposed ticket**: none — recorded so the next planner budgets for it. If someone wants
  AGENTS.md headroom, the way to get it is the move #2742 already started: prose that is
  reference material belongs in `docs/`, and doctrine files keep only the rule.

### A8 — `test-file-size-limit.ts`'s own comment names an out-of-date file, and the standard's CI gap is invisible to every gate

- **test-gap** · **low** · confidence **medium** · standard: *inferred*.
- Evidence: the header still cites `bin/pi-ensemble` (542 lines) as its motivating case; the
  wrapper is `bin/pi-rukas` (495 lines) today. Harmless, but it is the kind of thing that
  makes a reader distrust a header — and this repo's headers are its documentation.
- Also low: no CI job runs any scanner. `rg` for semgrep/gitleaks/osv-scanner/trivy/cosign
  finds only `test-reviewer-doc-lane.ts` asserting the reviewer prompt no longer *prescribes*
  them (#1992 AC6) — and **#198** (cosign signing + trivy scan on `publish-image.yml`, open
  since 2026-06-12) is the unbuilt item. The 4-day embargo and registry-only rules are real
  mitigations, so the gap is narrower than it sounds.
- **Proposed tickets**: correct the header line opportunistically (a comment fix, not a
  ticket); for #198, keep it where the roadmap puts it (0.20, with the package publishing).

## Findings that were looked for and NOT found

Stated so their absence is distinguishable from a gap in the sweep:

- **No suppression escape hatches in `extension/src`**: 0 `@ts-ignore`, 0 `@ts-expect-error`,
  0 `eslint-disable`, 0 `# noqa`/`type: ignore` (13 `biome-ignore` lines exist; AGENTS.md §1
  forbids them "to bypass", so they warrant a look at whether each states a reason).
- **No TODO/FIXME/HACK debt** (4 hits, all quoted strings).
- **No oversized source files**: every `.ts`, `.sh` and workflow `.yml` in the repo is ≤500
  lines (`files_over_500` → 0 results).
- **No secrets in the tree**: only *names* of keys are committed (`devcontainer.json`,
  README); values are forwarded from the host at runtime.
- **No tracked generated fixtures**, no committed `dist/`, no second lockfile.
- **No second executor seam** — `extension/src/exec.ts`'s `execp(cmd,{argv})` is the single
  exec seam and `test-exec-argv-contract.ts` guards it (recorded in #2632's references and
  consistent with the tree).
- **No dependency drift**: the two `package.json` versions, `.release-please-manifest.json`
  and the Latest GitHub release all say `0.16.1`; the Pi pins are co-moved and the drift gate
  passes.
- **No dead gate file**: `.pi/smoke-cmd` is legitimately absent and the comment in
  `.pi/smoke-cmd-timeout-ms` says so ("this repo has none, so the gate notes the omission and
  never runs").

## Local gate results, run in this worktree (executed, not claimed)

- `bun run build` — **pass** (6 role prompts; project-manager 127K).
- Fast tier `cd extension && node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json`
  — **pass**; `bun run check` — **pass** (biome, "Checked 1416 files… No fixes applied").
- `bun run smoke-tests/test-agents-md-static.ts` — **pass**: `27998 <= 28000`, no issue
  references, canaries witnessed.
- `bun run smoke-tests/test-pi-version-drift.ts` — **pass**: "site census: no unknown Pi
  version literals", 14 declared sites matched, closing "All pi version-claim checks passed."
- Biome does **not** process `.md` (`biome check .tehas/wiki/` → "Checked 0 files"), so the
  wiki pages cannot break `bun run check`; the size gate excludes Markdown by design
  (`test-file-size-limit.ts` names `docs/troubleshooting.md` as the reason).
- The **full** verify suite was **not** run — per instructions the driver runs it on this
  worktree.

## Vipune (step 13, per `docs/audit-vipune-policy.md`: durable results only)

Searched first (`vipune search "architecture"`, `"conventions"`, `"gate" --memory-type guard`,
`"merge authority"`, `--no-hybrid --recency 0.0 --limit 5..10 --no-touch`): **no existing
project memories** — this is the factory's first onboarding, so there was nothing to supersede
and no duplicate risk. Stored 8 durable rows (architecture, the two-engine split, conventions,
the gate, what is canonical, the versioning scheme, the lean capacity walls, the sandbox
posture + merge-authority unknown), each one line with its status, source and wiki page.
Not stored: the individual findings above (that is the bug-tracker use the policy forbids) —
they live here and become tickets when the person opens them.

## Summary table

| # | Category | Severity | Confidence | Standard | One-line action |
|---|---|---|---|---|---|
| A1 | architecture-drift / quality-gate | high | high | documented (ts v2 §4/§5) | vendor `architecture.py` + `architecture.toml` + the CI job + `docs/architecture.md` |
| A2 | architecture-drift | high | high | documented (R1) | one merge-authority owner, consumed by both drivers |
| A3 | drift | medium | medium | documented (R4) | a `untyped` ratchet row inside A1 |
| A4 | dead-code | medium | medium | inferred | fix the two stale docs lines; land #2433 |
| A5 | quality-gate | medium | high | documented (§7) | write the three agent-surface canaries |
| A6 | drift | medium | high | documented (sandbox.md) | decide the sandbox default before the spine dogfoods |
| A7 | quality-gate | medium | high | enforced | record the three walls; budget headroom |
| A8 | test-gap | low | medium | inferred | opportunistic comment fix; #198 stays in 0.20 |
