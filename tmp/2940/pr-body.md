# 2940 fix wave (review round 1)

Every blocking finding from the round-1 attack/review pass, the `placeholder-created`
outcome, the docs softening, and the architecture dedup that was worth making. Each
behaviour fix below was written red first and observed red before the fix.

## Fixed

**A1 — the refusal classifier stopped treating an auth/rate-limit page as a size refusal.**
`forge-refusal-classify.ts` matched a vocabulary word (`forbidden`, `too many requests`, …)
against the *body text* as `html-refusal`, and the retry loop retried every
`classifyRefusal() === "refusal"`. A 401, a 429 or a page whose prose happened to contain one
of those words burned a second create at an identical body — on a forge whose 429 page says
"too many requests", that is two creates per attempt under load.
`html-refusal` now requires an HTML **document** *and* a size status (403/413) *or* an empty
body; 401/429/5xx and every vocabulary-only match return `create-error`, which the retry loop
does not retry. The size evidence stays out of the classifier (the caller knows the body's byte
count, the reply does not) — so "the gateway 5xx'd in front of an HTML error page" cannot be
read as a size refusal, which is why that arm needs `bodyBytes !== undefined`.
Test: `test-plan-refusal-size-shaped.ts` (4 rows: 401, 429, vocabulary-only, and the 26-byte
`<html>` stub that must NOT classify as size).

**A2 — one marked comment, the first, and only the author's.**
`markedCommentBodies` returned every marked comment, so a stale marker left by a *previous*
filing's failed post made `parsePiSpec` see two fence pairs and return `ok:false` — an issue
whose comment was on the forge read as `created-comment-failed` and kept its spec forever. It now
returns the FIRST author-marked comment (thread order = creation order) or `undefined`. The author
filter is load-bearing and tested both ways: a row posted by another account that contributed
nothing must not make the author's own row "empty".
Test: `test-plan-overflow-single-comment.ts` (2-author row, injected stale marker, missing body).

**A3 — a description that cites the marker cannot be read and stay silent.**
`readIssueText` swallowed a thread-read failure and returned `""`, so a run that filed a
pointer, could not read the thread, and validated `""` kept an issue whose contract no caller
had read. Now: description contains the marker ⇒ the thread read must succeed, else the read
throws. A description with NO pointer is still read best-effort (that is a compactly filed issue,
the normal case, not a failure).
Test: `test-plan-issue-overflow.ts` (the "pointer + failed read = half-failed outcome" case).

**A4 — the byte budget is now an invariant, not an estimate.**
`planFiledBodies` previously returned the compact text without ever measuring it; AC11's
"≤ the env budget, the test computes it from the bytes" was a sentence, not a check. It now runs
a shed/clip loop: drop the optional scope section, then clip the criteria tail, then clip the
spec block, re-measuring each time, and refuses (returns no body) when the smallest contract it
is allowed to file still exceeds the budget — `plan-filing.ts` reports that as a new
`body-too-large` filing failure rather than sending an oversized create. `PI_ENSEMBLE_PLAN_BODY_BYTES`
lowering the compact criteria ceiling is now load-bearing (a small budget must not claim 5
criteria), and `compactBlockCriteriaMax` is `let`-not-`const` for exactly that reason.
Tests: `test-plan-body-budget-invariant.ts` (budget invariant + `utf8Bytes`), `test-plan-issue-body-bytes.ts`.

**A5 — a kept spec is filed by exactly one confirm.**
`fileKeptSpec` claimed the FILE (rename) but nothing else, so two confirms could each find a
kept spec and each reach the forge — and a second confirm after a successful filing re-filed the
same spec. Now, before any create: the filing writes its own in-flight claim marker
(`writeKeptClaim`, carrying this run's `planRunSuffix`, threaded into `fileIssue` via the new
`FileIssueOpts.claimSuffix` so `fileIssue` cleans up the exact marker it created) and refuses if
a marker for this title is already in flight or filed inside the freshness window — the pair
`concurrentFilingOf` is for the cache path. After the create: the `.filed` marker stays when the
issue landed (so a later confirm is refused too), and both markers are cleared when it failed; a
failed create also **restores** the kept bytes so the operator's rerun still has them.
`findKeptSpec` skips `claim-*` rows by name, which is why no `claim-` TTL sweep is needed — a
claim is visible to the reader only as in-flight-or-filed, never as a kept spec.
Tests: `test-plan-kept-spec-claim.ts` (double confirm refused, in-flight marker read, failed-create
restore, non-fileable entry leaves no claim).

**A6 — the kept path now runs the gates every other filing pass runs.**
The label gate (`plan-labels.ts`) runs before the create, so a rerun cannot create an issue
carrying labels the repo does not have; a policy refusal restores the bytes (nothing reached the
forge, so it is not a consumed filing). The dead `placeholder-created` reason was deleted with its
unreachable arm (the `void title; void body;` no-op deleted with it).
Tests: label gate refusal + `created-comment-failed` outcome rows in `test-plan-issue-create-refusal.ts`.

**A7 — dedup that was worth making, and the one that wasn't.**
Made: the author name is read by ONE reader, `forge-author.ts`, shared by `forge-overflow.ts` and
`forge-issue-text.ts` — the overflow's author comparison is only as good as both sides spelling an
author the same way, and that asymmetry was the bug class. Not made: routing `readIssueText`
through the adapter's `mapGlIssue`/`mapGhIssue` (see "Declined").

**Docs.** `docs/configuration.md`'s `PI_ENSEMBLE_PLAN_BODY_BYTES` entry no longer implies the
description is a *copy* of the spec; it now states what the budget guarantees (the description is
within the budget, the full spec is not truncated away — it goes to the first comment or the kept
file).

**Report line (AC3's remedy, where the operator reads).** `created-comment-failed` now tells the
operator to post the kept file's text as the issue's first comment and explicitly not to re-file.

## Review findings fixed (scoped re-review at b79ce3d7)

**M1 (lens HIGH, error-handling) — the kept filing decided filed vs restore on the wrong
signal.** `fileKeptSpec` branched on `url !== undefined`, but `fileIssue` answers a url on the
`created-comment-failed` arm too: the issue exists, the overflow comment did not post, and the
report tells the operator to post the KEPT TEXT as the first comment and NOT to re-file. Filing
that outcome by url deleted the very bytes the report names. The branch is now on the OUTCOME: on
`created-comment-failed` the `.filed` marker goes (so a second confirm cannot re-file a duplicate)
AND the kept file is restored under a fresh suffix (so the report's remedy still has its bytes);
a clean filing still removes it; a failure with no url still restores it. `settle` also carries
`keptSpec` on the filed-gap arm, which is the arm whose whole remedy is that path — without it the
report named a file the result did not.

**M2 (five lenses) — the retry re-sent the bytes it had just been refused.** `fallbackBody` asked
`planFiledBodies(body, marker, 1)` and took `?? bodies.body`: a 1-byte budget can only be answered
with a refusal, so an under-budget first send was retried with the SAME bytes while the criterion
says the retry sends the smallest compact description plus the full text as a comment. Added
`compactBodies(body, marker)` to `plan-body-budget.ts` — the same shed taken to its floor (the scope
section shed first, then the block's criteria and the kept criteria, down to a block with none),
with the whole drafted text as the overflow comment and **no refusal arm**, because the caller is
already holding refused bytes and cannot be told "nothing fits". The budget-1 call and the `??` arm
are gone. When the first send was already a compact + overflow pair the retry re-sends that pair:
one level of compaction is all the criteria offer, and a second would be a guess that costs a
duplicate issue. The retried send now also posts the comment the compact description implies — the
pair is one filing, not a description that quietly lost its criteria.

**M3 — seven of this PR's smoke tests were never in the typecheck ratchet.** Registered
`test-plan-refusal-size-shaped`, `test-plan-body-budget-invariant`, `test-plan-issue-overflow`,
`test-plan-overflow-single-comment`, `test-plan-kept-spec-claim`, `test-plan-fixture-repo-is-checkout`
and `test-plan-body-budget` in `tsconfig.smoke-tests.json`, and fixed what it found, test-side only:
the `FiledBodies` refusal arm is narrowed before `budgetBytes`/`minimumBytes` are read, and the two
`ForgeDetection` fixtures are built as the real interface (`remote`, `url`) instead of an `as` cast
over fields the type does not have (`owner`, `repo`).

One finding in that group is worth its own paragraph: `test-plan-body-budget.ts` built its operator
context with `Array.from(<count>, f)`. That is a type error AND a runtime no-op — a bare number is
neither an array nor an iterable, so it answers an empty array — which means the six compaction rows
in that file had been passing on an EMPTY fixture. Making the call type-correct made those rows red,
and fixing them took a real fixture: 150 entries at ~120 chars, measured against the live budget so
stage 0 overflows and stage 1 fits (the operator inventory renders verbatim by design, so a context
over `BODY_BUDGET` by itself can only ever be the deliberate halt, not the compaction case). No
production behaviour changed for M3.

## Mutants (each observed red, then restored)

| # | Mutant | Red test |
|---|---|---|
| 1 | classifier loosened (any HTML document ⇒ `html-refusal`) | `test-plan-refusal-size-shaped` — the 401 row |
| 2 | first-marked-row rule removed (return all marked comments) | `test-plan-overflow-single-comment` — the 2-author-row case |
| 3 | kept filing branches back on `url !== undefined` (M1) | `test-plan-kept-spec-claim` — the kept-file-still-on-disk rows |
| 4 | retry fallback returns the original body (M2) | `test-plan-issue-create-refusal` — the different-bytes, materially-smaller and one-comment rows |

## Declined with reason

**Route `readIssueText` through `mapGlIssue`/`mapGlComment` (attack item A7).** The adapter's
issue mappers REQUIRE `state`, `url`/`web_url` (and `iid` for GitLab), and comments require
`id`/`noteable`-shaped rows. `readIssueText`'s two reads answer with the description and the
author alone — `gh issue view --json body,author` and `gh issue view --json comments`, or the
notes endpoint — and those rows have no `state`, no `url`, no `iid`. Mapping them whole would
throw; the surrounding `try` swallows throws by design; and the whole text of a compactly filed
issue would read back as empty, which is the exact failure this seam exists to prevent and is
invisible to a fake that answers one canned row. The fix would have been to widen the mappers'
required shape or to add a second mapper — a real cost against a duplicated expression (`body` vs
`description`, `login` vs `username`) that is small, per-forge, and already covered. The duplicated
half that carried real risk (the author) was deduped instead, into `forge-author.ts`.

**A TTL sweep for `claim-*` markers.** The review asked that stale claims be swept by age rather
than only skipped. `keptClaimInFlight` already applies the freshness window (`RECENT_KEPT_CLAIM_MS`,
the cache path's own window) to both the in-flight and the `.filed` row, and `findKeptSpec` skips
claims by name, so an aged claim refuses nothing and files nothing. A sweep would delete evidence
post-incident for no behavioural change, and `fileIssue`'s `finally` already removes its own claim.

**Re-reading the env budget at every call.** `compactBlockCriteriaMax` is read at the call, not
cached; the budget already re-reads `process.env` per call. Caching it would make a test that
raises the env between two filings see the stale ceiling.

**Thread `compactBlockCriteriaMax` as a parameter (attack item, M4a).** The review read the module
state as a race between concurrent filings. It cannot interleave: `planFiledBodies` is
`export function planFiledBodies(body, marker, maxBytes)` — not `async`, no `await`, and no
`await` anywhere between the `lowerBlockCeiling` mutation and the `finally` that restores the prior
ceiling — and every function it calls on that window (`provenanceWrapper`, `sectionOf`,
`criteriaOf`, `criteriaBullets`, `specBlockOf`, `fitBlock`, `compactParts`, `criteriaSection`,
`pointerLine`, `wrapAround`, `utf8Bytes`) is a plain synchronous function: `plan-body-budget.ts`
and `plan-body-readers.ts` contain zero `await` or `async` tokens, so no await boundary exists for
another filing to enter through and JS run-to-completion covers the whole window. `compactBodies`
(addded for M2) follows the same shape, and reads as much as it mutates, restoring in its own
`finally`. Threading a parameter would be a signature change across that reader set for a race the
language does not permit. Evidence: `grep -c "await\|async"` over both files returns 0.

**Cap the criteria on the under-budget arm too (attack item, M4b).** The binding criterion speaks of
the COMPACT body, and the 5-criteria cap is a property of that compact description: an under-budget
body is filed WHOLE and keeps every criterion the drafter wrote, because re-rendering bytes the
operator reviewed is the thing this module's unchanged arm exists to forbid. Behaviour unchanged; the
cap's scope is now stated in one jsdoc sentence on `COMPACT_CRITERIA_MAX`.

## Files

**New:** `extension/src/forge-author.ts`, `extension/src/plan-kept-filing.ts`, `extension/src/plan-body-readers.ts`,
`extension/smoke-tests/test-plan-refusal-size-shaped.ts`, `test-plan-overflow-single-comment.ts`,
`test-plan-body-budget-invariant.ts`, `test-plan-kept-spec-claim.ts`
**Behaviour:** `forge-refusal-classify.ts`, `forge-overflow.ts`, `forge-issue-text.ts`, `forge-types.ts`,
`plan-body-budget.ts`, `plan-filing.ts`, `plan-confirm.ts`, `plan-kept-spec.ts`, `plan-report.ts`
**Docs:** `docs/configuration.md`
`plan-confirm.ts` (was 701 lines) and `plan-body-budget.ts` (was 520) were split along their
natural seams rather than compressed: the kept filing and the body structure readers are now
their own modules, and no pre-existing comment was shortened to meet the cap.

## Gates

- `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json` — exit 0
- `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.smoke-tests.json` — exit 0 (now including the seven files M3 registered)
- `bun run check` (biome) — exit 0
- `test-file-size-limit` — exit 0 (every `.ts` ≤ 500; `plan-filing.ts` 476, `plan-confirm.ts` 470, `plan-kept-filing.ts` 280, `plan-body-budget.ts` 416)
- `test-headless-inputs`, `test-tool-name-surface` — exit 0
- The plan/forge/headless tests, plus every smoke test importing a changed module (`plan-filing`, `plan-confirm`, `plan-body-budget`, `plan-kept-filing`, `plan-kept-spec`, `forge-overflow`, `plan-report` — 31 files) — 0 failures.

Closes #2940
