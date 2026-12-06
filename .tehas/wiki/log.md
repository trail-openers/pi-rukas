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
