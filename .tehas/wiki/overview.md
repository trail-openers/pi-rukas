---
title: "Overview"
sources: []
verified_at: 8a08abc640c5
---
# Overview

> Automatically generated and not verified. Generated 2026-11-30.

As of 2026-11-30, commit 8a08abc640c5.

## What this is

<img align="right" width="220" src="assets/pirukas.png" alt="pirukas">

## Stack

JavaScript/TypeScript

## The gate

`cd extension && node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json && node node_modules/typescript/bin/tsc --noEmit -p tsconfig.smoke-tests.json && cd .. && bun run check && cd extension && PI_ENSEMBLE_VERIFY_TIMING_CEILING_S="${PI_ENSEMBLE_VERIFY_TIMING_CEILING_S:-30}" bash smoke-tests/lib/verify-loop.sh --jobs-from-host smoke-tests/test-*.ts`

## Rules

- canonical: the code
- never touch: nothing stated beyond secrets
- never without the person: deploys, live API calls and anything that spends money

## The factory

- factory: pi-rukas in the industry tehas-internal, on tehas-internal (planned: not made yet)
- size: small (4 CPUs, 16 GiB, 4 at once), pool main
- model: qwen3.8-flash-next via the industry's gateway
- tehas: v1.4.1; industry v1.0.2

## Onboarding

The factory's first ticket, https://github.com/trail-openers/pi-rukas/issues/2731: it learns the project, finds its design system, runs pi-rukas's /audit and fills this wiki.
