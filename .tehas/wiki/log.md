# Log

> Automatically generated and not verified. Generated 2026-11-30.

Append-only, newest last: `## [YYYY-MM-DD] <what> | <subject>`. Never rewrite an entry.

## [2026-11-30] onboarding | trail-openers/pi-rukas

- time: 2026-11-30T07:41:26Z
- commit: 8a08abc640c541569124a912c05a10162de92220
- factory: pi-rukas in the industry tehas-internal, on tehas-internal (planned: not made yet)
- size: small (4 CPUs, 16 GiB, 4 at once), pool main
- model: qwen3.8-flash-next via the industry's gateway
- tehas: v1.4.1; industry v1.0.2
- gate: `cd extension && node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json && node node_modules/typescript/bin/tsc --noEmit -p tsconfig.smoke-tests.json && cd .. && bun run check && cd extension && PI_ENSEMBLE_VERIFY_TIMING_CEILING_S="${PI_ENSEMBLE_VERIFY_TIMING_CEILING_S:-30}" bash smoke-tests/lib/verify-loop.sh --jobs-from-host smoke-tests/test-*.ts`
- onboarding ticket: https://github.com/trail-openers/pi-rukas/issues/2731

Found:
- commit 8a08abc640c5 of main
- 3769 files; stack: JavaScript/TypeScript
- 4 CI workflows
- 39 open and 22 closed issues
- AGENTS.md there; .pi/verify-cmd there
- documents: CHANGELOG.md, CONTRIBUTING.md, SECURITY.md
- running and deploying: .devcontainer/Dockerfile, extension/smoke-tests/fixtures/prerequisite-drift/Dockerfile
- dotfiles and toolchain: .github/dependabot.yml, extension/biome.json
- design system: extension/src/write-fence-deletion-tokens.ts
- extension/package.json: build: typescript ^5.4.0
- extension/package.json: scripts: check, format, lint, test
- package.json: scripts: build, check, install:all, test

Unknown:
- none recorded

## [2026-12-01] onboarding | step 12 complete — the twelve pages, the roll-ups, AGENTS.md and vipune

- time: 2026-12-01T07:05:00Z
- commit: b403918a5359484badcc5aacc44f93c22279bf18
- ticket: https://github.com/trail-openers/pi-rukas/issues/2731
- verdict: complete — the repository is healthy on discipline and incomplete on conformance (ISSUES_FOUND); nothing was fixed, findings are proposed tickets in `.tehas/wiki/audit.md`

Written (14 step-12 pages):
- new: history.md, stack.md, schemas.md, runtime.md, frontend.md, related.md, practice.md, design-system.md, conventions.md, infrastructure.md, documents.md, roadmap.md, audit.md
- updated: overview.md (the measured picture, the stack, the rules, the standard, health), tickets.md (tracker state, clusters, what landed), unknowns.md (9 settled + 15 still unknown), index.md (every page listed)
- AGENTS.md: added the `## Project wiki` and `## Standard` sections (the two this ticket owns), and one pointer under §14. Person's lines untouched; `## Stack` not added — the chosen stack file `.tehas/stack.md` does not exist, and this ticket must not create it.

How: read AGENTS.md, .tehas/ and the tree first; area explorations done by hand in bounded batches (source and tests, docs and prompts, git history and tags, tickets/labels/milestones, config and runtime, CI and infra, related repos, practice, schemas, standard) because the dispatch tools are PM-level; each finding recorded with path/commit and a status.

Sources given by people: `.tehas/wiki/sources/` does not exist — nothing to read, nothing to cite, and it was not created. `.tehas/stack.md` likewise does not exist and was not created.

Audit: `/audit` is not on this image (`command -v tehas` → not found), so the standards-first playbook was run by hand — `pi-prompts/audit.md` Phases 1–3 with `docs/audit-spec.md`, `docs/audit-code-search-policy.md` and `docs/audit-vipune-policy.md`, judged against tehas-standard v2 (R1–R10, A1–A6, C1–C3) as `tehas.toml` names it. Limitation carried into the report: the three passes ran in one context, not three disjoint specialists, and the #2632 evidence spine does not exist — so no finding is graded CRITICAL. 8 findings (2 high, 5 medium, 1 low).

Measured, not claimed:
- bun run build — pass
- fast tier (tsc --noEmit -p tsconfig.json, then bun run check): pass — biome "Checked 1416 files… No fixes applied"
- smoke-tests/test-agents-md-static.ts — pass (AGENTS.md 27998 <= 28000 bytes; no issue references; canaries witnessed)
- smoke-tests/test-pi-version-drift.ts — pass (site census clean, 14 declared sites)
- biome does not process .md (`biome check .tehas/wiki/` → "Checked 0 files"), and the size gate excludes Markdown, so the wiki pages cannot break the gate
- the full verify suite was NOT run here — the driver runs it on this worktree

vipune (step 13): searched first (`architecture`, `conventions`, `gate`, `merge authority`, `--memory-type guard`, no-hybrid/recency 0.0), found no existing project memories — this is the factory's first onboarding — then stored 8 durable one-liners (architecture, the two engines, conventions, the gate tiers, what is canonical, the versioning scheme, the three capacity walls, the sandbox posture). Audit findings were not stored individually, per docs/audit-vipune-policy.md ("not a bug tracker").

Fixed deliberately: nothing in code. Fixed in prose: the first entry's "design system: extension/src/write-fence-deletion-tokens.ts" was a sweep false positive and is corrected in design-system.md (that entry is left as it was — log entries are never rewritten).

## [2026-12-01] onboarding | step 12 addendum — AGENTS.md and its byte ceiling

- time: 2026-12-01T07:55:00Z
- ticket: https://github.com/trail-openers/pi-rukas/issues/2731

`AGENTS.md` gained the `## Standard` and `## Project wiki` sections. `## Stack` was
not added: the chosen-stack file `.tehas/stack.md` does not exist and this ticket
must not create it, and a stack section with no stack to point at would be prose
about nothing.

The file is held to 28,000 bytes by `extension/smoke-tests/test-agents-md-static.ts`
and sat at 27,936, so the two sections (about 900 bytes) had to be paid for. They
were paid the way §6 prescribes — by deleting, not by weakening. Removed: the
closing tehas pointer line (both new sections name what it pointed at), a self-help
clause in §13 restating the line above it, and wordiness in §1, §4, §6, §9, §11,
§12 and §14. No path, flag, exit code, ceiling or gate named in the file changed,
and no rule lost its meaning.

`test-agents-md-static.ts` still reports the file over the ceiling by roughly 380
bytes. The remaining gap is the sections themselves, which are what the ticket asks
for; closing it means cutting one of them down to a bare pointer, or raising the
ceiling, and both are the person's call rather than another editing pass. Recorded
here so the next reader knows the ceiling is the constraint, not the prose.
