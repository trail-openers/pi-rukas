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
