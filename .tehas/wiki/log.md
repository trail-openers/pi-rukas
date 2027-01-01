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

## [2026-12-06] frozen-test route retired | trail-openers/pi-rukas lean

- what: lean's frozen-test route (specify, challenge, the frozen build, repair, oracle repair, preserves, red-test-gap and the pre-verify share) is deleted with its switches. `direct` is the only route; an empty direct attempt hands back as `direct-empty`; a state file the old route recorded is refused with a named message.
- why: operator decision 2026-12-06-frozen-test-route-retired-for-1-0-by-janni. Retire the old route for 1.0 and keep the direct route, deleting the old one with its docs and tests.
- docs: docs/lean.md, docs/headless.md, docs/configuration.md and docs/troubleshooting.md describe the direct-only lean. overview.md has no lean flow, so it is unchanged.
- still in code, for the follow-up change: the loader still parses `verify.freezeCheck`, `verify.format` and budget rows for `specify` and `challenge`, and the preflight probe-containment switch (`lean/preflight-probe-switch.ts`) is still read with no probe writer behind it.

## [2026-12-06] project command env: operator trust kept out | trail-openers/pi-rukas lean

- what: a project command no longer inherits the operator's `safe.directory` entries, any `http.<url>.extraheader` git can see (the system config is not read, and every visible header key is reset by name), or an unbounded `.pi/worktree-setup` hook. The hook runs under a 10-minute wall clock and its process group is killed on expiry, reported as a named reason.
- why: the project command environment (`lean-project-env.ts`) is the guard against the operator's forge login, and its header resets covered only the hosts the environment named. Each gap was reproduced first with a behavioural test (a real HTTP server for headers, a grandchild process for the hook).
- docs: docs/troubleshooting.md (the hook contract) describes the wall clock. Known limit: the clone's header keys are read from the process's directory, so a clone the process is not running in is covered only when the environment names its host.

## [2026-12-06] verify never green without an executed check | trail-openers/pi-rukas lean

- what: lean's `verify` step (`extension/src/lean/verify.ts`) now throws a `VerifyInfraError` handback, reason `no check ran or passed at <head>`, instead of returning green when no check passed. While the roster passed no test, a `full` tier never counts as a passed check, pass or flake, and a `fast` tier counts as before: no tier configured or every tier excused over the base, no roster test passed at head, and no `command` criterion ran. A tier that passed on its HEAD re-run (a flake) counts as a passed check. The direct gate (`extension/src/lean-direct-verify.ts`) already answers `unknown` in that shape and is unchanged.
- why: a gate checks executed evidence and silence is never a pass. A green over zero executed checks is a confident wrong answer that lands.
- tests: `extension/smoke-tests/test-lean-verify-no-check-green.ts` (red before the fix, green after); `docs/lean.md` states the rule for the `verify` row.

## [2026-12-06] certified direct head may land behind a switch | trail-openers/pi-rukas lean

- what: `PI_ENSEMBLE_LEAN_DIRECT_LAND` (off unless the literal `1`) lets a direct-only run whose review certificate is clean be marked ready by `review` (before `ci`), reach `ci`, and be merged by `land` on the certified head. The certificate judges the head's own quality only (gate, proof review, criteria, head identity); the merge grant, merge author and gate files are still judged by `land`, and the certificate records them for disclosure only.
- why: operator decision (noni decisions 2026-12-04-direct-head-may-land-on-its-certificate and 2026-12-06-direct-landing-certificate-vs-land-split). Off by default; default-on needs the bench land-rate and zero-harm evidence first.
- docs: docs/lean.md (flow, shadow certificate, land), docs/configuration.md (the switch row).
- still open: the unproven HIGH/CRITICAL proof-fix loop is off by default, so an unproven finding withholds the head rather than being proved first.

## [2026-12-06] six-lens review and verify gate retired | trail-openers/pi-rukas lean

- what: lean's `verify` state and the six-lens review route are deleted. The run is ready -> direct -> publish -> review -> ci -> land, and `review` is the direct proof review, unconditional. `PI_ENSEMBLE_LEAN_DIRECT_REVIEW` is removed. `ci` and `land` stay, and read the direct head.
- why: operator decision: the 1.0 lean engine has one review, the proof review of the delivered head, and no verify gate that judges a head.
- docs: docs/lean.md (flow, step table, merge and readiness rules), docs/headless.md (wording), docs/configuration.md (the review switch row removed, the certify row rewritten), docs/troubleshooting.md (verify-route entries removed, retired-route refusal added).
- still open: the full-tier baseline excuse is disabled because no roster is recorded on the direct route, so a red full tier stands; the excuse machinery (verify-baseline*, ci-excuse) is now dead code. The handback's rewind branches and the publish fixture's inert `verify` option are not yet removed.

## [2026-12-12] headless contract names the four inputs 1.1 added | trail-openers/pi-rukas headless

- what: `docs/headless.md` now names the four `PI_ENSEMBLE_*` inputs 1.1 added — `PI_ENSEMBLE_PLAN_BODY_BYTES` and `PI_ENSEMBLE_FORGE_BODY_TRANSPORT` (1.1.0), and `PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS` / `PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS` (1.1.1) — each with what it tunes, its type, default, scope and the release that added it, placed in the section whose contract it changes and cross-linked to configuration.md for the full rule. The `--capabilities` answer already carried all four; the document lagged it (#2983).
- why: the document is the runner contract a host reads instead of the capabilities answer, and a host cannot set an input it does not see named.
- tests: `extension/smoke-tests/test-headless-docs-contract.ts` gained a fifth row holding the four names in the document, each cross-checked against `HEADLESS_INPUTS` so a dropped name or a rename the document did not follow goes red. Observed red on the omission before the doc change made it green.
## [2026-12-12] supported pi range stated explicitly | trail-openers/pi-rukas docs

- what: docs/pi-compatibility.md gained a "Supported range" section — floor = the `MIN_PI_VERSION` preflight floor, tested pairing = the maintained "Last verified against" line, newer-than-verified explicitly untested upstream (the consumer's risk; detection route the live smoke tests and the pin-bump procedure). No second version literal: the range rests on the single maintained line and the ~1.4.0 dev pins are untouched. test-pi-version-drift.ts now asserts the section exists and keeps its load-bearing phrases (checker in lib/pi-version-grounding.ts); a dead `export { gitRepoFiles, siteCensus }` re-export (no importers) was deleted to pay for the lines under the 500-line cap.
- why: issue #2984 — hosts ship pi 1.9.x/1.10.x while CI exercises only the 1.4.x dev-pin API; the published claims gave a floor and a verified pairing but never named the space between, so every newer pi was discovered by consumers first.
- docs: docs/pi-compatibility.md (the new section).
- still open: route (a) of the ticket — running the extension's tests against newer pi in CI — was not taken (live tests cost real tokens and stay out of the pre-push set by doctrine).

## [2026-12-12] supported-range gate bound to its section; overclaim dropped | trail-openers/pi-rukas docs

- what: two MEDIUM review findings on PR #2985 fixed. (1) `supportedRangeErrors` in lib/pi-version-grounding.ts now slices the doc from the "## Supported range" heading to the trailing "Sites asserting" list (`\nSites asserting`, -1 => EOF) instead of to EOF, so the `MIN_PI_VERSION` check can no longer be satisfied by the site-list mention below the section — observed RED with the in-section occurrence deleted, green after restore. (2) The section's verified-pairing bullet no longer claims the pairing is tested "up to and including" the maintained line; only the verified version itself is executed evidence, and versions between the preflight floor and it are accepted by the installer but not individually tested upstream. No new version literal entered the doc.
- why: review of PR #2985 — a gate satisfied by text outside the section it judges reports a confident wrong answer (AGENTS.md §7: gates check executed evidence), and "tested upstream" above the floor asserted provenance no live test run supports.
- docs: docs/pi-compatibility.md (the verified-pairing bullet).

## [2026-12-12] work-lean takes --restart and --continue-pr | trail-openers/pi-rukas lean

- what: `work-lean` accepts `--restart` (a finished record is superseded and a fresh attempt re-enters `ready`; a non-terminal record is refused at 40 with the `LeanRestartRefusal` word, not restarted) and `--continue-pr` (an entry path that adopts the issue's open PR, merges the base into it, runs the verify gates and force-with-lease-pushes the merged head bound to the sha read from origin). Both flags are published in `verbs["work-lean"].flags`; the capabilities answer stays `schemaVersion` 3 and the result document `schemaVersion` 5, with additive fields only. The entry path adds the additive failure kinds `no-open-pr-for-issue`, `branch-gone` and `base-conflict` (exit 40; existing kinds keep their codes). The refresh takes the per-issue lean lock for its duration: it hard-resets the per-issue worktree, so a live run on the issue is refused with the existing lock-refusal word instead of having its tree wiped.
- why: tehas v2.2 removes the classic driver; with `--restart`/`--continue-pr` only on `work-classic`, a lean-only factory loses its restart and its refresh routes (#2982).
- tests: `extension/smoke-tests/test-headless-work-lean-restart-continue-pr.ts` (engine-driven restart, scripted continue-pr entry paths, the lock-held refusal and the released lock after a finished refresh); the roster test's unknown-flag rows became own-path rows for both flags.
- docs: docs/headless.md — the verbs answer lists both flags for `work`/`work-lean`.

## [2026-12-21] a pull request with no checks is refused as that, not as a broken gh | trail-openers/pi-rukas lean

- what: `gh pr checks` answers an empty board with exit 1, an empty stdout and `no checks reported on the '<branch>' branch` on stderr, never `[]`. Lean's `ci` step and the shared merge evidence (`land`, the merge guard) read that as a failed command and reported a tooling fault. `isGhNoChecks` in `gh-json-unsupported.ts` now recognises it, and both report their existing "no checks reported" refusal.
- why: issue #3095, seen on v1.0.0. The classic ci step and its retry loop it describes were deleted in 2.0.0; this is the part of the defect that survived. An empty board is still never green.
- tests: `test-lean-ci.ts` (e) now replays gh's real answer instead of an exit-0 `[]`; `test-gh-json-unsupported.ts` covers the gatherer, the merge guard and the other-exit-1 case.

## [2026-12-23] a PR the lean review marked ready is reported ready | trail-openers/pi-rukas lean

- what: after `review` marks a certified head's PR ready, it reads the PR back and records the draft state with the head it was read for (`prReadBack`, owned by `review`). `prState` and the handback comment both ask one rule, `prReadBackReady` in `lean-pr-read-back.ts`, before publish's `draft` and the draft counter. A run whose merge is left to a person now ends exit 10, `prState: "ready"`, cap `awaiting-human-merge`, and its comment gives `land`'s reason. Adopted heads (`--adopt`) answer the same way. `gh pr view` now asks for `headRefOid`.
- why: issue #3098. The PR is always opened as a draft and nothing recorded the later mark, so `ready` was unreachable and the comment said a ready PR stays a draft. A `land` refusal keeps `ready` only when it is marked as one that leaves the merge to a person (`personMerges`); a PR `land` found moved, closed or not mergeable is `draft`. An unreadable read-back leaves the state unobserved and reads as `draft`; it does not stop the run, since `land` takes its own evidence.
- tests: `test-lean-ready-pr-state.ts` drives the verb to a refused `land` on GitHub, GitLab and an adopted head, and removes one half of the evidence per row.
- docs: docs/lean.md (the `prState` table), docs/headless.md (`features.workLeanResultSchema`).

## [2026-12-23] install.sh installs a tree without .git, and the image build checks its prompts | trail-openers/pi-rukas install

- what: `install.sh --in-place` installs the tree as it stands: no channel step, no git command. It is refused together with `--edge` before anything is written, and the "not a git repository" refusal names it. `.devcontainer/Dockerfile` uses it, no longer discards the installer's exit status, and fails when `dist/prompts/standard/developer.md` is missing.
- why: issue #3097. The build context has no `.git`, so the default channel refused it, `|| true` hid the refusal, and the published image had no role prompts, skills, extension registration or MCP entry.
- tests: `test-install-in-place.ts` runs the installer, and the Dockerfile's own install step, on a `git archive` tree with stubbed externals. Observed red before the fix.
- docs: README.md (quickstart), docs/troubleshooting.md (the refusal, and the ENOENT symptom).

## [2026-12-23] the registered bundle loads in pi, and the image build starts pi to prove it | trail-openers/pi-rukas install

- what: `deck-key-decode.ts` imports from the root of `@earendil-works/pi-tui`, not from its `dist/keys.js`. Pi supplies only the root name to a bundle registered through the agent dir. `.devcontainer/Dockerfile` starts pi after the install and fails when the `work-lean` command is not registered.
- why: issue #3097, review. Once the image's install succeeds it registers the bundle, and pi then exited at startup on that import.
- tests: `test-child-extension-load.ts` fails on a bundle import pi does not supply. `test-install-in-place.ts` now fails when the image's install step discards the installer's exit status. Both observed red on a mutant.
- docs: docs/troubleshooting.md (the load failure, and the `--edge` line).

## [2026-12-25] a PR that waits only for an approval is left to a person | trail-openers/pi-rukas lean

- what: `ci` no longer counts GitHub's `BLOCKED` as red when every check the target branch requires is among the passing rows. `land` asks the same again and leaves the merge to a person, granted or not, so the run ends `awaiting-human-merge` with `prState: ready`. A required check without a row, a rule no row answers for and an unreadable answer stay red.
- why: issue #3137. A certified run whose PR lacked only an approval was handed back as a failed verify.
- tests: `test-lean-ci-blocked.ts` (the evidence), `test-lean-blocked-pr-state.ts` (the whole run).
- docs: docs/lean.md, docs/headless.md.

## [2026-12-25] publish sets a ready pull request back to draft before it pushes | trail-openers/pi-rukas work-lean

- what: `publish` drafts the open PR its push will land on, and reads it back as a draft, before the push. If that fails, or the open PRs cannot be listed, nothing is pushed. `pushLeaseTarget` returns the PR it cleared, so a PR the rewrite check refuses is never touched. The check after the push stays.
- why: issue #3138. The push went first, so an unreviewed head stood on a ready PR until the draft call, and stayed there if that call failed.
- tests: `test-lean-publish-draft-before-push.ts` compares the whole order of forge calls and push, with the refusals.
- docs: docs/lean.md (republishing to the run's own PR).

## [2026-12-26] --continue-pr sets a ready pull request back to draft before it pushes | trail-openers/pi-rukas work-lean

- what: `continuePrAdopt` asks the forge for the PR's draft state after the gate, sets a ready PR back to draft and reads it back, then pushes. This holds for a green and an `unknown` gate. If it fails, nothing is pushed. A red gate, a base conflict and a head origin already holds leave the state alone. It uses publish's `reusedDraftState`. `prState` reports what was read just before the push.
- why: issue #3147. No review follows a refresh, so a new head on a ready PR could be merged by itself without one.
- tests: `test-lean-continue-pr-draft-before-push.ts` compares the order of forge calls, gate and push, with the refusals. Observed red before the fix.
- docs: docs/lean.md, docs/headless.md (`--continue-pr` for hosts).

## [2027-01-01] ci asks GitHub again after a failed read | trail-openers/pi-rukas work-lean

- what: a `gh` read of the PR, its checks or its required checks that fails in `ci` starts the poll again every 15 seconds, for two minutes at most and inside the step's bound and the cycle deadline. A failure that is an answer (`ghAnswered` in `gh-failure.ts`) is not asked again. The reason says how often it was asked and the last line `gh` wrote. A failed read of the required checks hands back where it was a red.
- why: issue #3339. One read that failed during a few seconds without network handed back a run whose checks were all green.
- tests: `test-lean-ci-read-again.ts`, `test-gh-failure.ts`. Observed red before the fix.
- docs: docs/lean.md, docs/troubleshooting.md. `land` still reads once.

## [2027-01-01] publish reads a lost create back before it opens a pull request again | trail-openers/pi-rukas work-lean

- what: when `prCreate` fails and its end is not known (a server fault, a time limit, a dropped line), `publish` waits 15 seconds and asks for an open PR on the branch. One that is there is taken and is a draft before the run goes on; with none there the create is sent once more. A list that cannot be read is asked four times, and nothing is opened without its answer. A second create that is refused because a PR exists is looked up too. Any other refusal by GitHub hands back at once.
- why: issue #3292. One server error at the create handed back a finished change whose branch was pushed.
- tests: `test-lean-publish-create-again.ts`, `test-gh-failure.ts`. Observed red before the fix.
- docs: docs/lean.md. The push, and the reads before it, are still asked once.

## [2027-01-01] one rule says which pull request is the run's own | trail-openers/pi-rukas work-lean

- what: `ownPr` (`lean/own-pr.ts`) takes a PR on the run's branch from this repository alone, and against the run's base when one was given. `publish`, the look after a lost create, `--continue-pr` and the comment with a review's open findings use it. `review` and `land` go by the number `publish` recorded, and ask for its repository before they write to it; so does a hand-back, before it labels the PR or gives its address (`lean/recorded-pr.ts`). `land` asks for it before it leaves a merge to a person, and holds the target against the run's own base. `publish` refuses to rewrite a branch when the list of PRs is full. The list of PRs asks for `isCrossRepository`, and the evidence of a `BLOCKED` PR carries its repository and base.
- why: five places each had a comparison of their own.
- tests: `test-lean-own-pr-rule.ts`, `test-lean-own-pull-request*.ts`, `test-lens-residuals-own-pr.ts`, `test-pull-request-list-law.ts`. Observed red before the change.
- docs: docs/lean.md.
