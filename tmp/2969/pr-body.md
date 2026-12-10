# Bound the lean proof reviewer seat (#2969)

## Summary

The lean direct proof reviewer is dispatched under the `developer` role because it must WRITE
its proof checks, so the reviewer-only repetition bound (#2943) never armed in the one seat the
field evidence names as the wanderer. This adds a named `SpawnOptions.reviewerSeat` flag carried
by that ONE dispatch, threaded through the lean dispatch seam, and a bound-end arm in the proof
review step: what the child already filed is kept and disclosed, the step reason names the bound
with numeric `findings`/`proven`/`unproven` telemetry, and the outcome is `incomplete` — never a
pass, never an unexplained no-verdict — so the lean review gate stays fail-closed
(`review-incomplete`). No new environment knob; the two existing repeat-window knobs and
`PI_ENSEMBLE_DISPATCH_CAPS=0` behave exactly as the parent's rows document.

Per the binding PM resolutions: `active = isRepeatBoundedRole(role) || seatFlag === true` at both
the repeat-bound and `applyRunBoundPartial` seams, the developer role is NOT widened, there is no
role alias, the fixer and the witness stay unbounded, the bound-ended proof review is NOT re-asked
and the re-ask child is not armed, and the two role lists keep their single owners
(`isReviewerRole` in `review-bounds.ts`, `isRepeatBoundedRole` in `review-repeat-detector.ts`)
with `isBoundedReviewerSeat` the one predicate that reads the seat.

## Scope

| | lean cycle (PR #2971 attempt) | this hand-finish (vs `origin/main`) |
|---|---|---|
| source | 18 files, +1086 / −69 | 8 files, **+122 / −7** |
| tests | 0 | 441 new rows + 134 extended rows |
| own gate | red (`test-headless-inputs.ts` + 5 roster tests) | green (below) |

What was cut vs the lean attempt: its whole re-implementation of the #2943 modules
(`review-repeat-detector.ts`, `spawn-repeat-bound.ts`, `spawn-review-supervisors.ts` — main's bytes
taken instead), its duplicate `lean-direct-proof-bound.ts` and `lean-direct-proof-telemetry.ts`
(both already on main), its `lean/state-outcome.ts` / `lean-direct-certificate.ts` /
`spawn-inflight.ts` / `spawn.ts` / `types.ts` edits (main already had the `boundedPartial` plumbing
those duplicated), the `isRepeatBoundedRole(role) || role === "developer"`-style widening, and the
extra `docs/troubleshooting.md` block plus its `headless/inputs-b.ts` knob rows (main's own #2943
rows already list the two windows, and AC5 allows exactly one docs row).

The 6 content conflicts were resolved from main's bytes with only the #2969 delta re-applied; the
3 add/add modules were taken from main verbatim.

## AC → rows

| AC | rows |
|---|---|
| AC1 seat flag on the proof dispatch only; steer once then end; no `killCause`; fixer/witness/plain developer unbounded | `test-lean-proof-seat-bound.ts` S1 (dispatch carries the flag; the real `wireReviewSupervisors` pair steers once on stdin, then ends, arms once, stamps `boundedPartial: {bound:"repeat"}`, leaves `killCause`/`ok` alone); S2 (with the fix loop ON, exactly 1 of the step's 4 dispatches carries the flag); `test-review-repeat-wire.ts` W10–W11 |
| AC2 findings kept, bound named, numerics, fail-closed | S4 (`findings=1 proven=0 unproven=1` on the outcome and in the reason; `bound=repeat`, `unchangedTurns=120`; the kept finding disclosed AND present in the `.pi/lean-state/7-proof-*.jsonl` record; `certify` raises `review-incomplete`) |
| AC3 converging reviewer untouched | S3 (changing text + live tool output: no steer, no end, no record, no `killCause`); W12 |
| AC4 one row per mutant arm | three mutants observed red in this change (below) |
| AC5 no new knob, one docs row | S5 (`PI_ENSEMBLE_DISPATCH_CAPS=0` builds no detector in the seat); `test-headless-inputs.ts` + `test-headless-capabilities.ts` + `test-troubleshooting-cap-entries.ts` green; exactly one new `docs/configuration.md` row, which names the proof seat and no new variable |
| Resolutions: seat identity, no re-ask, predicate key | S6 (`spec.role === "developer"` while the usage row stays `proof-reviewer`; `continueSession` never called on a bound end); W14 (the flag does not make the child a reviewer to the skill re-read cap or the post-verdict stop); W13 |

## Gates run (all green)

- `tsc --noEmit -p tsconfig.json` and `-p tsconfig.smoke-tests.json` — clean
- `bun run check` (biome, src/) — clean
- `test-file-size-limit.ts`, `test-lean-size-cap.ts`, `test-lean-unused-code.ts` — pass
  (the bound-end salvage was split to its own module to keep `lean-direct-proof-review.ts` under the 500-line cap)
- Roster/doctrine: `test-headless-inputs.ts`, `test-headless-capabilities.ts`,
  `test-troubleshooting-cap-entries.ts` — pass
- Changed-module consumers: the 7 `test-lean-direct-proof-review*` suites, `test-lean-direct-proof-fix-default-off.ts`,
  `test-lean-direct-certificate{,-same-run}.ts`, `test-lean-proof-outcome-counts.ts`,
  `test-review-post-verdict{,-result,-freeze}.ts`, `test-review-skill-reread{,-1847}.ts`,
  `test-review-clean-end-authority.ts`, `test-adversarial-reviewer-bound.ts`,
  `test-developer-bash-timeout.ts`, `test-child-progress.ts`, `test-work-cycle-dispatch-path.ts`,
  `test-lean-guessed-walls-retired.ts`, `test-review-repeat-bound.ts`,
  `test-review-bounded-salvage.ts`, `test-lens-stalled-lane.ts` — pass

Not run (excluded by the brief): the full suite (the driver runs it), `*-live.ts`,
`test-headless-supervised-child.ts`, `cli.ts work` / `pi-rukas-headless`, `.pi/verify-cmd*`.
No environment-only red was encountered in the batches above.

## Mutants (each observed red, then the committed bytes restored)

1. `reviewerSeat: true` removed from the proof dispatch → S1 and S2 go red (the bound never
   fires in the seat).
2. The flag also applied to the fixer dispatch (`lean-direct-proof-fix.ts`) → S2 goes red
   (3 of 4 dispatches marked; the fixer/witness must stay unbounded).
3. The bound-end salvage drops the filed findings (`stated: []` in
   `lean-direct-proof-review-bound-end.ts`) → the kept-finding record row goes red.

## Review round 1

lens ISSUES_FOUND (1 HIGH: the bound-end salvage had no bound — it ran `proofReplyEvidence` over
the child's whole accumulated reply, read every untracked check file, and let the reason grow with
the finding count); attack ISSUES_FOUND (the `reviewerSeat` pass-through at
`lean/review-deps.ts:48` was unobserved — deleting it left every suite green). Fixed in:

- `905b8f8a` — the salvage caps `stated`/`judged` at `PROOF_MAX_FINDINGS` (CRITICAL first, the run
  path's own ordering), reads at most the cap of check files, and composes a disclosure of
  `BOUND_END_DISCLOSURE_ROWS` rows plus one `+K more` clause under a character ceiling; `total`
  still counts every shaped line, so `findings`/`proven`/`unproven` stay truthful about what it
  dropped. Same commit: the "(steered once, then ended)" clause is emitted only for
  `REPEAT_BOUND_NAME` — the only bound whose escalation steers — while `inactivity` and
  `token-budget` keep their `key=value` tokens without claiming a steer that never landed.
- `10d10ed5` / `15ef5a20` / `5dae4ada` — the rows, read through the bound-end arm (a bound-ended
  reply has no `REVIEW: DONE`, so the run path's cap cannot answer for them): the cap observed on
  the outcome counts, the reason, the `.pi/lean-state` record, the `trackedAt` probes and — through
  a spy at `readChecks` — the check-file READ itself.
- item 2, also `905b8f8a`: the bound-end arm now reads `moved()` **before** it salvages and returns
  the existing moved-ref `incomplete(afterChild)`, because a bound end sets no `killCause` and
  leaves `ok` true by design, so neither of the step's two guards can see a moved ref either. A
  bound end on a clean ref is still a plain bound end (every other row holds that). Row (S9).
- `e7844eb4` — `test-lean-review-deps-seat-flag.ts` drives the real `reviewDeps(...).dispatch`
  against an injected `spawnSpecialist` and reads the `SpawnOptions` it was handed: (R1) with
  `{reviewerSeat: true}` the object carries `reviewerSeat === true`; (R2) without the flag it
  carries none. Red on the deleted-line mutant.
- `ac43fa8a` / `fb5f5c8f` — the seat suite passed the §12 cap, so the bound-end rows split to
  `test-lean-proof-bound-end-salvage.ts` along the seam the review named (412 / 237 lines), with
  the shared reply/bound fixture in `lib/lean-proof-seat-shared.ts`; the moved-ref fixture names
  the repo it moves with `-C` rather than inheriting the test's cwd.
- `4d04517d` — item 5: `isRepeatBoundedRole` was a one-line alias of `isReviewerRole` with no
  production caller left (only the two (A1i) rows in `test-review-repeat-bound.ts`, now reading
  `isReviewerRole` directly — 3 changed lines, under the skip bar), and the seat suite's unused
  `boundedEnd()` helper is gone.

**Skipped (disclosed, not done), per the brief:** dedup of the unreadable-reply arm read;
relocating the docs row; narrowing `isBoundedReviewerSeat` to developer roles; `trackedAt`
batching; per-file `catch` traces in the salvage.

### Gates run (round 1 fix wave, all green)

- `tsc --noEmit -p tsconfig.json` and `-p tsconfig.smoke-tests.json` — clean
- `bun run check` (biome, `src/`) — clean
- `test-file-size-limit.ts` (whole repo, 500-line cap), `test-lean-size-cap.ts`,
  `test-lean-unused-code.ts` — pass
- `test-lean-proof-seat-bound.ts`, `test-lean-proof-bound-end-salvage.ts`,
  `test-lean-review-deps-seat-flag.ts`, `test-review-repeat-bound.ts`, `test-review-repeat-wire.ts`,
  `test-review-bounded-salvage.ts`, `test-lens-stalled-lane.ts`, `test-lean-proof-outcome-counts.ts`,
  `test-headless-inputs.ts`, `test-troubleshooting-cap-entries.ts`,
  `test-lean-direct-proof-review-reask-guards.ts`, `test-lean-guessed-walls-retired.ts`,
  `test-lean-project-env-guard.ts`, `test-work-cycle-dispatch-path.ts`,
  `test-adversarial-classic-criteria-not-derived.ts` — pass

### Mutants observed red (each, then the committed bytes of that ONE file restored)

| mutant | red rows |
|---|---|
| `stated = all` (cap removed from the salvage) | record count 9≠6, `trackedAt` probes 18≠12, past-cap findings recorded |
| `readChecks` handed the child's whole set | "never asked more than the cap (99)", "read landed on exactly the cap (99)" |
| disclosure rows unbounded and unclipped | kept rows 6>5, no `+K more` clause |
| moved-ref read removed from the bound-end arm | all three (S9) rows — the drift came back as a plain bound end with `findings=1` |
| `(steered once, then ended)` emitted for every bound | both non-repeat (S8) rows |
| `...(o.reviewerSeat …)` line deleted from `review-deps.ts` | (R1) `reviewerSeat === undefined` |
| spy's `readChecks` forwarding without recording | (S7) "read really happened for the kept ones (0 of 6)" — the spy is not dead code |

## Provenance

The lean cycle built this branch on a stale base (`58e6ba2f`) while #2943 — the change it depends
on — was landing on main, so the branch re-implemented the modules #2943 shipped, carried no
tests, and its own verify gate was red at hand-back; its review ended with the proof reviewer
killed rather than bounded. This hand-finish takes main's bytes for every #2943 module, keeps only
the seat delta, and adds the rows the ticket's five criteria ask for on the updated base.

Closes #2969
