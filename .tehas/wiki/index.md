---
title: "Index"
sources:
  - ".tehas/wiki/*.md"
verified_at: b403918a5359
---
# trail-openers/pi-rukas wiki

> Automatically generated and not verified. Generated 2026-11-30.

What agents and people know about this project, kept current with the work.

## The pages

- [overview.md](overview.md): the state of the project, at a high level
- [history.md](history.md): the timeline from the git history and the tickets — eras, releases, tags, labels
- [stack.md](stack.md): the technologies and versions, each with its status, plus where the code differs from tehas-standard v2
- [schemas.md](schemas.md): the configuration and wire-format contracts — `pi-spec v1`, `.pi/work.json`, the headless CLI contract, the state files
- [runtime.md](runtime.md): how it runs, what it reads, and what a UAT environment would need
- [frontend.md](frontend.md): there is no interface — the evidence, and what the TUI surface is instead
- [design-system.md](design-system.md): there is none — the evidence, and the two things that stand in for one
- [conventions.md](conventions.md): the dotfiles and pins, and which rules are mechanically enforced
- [practice.md](practice.md): how the work has been done — comments, commits, PRs, changelog, test culture
- [documents.md](documents.md): every document, what it is for, which are current; where the decisions actually live
- [infrastructure.md](infrastructure.md): the four CI workflows, the sandbox image, the publish surface
- [related.md](related.md): the other repositories, each with its role and whether it looks live
- [tickets.md](tickets.md): the ticket history and recent commits
- [roadmap.md](roadmap.md): a **suggested** release roadmap, with its tickets in dependency order
- [audit.md](audit.md): the standards-first audit's findings and verdict, as proposed tickets
- [unknowns.md](unknowns.md): what nobody knows yet
- [log.md](log.md): what happened, append-only

## Where to start

New to the repo: `overview.md` → `conventions.md` → `audit.md`, and read `AGENTS.md` §1/§2/§7
plus `docs/lean.md` in the source tree. Working on lean: `docs/lean.md` §"Limits today" and
`docs/lean-review-evidence.md` before anything else. Deciding what to build next:
`roadmap.md` (a suggestion for the person) and `tickets.md`.

Observations, not facts: each item says where it was seen and whether it looks in use.
Nothing here is verified; a person who checks a page may remove its "Automatically generated"
line. The pages are written in the form pi-rukas's `wiki` verb and tehas's product wiki keep —
front matter (`title`, `sources`, `verified_at`) on every page but `log.md`, `index.md` listing
every page, `log.md` append-only — so later builds carry these pages on.
