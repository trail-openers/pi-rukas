# tehas

How tehas works in this repository, kept out of AGENTS.md to hold it under
its byte ceiling (extension/smoke-tests/test-agents-md-static.ts).

## Verify

`.pi/verify-cmd` is the gate: `cd extension && node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json && node node_modules/typescript/bin/tsc --noEmit -p tsconfig.smoke-tests.json && cd .. && bun run check && cd extension && PI_ENSEMBLE_VERIFY_TIMING_CEILING_S="${PI_ENSEMBLE_VERIFY_TIMING_CEILING_S:-30}" bash smoke-tests/lib/verify-loop.sh --jobs-from-host smoke-tests/test-*.ts`. Run it before you say a change is done.

## Standard

`tehas.toml` names the standard this repository follows: [tehas-standard v2](https://github.com/tehas-app/tehas-standard/tree/v2/v2). Its `coding.md` names every rule, its `architecture.md` how the parts meet; read them before writing code, and follow them. Moving to a newer version is the person's decision.

## Project wiki

`.tehas/wiki/` is this project's wiki: read `index.md` first. `overview.md` is the state of the project, `tickets.md` its ticket history, `unknowns.md` what nobody knows yet, `log.md` an append-only record of what happened. Keep it current in the same pull request as the work: append to `log.md`, update the pages the work changes, and settle or add unknowns. Never rewrite an old `log.md` entry.
