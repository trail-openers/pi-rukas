# The lean engine

A second, deterministic `/work`. Where the compiled `/work` driver narrates a
pipeline to specialists, lean runs a pure transition table whose only
specification is a set of tests proved to fail before anybody wrote the
feature. Phase 1 of epic #1883. Source: `extension/src/lean/`; headless entry:
`extension/src/headless/work-lean.ts`.

## What lean is

One issue, one run, one state file. Each step decides its own verdict, the table
in `machine.ts` decides where the run goes, and the step log is the record — not
a model's recollection of what happened.

    ready → direct → publish → review → ci → land

Lean is what `work` means (#2837). `work` and `work-lean` are the same verb
entered two ways — same entry (`runWorkLean`), same flags, same document — and
`/work` and `/work-lean` open the same window. The classic driver is deleted (#2950):
its verb and slash command no longer exist and the lean engine is the only
work driver — the agent-callable start (`start_work_driver`) runs lean, as every
entry does. The classic parser's multi-issue form is unknown to the lean verb,
which refuses a second issue; its entry flags (`--restart`, `--continue-pr`) are
accepted by the lean verb too, as the restart of a terminal record and the
adoption of the issue's open PR, and the lean verb publishes a third entry flag
of its own, `--adopt <branch-or-commit>`, which seeds a run from an existing
head (a stop-salvage ref or a branch) and enters the walk at the review side,
never the `direct` build step
([headless.md → `--adopt` for hosts](headless.md#--adopt-for-hosts)).
`--continue-pr` merges the base into that PR, runs the verify gate and pushes. No review follows, so
before it pushes a new head it sets a ready PR back to draft and reads it back; if that fails,
nothing is pushed. The PR stays a draft until a person or a later run marks it ready.
A host detects the lean roster with
`verbs.work.flags` and `features.workLeanVerb`.

Every state in that walk has a handler. Every run is direct-only: the head is the one `direct`
delivered, and no other gate judges it. `review` is the proof review of that head. Unless
`PI_ENSEMBLE_LEAN_DIRECT_LAND=1` is set and its certificate is clean, the run goes `review → handback`
and reports the certificate's causes. With the switch on and a clean certificate, `review` marks the PR
ready, the run goes to `ci`, and `land` merges the certified head.
A certificate withheld by proven findings, a red gate, or both, and by nothing else, buys a repair first: `review → direct → publish → review`. Each further hold buys one more, at most three, and a fourth hands back. A repair is not started when its gate could not finish before the run's deadline (`lean-direct-repair-room.ts`). The repair's gate runs after its child, and it gets only its share of the time: the handoff allowance, the review's 15-minute reserve and half of what is above those two are kept for publish and the review. So the clock is moved on by the repair child's expected time, and a repair is started only when the gate's share at that point holds the last gate's wall time (the sum of its recorded legs). The child's expected time is the longest developer child the newest `direct` step recorded: after a repair, the repair child and its fix round; on the first review, the finisher and the gate's fix round, never the build's first child, which wrote the change from the bare issue and may take 60% of the children's time. A lone developer row is counted whole, and so are the rows of a visit that continued an interrupted one (`directResumed`), which ran no first child. With no such row it is 10 minutes. A last gate that was cut understates the suite, so it leaves no room either. Only a direct run that is not of the `attempts` mode is asked, as only such a run is repaired. When a review would buy a repair and there is no room for it, nothing is relaxed: whatever would have bought the repair still holds the head, the run hands back, and the review's reason says `no repair` and why. The handback comment states that line beside the certificate's causes. A review that would buy no repair anyway keeps its reason. A gate that recorded no leg and was not cut, or a run with no deadline, keeps the count alone. A repair whose gate goes red gets its fix round only when that round's gate, started after one more child of the repair child's time, would still hold the wall time of the gate that just ran; otherwise the red stands and the repair's reason says `no fix round` and why.
A red `ci` in which a check or the full tier failed at the head buys a repair from the same three: `ci → direct → publish → review`. Any other red `ci` hands back: no check reported, a skipped check, a pull request that moved or closed. Every repair's brief quotes what the failed GitHub Actions jobs of the delivered head printed, if any had failed by then.

| Step | Who | What it does |
|---|---|---|
| `ready` | driver | Proves the run's base is a commit, then judges the **repository's setup** there before the issue is read or any model is called: `.pi/work.json` present and loadable **at that sha**, `verify.test` set, and a roster that can get a report. A setup fault is the `setup` outcome: the run ends `handed-back` (exit 10) with no reporting step, so nothing is posted on the issue, and the headless result carries `failure.kind: "setup"` ([headless.md → The `failure` object](headless.md#the-failure-object)). Then it fetches the issue, parses its `pi-spec v1` block and judges readiness; a failure there, or a base that is not a commit, is a `fail` outcome. |
| `direct` | builder (`developer` children) | **A first developer child, then a finisher, in the run's own worktree.** `ready`'s `ok` comes here. Provisioning puts the run's worktree at its base, and a developer child works in it from a brief close to the bare issue: the problem and the criteria, tests welcome, and the rules it works to (a complete change, every way the repository uses the feature, the existing tests run before and after, no undefined name set aside as pre-existing). The first child may take 60% of the time the host's deadline leaves for children, so the finisher has the rest; when that would leave either of them under 5 minutes, the first child gets all of it. A finisher then takes over the same tree, from a brief that says a developer has worked on the issue, nobody has checked it, and it must list every requirement, run the code for each one and repair what is wrong. It runs when the clock has room, whether the first child kept a change, died or was cut. A first child that committed its own work has that commit undone into the index before the finisher starts, so the finisher sees all of it as uncommitted work. The same work is saved on the private ref `refs/pi-rukas/lean-keep/lean-<issue>`: when the finisher leaves nothing to ship, or is cut after it lost that work, the first child's work is put back and folded. The ref is opened when the step starts and deleted when it has answered, so a run that starts and finds one continues the work of a visit that was cut: it goes straight to the finisher. When both children have ended, the step folds the tree once, keeping test edits as well as source edits. Only built-in and project-protected paths are reverted (`lean-direct-fold.ts`). A child that died with work on its tree still counts with whatever it left. The attempt's own gate runs as **telemetry on the step** and never routes: an unreadable tree, a toolchain canary that no longer judges, a roster that declines to grade or comes back red, a roster in which no test passed at head (`unknown`, never green, even when the base failed every one of the same tests: such a roster proves nothing about the head; the record counts the passing tests, and a stored green that cannot show one, including an older record whose failures reach the 200-name cap, certifies nothing, withholds the direct certificate under `roster-no-pass` and is shown to the proof reviewer as `unknown`; the certificate's schema is 6, and a certificate stored under an older schema is dropped on load, never refused), a tier it could not start, a base probe it calls unusable and a command leg that could not run are each recorded with the leg's own words under `outcome.directVerify`, and the head is never discarded, never handed back, and never bills a builder for a red the mainline authored. After that gate-fix round, the step runs adversarial and six-pass reviews over the whole delivered change in throwaway trees. One blocking fix round is followed by a new gate and both reviews again, and a red of that new gate buys one more gate-fix round; remaining findings and an unfinished review are listed in the PR and named in the hand-back. Nothing kept — neither child keeps a change — **hands back** as `direct-empty`, or as `crashed` with the error when a child could not run (exit 10, [headless.md](headless.md)). The visit is billed as the one build round it is (the edge entering `direct` spends `buildAttempts`, because a developer went on the wire): the first child is that round, and a child that ended mid-flight counts with whatever it left on its tree. The finisher, the gate-fix round, the adversarial and six-pass ticket reviewers and at most one ticket-review fix round are the other children the step buys. Submodules the base carries are populated after every reset (`clean -fdx` de-populates them), and by default they come from the SUPERPROJECT — its module store under `.git/modules/<path>`, else its populated checkout — with the source computed by the harness and never read from the base's `.gitmodules`, so an offline host is not a reason to hand back; only the first level is seeded, a deeper one is used only where the superproject already holds it, and a submodule this host never had is not fetched but disclosed by path in the step's reason — bounded to eight paths with the rest collapsed to `(+N more)` so a long list cannot push the disclosure off the end of a clipped reason, worded as what the superproject itself holds, and marking separately the case where the state could not be read at all (an unreadable read is a failure disclosed as one, never the clean answer an empty one would be). A submodule the step was ASKED to populate and could not is the same hand-back. **A repair visit** (`lean-direct-repair.ts`), after a review held the head over proven findings alone, runs one child at the delivered head instead: it gets each finding with the check that failed, its work is folded on top of that head and gated again, and nothing is reset to the base. A red of that gate buys one gate-fix round, by the rule of the first attempt. |
| `review` | driver | The proof review of the delivered direct head (`lean-direct-proof-review.ts`): one independent reviewer writes a check per finding (a reviewer whose model gave no token before the silence bound ended it, or whose provider refused it before it filed a finding, is sent once more), each check is run three times at the head (and at the base for a proven finding), and the certificate is written. A proven CRITICAL finding holds the change. About a proven HIGH one, three readers who did not review it each say HOLD or LIST (`lean-direct-proof-weigh.ts`): one HOLD, or one answer that cannot be read, holds it, and only a finding all three list ships, named on the PR as `(rare, listed)`. One that an earlier review held the head over is not asked about again; its own check settles it. The forms a red run must hold to count as an assertion failure, the only red that proves anything, are `AssertionError` / `assertion failed` / `assertion \`…\` failed` / `expect(received)` / a pytest `E   assert` line / Go's `--- FAIL:` / `ComparisonFailure`, or this repository's own assert-rig form — a line starting with the cross mark `✗`, then blanks and the message naming the row that failed, with exit code 1 (`lean-direct-proof-verdict.ts`). A check red at the head and green at the base proves only that behaviour changed, so the reviewer's brief counts a regression only for behaviour the problem and criteria neither ask to change nor make obsolete, and rules out a check that demands behaviour the issue does not ask for; each claim names the criterion or the out-of-scope behaviour its check protects. A HIGH/CRITICAL finding whose check fails at the head blocks the certificate: green at the base is a regression, and red there, or a check the base cannot load, is something the issue asks for that the change does not do. Every other finding, unproven ones and the ticket review's leftovers included, is listed in the PR and does not hold it; nor does a ticket review that a reviewer left unfinished, whose reason the PR states. Other merges to the base branch during the review do not matter: the checks run at the run's frozen base commit. For a delivered direct head, the certificate also requires the direct step's ticket-review record to be complete; an attempts run has no such record, so its certificate is withheld; adopted and unprepared runs keep their existing rules. A clean certificate with `PI_ENSEMBLE_LEAN_DIRECT_LAND=1` goes to `ci`; any other verdict hands back. With direct landing on, the first certificate withheld by proven findings, with or without a red gate, sends the run back to `direct` for a repair, at most three times; at the new head the driver first runs every check that held an earlier one again (`lean-direct-proof-recheck.ts`): one that does not pass still holds, whatever the new review finds. The new head is reviewed in full, and a hold after the third repair hands back. That last review holds the change only over a CRITICAL finding, a regression, a finding the base could not be asked about, or an earlier finding that is still red; a new HIGH finding whose check is red at the base too is listed in the PR. |
| `ci` | driver | Observes the pipeline: the forge's required-check verdict (`mergeStateStatus` + `gh pr checks`) read at the PR head, and the project's full tier run in the run's worktree — both about the direct head `review` certified, which the disk is re-read against immediately before the tier. When the `direct` gate ran the same command green at that exact head (`fullSatisfiedBy: identical`), the tier is not run a second time. The forge is **polled**, not read once: both reads re-issue every 60 s while any row is still running (`pending`/`queued`/`in_progress`/`waiting`, or a state this step has never seen), because a check that has not finished is not a check that failed and grading one red hands the run back on code that is not broken. `green` needs every row passing and `mergeStateStatus` `CLEAN`, or GitHub's `BLOCKED` where no check is what is missing ([below](#a-pr-that-waits-only-for-an-approval)); `red` names the rows that actually failed or came in `skipped`/`neutral`, or reports a PR that is not `OPEN`, no rows at all, or a head that moved off the verified one — the head is re-read on every poll and the poll that sees the move settles the step. On GitHub a failed check has to repeat: when a failed workflow run of the head has ended, its failed jobs are run again once (`gh run rerun --failed`, first attempts only), and the wait goes on inside the same bound. A second failure, a failed check no workflow run owns, and a rerun GitHub refuses are red. A `gh` read that fails is asked again ([below](#a-failed-read-of-github-in-ci)). The wait is bounded by `budgets.ci.minutes` (the tier keeps its own separate bound of the same size afterwards), and a wait that expires — or reaches the run's cycle deadline — **throws** `VerifyInfraError` naming the checks that never finished, so the run hands back; a worktree that has moved off that head throws too.  A red full tier is excused only when the base commit failed the same way: the same output lines both ways and the same exit code. `ci` runs the same tier once more in a throwaway checkout of the run's `baseSha`, under the tier's own bound as the cycle deadline leaves it (so the step can take up to twice the tier budget), and excuses the red only when that probe ran to the head's own exit code and every line either run printed (apart from the command echo, and with the runner's clock blanked on the summary lines it prints itself (pytest's tally, mocha's tally rows, jest's `Time:` line), and the interpreter's object addresses inside Python's object notation (`<… object at 0x…>`) blanked too; a per-test line or a failure message is compared as printed, durations included) is also in the other's output (`lean/ci-excuse.ts`). When the excuse refuses, the red reason ends with one line `base excuse refused: <why>` (the probe's own status, or the rule that refused, quoting the first line that differs). Everything else stays red: a probe that was killed, overflowed or never started; a head line the base did not print; a base line the head did not print (a head that stopped early hides the checks it never ran); a different exit code; a head run that printed no failure line; a head run that was killed or overflowed. The green records the excuse as `preexistingFailures.full` (at most 20 names of at most 200 characters, the true total and the base sha) and its reason names it. The certificate is judged before `ci` and is unchanged, so no excuse turns a withheld head into a landable one. |
| `land` | driver | The one irreversible act. Refuses unless the run may merge ([below](#who-may-say-that-a-run-merges)), no path a person has to merge changed, the direct head's certificate is clean for that exact head (no withholding cause, `lean-direct-certificate.ts`) with direct landing on, the forge's merge evidence is clean, and the merge is pinned to the certified head; immediately before merging it checks `mergingPaused`, and an open `merge-paused` issue, an unreadable forge, or a failed pause read leaves the PR to a person with the reason; then merges squashed through the adapter, pinned to that head, and reads the result back. `merged` or `refused`; it never throws. While the forge answers `UNKNOWN`, as it does for some seconds after another merge moved the target branch, it is asked again for up to two minutes. |
| `handback` | driver | Ships the head the run delivered, unverified, then posts one issue comment saying what the run still needs and ends the run. |

## Proof-review evidence records

The proof review writes one JSON object per stated finding to
`.pi/lean-state/<issue>-proof-<stamp>.jsonl`; the review reason names that file as `checks=...`.
On each finding row, `unverifiedCheck` is the check path when the review read that check's bytes
from the reviewer's scratch tree without running them or checking them against the head tree. A
bound-ended or budget-ended salvage produces this state. The field is `null` for rows outside that
salvage marking, including every row of a review that ran its checks and a finding for which no
scratch check was read.

The intended consumers are evidence and benchmark readers of the JSONL records, including the
smoke-test record reader. They must not treat `checkText` as proof that the head contains or passes
the check. The review driver writes the record but does not read it back; certificate and handback
consumers use the review outcome and its reason or salvage fields instead. The reason's
`UNVERIFIED-CHECKS` clause and the row field describe the same salvage and must agree.

Three refusals sit beside the main line: `decline` posts the rules an unreadable,
missing or unready spec failed and ends the run `not-ready`, a `setup` refusal at `ready`
ends it `handed-back` naming the repository's fault and posting nothing, and any
handler that throws ends the run `handed-back` with `handler error at <state>: …`.

The load-bearing rule: only `ci` + `green` enters `land`, and even then the engine re-reads its own
log — the direct head's certificate must be clean for the head `land` merges, and no weakened
test whose base version fails there may stand on it. No gate of the run clears a draft by itself: the certificate does, through `review`.

Every child lean dispatches — the `developer` seats (the direct builder and the proof reviewer) — runs
with no forge login of its own, whether or not the host holds a token: the process
that dispatches the child binds a forge-read broker for every role but `ops`
(`planChildPermissions` → `startForgeBroker`, `spawn-permission.ts`), so on a
token-less host — an offline trial, a `gh` shim on `PATH` — the child still gets
`forge_read` and still reaches its dispatcher, which runs the read with **its own**
`gh`/`glab` and answers with whatever that CLI prints (`runForgeRead` →
`detectForge` → `executeForgeRead`, `forge-read-broker.ts`). An optional `repository` slug is resolved against the session's known clones by `forge-read-target.ts` before that chain; without it, the bind cwd is unchanged. A call that exits
non-zero comes back as a refusal naming the reason; one that exits 0 is served as
the read whatever it printed — a shim's canned text or failure message included,
and `ci_run_log` answers empty when no job failed (`forge-ci-log.ts`). What the
child cannot do is call the CLI itself as a credentialed client: the five token
variables are deleted and both config roots point at a per-child empty directory,
or at nothing at all — both roots are deleted rather than inherited — when no such
directory could be made (`stripForgeCredentials`, `child-forge-env.ts`). The strip
also hands the child the harness-owned protected set — the two config roots the
parent resolved, plus both parent homes — in `PI_ENSEMBLE_FORGE_PROTECTED_PATHS`
and `PI_ENSEMBLE_FORGE_PROTECTED_HOMES`; the child judges only what it was given,
so unsetting or re-pointing its own `GH_CONFIG_DIR`/`GLAB_CONFIG_DIR` restores
nothing (`child-forge-read-roots.ts`). Reading those trees is refused a step later
than the env: a mode-independent `tool_call` guard blocks a `bash` command or a
`read` call that names a protected root, whichever spelling it uses — a heredoc
body, an interpreter's program, an option value (`--file=`, `if=`), a `<`
redirect, a `file://` URL, a case-shifted root, an ancestor directory handed to
`tar`/`cp`/`rsync`, or a `~` under a redirected scratch `HOME` — and refuses an
unjudged call rather than guessing (`child-forge-read-guard.ts`,
`child-forge-read-judge.ts`). Its refusal is one exported constant, shared with
the CLI stub so the two cannot drift (`FORGE_READ_RULE`, `forge-read-refusal.ts`).
What the guard is: a guardrail against a child's own bad judgement, not a security
boundary. It reads the command a tool reports, so classes of bypass sit outside it
by construction — a read issued inside a `codemode` script through `node:fs`, a read
by a detached grandchild, a path the child assembles at run time from pieces no
word spells, or a credential the child reaches through a descriptor it already
holds. None of those is a tool call, so no hook sees them. Four more sit inside a
tool call but outside the judge: a relative read taken while the command's own
directory was set by `cd` in an **earlier call** (the judge tracks a directory
change within one command, not across calls), a `ls`/`find`/`du`/`stat`/`tree` or
recursive `grep` of a protected root or its parent (names and structure are
visible, file contents are not, and only `tar`/`cp`/`rsync`/`scp`/`ditto`/`pax` of
an ancestor are refused), a path rooted at `$PWD` or built from another run-time
variable (only `~` and `$HOME` are expanded against the published homes), and a
`~user` form. An exposed token is therefore rotated by the operator, and that is
the remedy, not the last resort.
`PATH` is
left alone, so a child that runs the shim directly gets the shim's own
unauthenticated answer. No `PI_ENSEMBLE_*` switch governs the strip or the broker.
`PI_ENSEMBLE_FORGE=none` turns the forge off for **both** readers of it: the
**driver's** own forge reads (`resolveCycleForge`, `work-driver-forge-ctx.ts`) and
the **child's broker** — `handleLine` asks `forgeEnvIsOff` (`forge-off.ts`) once the
line has proved itself and answers
`the forge is off: PI_ENSEMBLE_FORGE=none`, so the parent runs no `gh`/`glab` and no
`git config --get remote.*` / `git remote` on a helper child's behalf (`handleLine`,
`forge-read-broker.ts`). The socket still binds and the tool still registers, so the
child reads a reason rather than finding no tool; `PI_ENSEMBLE_FORGE_READ_OFF_GUARD=0`
restores the pre-fix broker, where the read goes on to `detectForge` whatever the
environment says ([configuration.md](configuration.md)). The driver's issue read falls
back to raw `gh` in its own process when no forge resolves (`fetchIssueBody` via
`forgeFor`, `lean/io.ts`).

## What an issue needs

The issue body carries **one** fenced block whose info string is exactly
`pi-spec v1`. Its content is JSON, and it is the whole contract: the driver
does not infer scope, criteria or size from prose.

| Field | Type | Notes |
|---|---|---|
| `problem` | string, non-empty | What the run is for. The proof reviewer reads it in the `## Problem` section of its contract (`lean-direct-proof-review-prompt.ts`). |
| `criteria` | array, ≥1 | Each: `id` matching `AC1`, `AC2`, … ; `text` non-empty; `verify` one of `test`, `command`, `manual`; optional `command`. |
| `scope` | optional object | `paths` (may touch) and `out` (must not), both `string[]`. |
| `size` | `"S"`, `"M"` or `"L"` | `L` is refused: *"size L is too large for one run — split it"*. |

Verify kinds: **`test`** — an acceptance test proves it. **`command`** — must
carry a non-empty `command`, which the gate executes and records separately; a
`command` criterion the gate could not run holds the PR as a draft.
**`manual`** — nobody can check it, so the PR is always a draft.

A minimal example:

````markdown
```pi-spec v1
{
  "problem": "work ignores a project's configured test directory",
  "criteria": [
    { "id": "AC1", "text": "a submitted test outside the configured dir is refused", "verify": "test" },
    { "id": "AC2", "text": "the config loader refuses a half-set pair", "verify": "test" }
  ],
  "scope": { "paths": ["extension/src/lean/config.ts"] },
  "size": "S"
}
```
````

Failures name themselves — "no pi-spec v1 block", "2 pi-spec v1 blocks",
"pi-spec v1 block is empty", "…is not valid JSON", "spec.size must be one of
S, M, L" are distinct reasons, and they are the rules `decline` posts.

**A spec that parses but carries no criteria never reaches a review seat.** The
review seats' criteria section — statement and list together — is gated on at
least one rendered criterion, so a parseable `criteria: []` renders no section and
the seat keeps the raw bounded issue block instead. `readiness()` (`lean/spec.ts`)
refuses a spec with "no acceptance criteria" at `ready`, and `ready` is the only
place a run's contract is read, so a run never reaches that seat carrying no
contract. The gate here stays so a future relaxation of that rule cannot silently
hand a reviewer a spec with no criteria in it.

**`/plan` writes it on the filing path.** The driver assembles the body once
(`assembleFinalBody` in `plan-driver-final-body.ts`, which calls
`plan-pi-spec.ts`), and that assembled body is the one the driver files — the
block is not injected any other way. `plan-pi-spec.ts` maps the
drafted spec onto the contract, bounds every field it emits (the `problem` line is
`descriptorProblem(body) || title` — the body's `Descriptor:` line, or the filed title when the
body states none — passed through `oneLine`, then `neutraliseFenceRuns`, then
`clip(…, PI_SPEC_PROBLEM_MAX_CHARS)`; at most 12 criteria, all `verify: "test"`, no
`scope`), and **never files a criterion
cut**: ANY acceptance-criterion bullet longer than the criterion bound (`CRITERION_MAX_CHARS` in `extension/src/pi-spec-map.ts`) — including the
ones past the 12 the block embeds — makes the whole block omit, with a plain
`pi-spec block omitted:` line in the body naming every over-long criterion and its
length — the issue then reads as not ready rather than as a
contract nobody wrote. It places the section at the
**top** of the body (so an unclosed fence in prose below cannot swallow it), and
reads the block back through the real parser before filing. Any `pi-spec v1`
fence already in the drafted prose is renamed to `pi-spec-example v1`, so a
quoted example can never become the contract.

## Spec intake

A run's contract normally comes from its issue's `pi-spec v1` block, and an issue
without one is declined. **Spec intake** is the switch that lets a prose ticket in:
`require` (the shipped default, and byte-for-byte the behaviour every run before it
had) declines; `derive` sends the ticket to one bounded read-only child that
returns a block, which the run then validates as though an author had written it.

The mode resolves in one order — **env > `.pi/work.json` `lean.specIntake` >
`require`** — through `resolveSpecIntake` (`lean/spec-intake-switch.ts`). An invalid
value on either side is a **refusal, never the default**: a `PI_ENSEMBLE_LEAN_SPEC_INTAKE=derve`
that quietly fell back to `require` would decline the very tickets the operator set
the knob to take.

What `derive` does **not** relax, because a derived contract has to be worth what
an authored one is worth:

- **The block is still the only contract.** The child replies with one fenced
  `pi-spec v1` block and a **deterministic parser** reads it — a model drafts the
  bullets, it never decides what the contract is. The bullets then go through
  `pi-spec-map.ts`, the same mapper `/plan` files from, so the two producers cannot
  bound, neutralise or size differently.
- **The result is validated on the rendered block.** `parsePiSpec(renderPiSpec(spec))`
  must deep-equal the spec and `readiness()` must pass — the same gate an authored
  block meets, including the `size: "L"` refusal. A brief therefore asks for at most
  **8** criteria, the count at which the mapper still calls the change `M`; a child
  that returns 9 anyway gets the size-`L` refusal with the rendered block quoted, and
  the list is **never silently truncated** to make the gate green. Regression guards
  (below) count toward the 8: criteria plus guards above 8 is size `L`.
- **Two shapes stay `require`'s refusal, in both modes**, because in each the
  issue is genuinely at fault and no model call should be billed for it: a body that
  is blank (a ticket with nothing in it is not prose to derive from), and a block that
  is present but **malformed** — the author took a position on the contract and wrote
  it wrong, and a model quietly writing a better one would hide the defect. A
  non-blank body with no block at all is exactly what `derive` exists for: `require`
  refuses it `not-ready` at exit 11 (`no pi-spec v1 block`, headless
  `failure.kind: "no-spec"`), `derive`
  drafts its contract.
- **A failed derivation is a handback, not a decline.** A dead child, a fired
  budget, an empty reply or an unparsable reply all `handback` naming their own
  cause (`ready`'s `infra` verdict, exit 10) rather than posting "your ticket is not
  ready" on an issue that did nothing wrong — which is also what keeps the run
  retryable.
- **The child may ask instead of guessing.** It asks only what nobody but the owner can say:
  two results a user would tell apart, with nothing in the issue to choose by. A detail left
  open (an "either … or", a number, a limit, a mechanism) is the builder's to settle,
  unless it decides which data is deleted, who may see or do something, or what costs money. The reply is a `DECISION:` line and 1 to 3 questions, each
  quoting one sentence of the issue body. The run ends not-ready (exit 11, headless
  `failure.kind: "needs-decision"`) with the questions on the reporting channel and no
  derived spec. A quote that is not a sentence of the body, a fourth question, an empty
  one or one over 160 characters is an unusable reply, so it hands back like any other. A
  reply with a spec block is a spec reply, and a question beside it is dropped. Questions and
  quotes are posted as inert text: mentions, references, links, HTML and invisible characters
  are replaced by look-alikes or removed, and a quote holds only what the rendered issue
  shows, at most 300 characters of it. Before that, the whole reply goes through the
  public-hygiene check for the issue's repository; a hit refuses the reply (exit 10) with
  one sentence that names neither the rule nor the term. The comment is one per ticket text,
  with the label of every other refusal, and an edited issue body starts a fresh run. The reply has no switch of its own: `require` (the
  default) never reaches it, because it derives nothing, and `derive` always allows it.
  Source: `lean-derive-reply.ts`, `lean-derive-inert.ts`,
  `lean-derive-publish.ts`.
- **A sentence that only asks existing checks to keep passing is a guard, not a
  criterion.** It is green on the base, so a red test for it cannot exist. Derive sets
  such sentences beside the criteria (`derivedSpec.guards`), no red test is asked of them, and the run's full verify tier enforces them at `ci`. A ticket
  whose every sentence is a guard has nothing to build, so it declines not-ready
  (exit 11) with that reason rather than handing back. Source:
  `lean/derive-guards.ts`.
- **The child is bounded and read-only.** One `explore` child (no write tools), on
  its own `budgets.derive` row, seeing the title and body **fenced as untrusted
  data** and told so: a ticket whose own text says "ignore your instructions" is the
  shape that boundary exists to survive.

**Where the derived contract lives.** `ready` persists it on the run record
(`derivedSpec: {spec, model, at}`, plus `guards` when derive set any aside), and every step reads its contract through
`specFor` (`lean/spec-for.ts`): the body's own block wins whenever it parses, and the
record stands in **only** for the `no pi-spec v1 block` reason. So a step never
re-derives, a resume never pays a second child, and a run cannot read a contract that
changed under it mid-flight. `saveRun` re-validates the field on the way out, and the
loader validates it on the way in (`lean/state-derived-spec.ts`) — a state file
carrying a contract the engine could never have produced is refused at load.

`ready` also records the contract, and the commit it read the config at, on **its own
step** — the same two fields, written by the same save. The step's copy has no
production reader: every later step reads the run's. What it makes true is that the
step log and the run record agree about which contract the run executed, which is what
someone reading the log afterwards is entitled to. Rebuilding it is the loader's job,
and `buildOutcome` — the whitelist every loaded outcome passes through — had clauses for
every other field but these two, so the loader judged the contract, refused a record
whose copy was malformed, and then dropped it. It rebuilds both now, so a loaded ready
outcome always carries the contract and the config sha — what the loader retains no
longer depends on a knob.

**What is published.** When `ready` mints a derivation it posts it to the issue as a
fenced `pi-spec v1` block, naming the model that drafted it and the criteria count —
the author has to see the table before the run spends a build cycle on it, not after
the merge. The run's PR body carries a `spec: derived` line under the criteria table,
read off the record (so a resumed run still says it), which is how a reviewer tells
"this is what the author asked for" from "this is what a model read into the ticket"
— the second is the one worth checking against the issue. On
`PI_ENSEMBLE_HANDOFF_CHANNEL=host` neither is posted: the host owns that channel and
the body travels with the result instead, as with the two reporting steps. A comment
that cannot be posted is traced, not fatal.

**The reviewed commit.** The PR body's Verification section prints a `review:` line:
`reviewed <sha>, head <sha>`, where the first is the commit the branch's latest
completed lens review covered (its review-ledger row's `headSha`) and the second is the
commit `publish` pushed. When the two differ the line is marked **stale** (`head-moved`,
the ledger binding's word for the same condition); with no completed lens review on
file it says so.

**An approved spec.** When the issue's manifest names an approved spec, every step reads
it after the issue body, and with `spec.block: 1` the PR body ends in a `tehas:spec v1`
block with one `met` / `not met` line per requirement; see
[Approved spec for hosts](headless.md#approved-spec-for-hosts).

**Headless.** `pi-rukas-headless work-lean <issue> --spec-intake require|derive`
overrides both the env and the committed field for the one run; an invalid value is
an argument error. It is written to the env as late as the parser allows, because
`process.env` is process-wide and a stale value would arm the next run in the host.

## Configuration

Full field-by-field reference — including every `verify.*` rule, the
`.pi/verify-cmd` fallback, and what each refusal says:
[configuration.md](configuration.md) → the `.pi/work.json` row. Headless flags
and exit codes: [headless.md](headless.md). What follows is the shape of it.

`.pi/work.json` is read with `git show <baseSha>:.pi/work.json` — never from
the working tree — so a run is not judged by bytes it wrote itself. The base
itself is the FETCHED remote default branch: `leanSeed` fetches it once at run
start and pins the resolved oid and the ref it came from on the record (the
launch line prints both), so a checkout left behind by a landing cannot make a
cycle build on a stale commit — and a fetch that fails stops the run before any
builder is billed, rather than falling back to the local ref.
**Absent
is a setup refusal**: the loader still reads it as defaults, but the defaults
name no `verify.test`, so `ready` refuses the run (`failure.kind: "setup"`).
`work <issue> --unprepared draft` is the way around it that needs no file
([below](#a-repository-with-no-verify-settings)), and the caller can
[give the test commands](#test-commands-from-the-caller) instead.
An invalid file is *not* defaulted: it raises `LeanConfigError`, because a
typo'd budget must not silently become "no budget", and `ready` refuses it the
same way.

```json
{
  "version": 1,
  "autoMerge": false,
  "verify": {
    "fast": "cd extension && bun run check",
    "full": "cd extension && bun test",
    "test": "bun run {file}",
    "testDir": "extension/smoke-tests",
    "testGlob": "test-*.ts"
  },
  "lean": { "protectedPaths": ["angular.json", "package*.json", "theme/"] },
  "budgets": { "build": { "turns": 100, "tokens": 5000000, "minutes": 10 } }
}
```

`bun run {file}` is not pytest, so with the project roster on (the default)
this config also needs a `verify.roster` (below) or
or `ready` refuses the run.

- **`version`** — must be exactly `1`; anything else, including absent, is
  invalid.
- **`verify.fast` / `verify.full`** — shell strings run with `cwd` at the
  worktree root, fast before full — the first red tier ends the loop, each under its own
  bound, 30 minutes unless `verify.tierMinutes` says otherwise. A committed `.pi/verify-cmd` is the fallback for the full
  tier **only when `work.json` is absent** — the loader's answer, which a lean run reaches only when its
  caller gives the test commands ([below](#test-commands-from-the-caller)). Beside a `work.json`, lean's gate and `ci`
  step read the tiers from `work.json` alone and no step runs `.pi/verify-cmd`.
- **`verify.tierMinutes`** — how many minutes one run of `verify.fast`, of `verify.full` or of
  the project roster may take in the `direct` step's gate, and the full check of `merge-check` when it
  comes from this file: a whole number from 1 to 1440, 30 when absent.
  A run that is cut makes that gate `unknown`, which withholds the certificate, so a project whose suite
  needs longer sets this. Two limits stay above it. With a deadline
  from the host, 23 minutes of what is left when the gate starts are kept for the review and the handoff; one
  run of a check gets at most half of the rest, and the roster half of that. And a headless run ends as `driver-wedged` after 6 hours,
  which no setting moves. The `ci` step runs `verify.full`
  once more under `budgets.ci.minutes`, so raise that as well. Nothing is written to the progress stream
  while a check runs: a host that stops a silent run needs a longer limit too. An older pi-rukas ignores
  the field and gives 30 minutes.
- **`verify.test`** — the per-file runner template: argv form, never through a shell, exactly one whole-word `{file}`. `ready` requires it, whatever the spec's criteria. A project with no test runner points it at the file itself — `"verify": { "test": "sh {file}" }` — which needs no runner. `verify` runs the spec's `command` criteria through it, and with the roster on it is the source of the derived roster command.
  A `command` criterion is run through the template in **argv form**, and `command` is itself accepted only as a plain repo-relative file path: anything else (a command line, a metacharacter, a path outside the normalised repo-relative form, a file that changed since the base) is recorded as *not runnable* — never red, never passed — and `publish` keeps the PR a draft. And `sh {file}` executes the file, so a criterion's file must be a script `sh` can run and must exit **0** to count as held.
  With the roster on (the default), that setup also needs a `verify.testDir` (or `verify.testDirs`) + `verify.testGlob` pair to enumerate, and a `verify.roster` that reports on it; a roster with no pair to enumerate hands back at every `verify`.
- **`verify.testDir` / `verify.testGlob`** — a pair or neither: where the project's test files live and what they are called. The roster enumerates the files the pair names at any depth below `testDir`, at the base commit, so the project's own CI and the run's roster read the same files. A repo with several test roots (one `tests/` per package of a cargo workspace) sets **`verify.testDirs`** — an array of directories, each held to `testDir`'s rules — in place of `testDir`; setting both is refused. The one `testGlob` names the files in every root. Each rule — traversal, absolute, hidden, trailing slash, wildcard, non-normalised spelling, `*`-count, missing extension, leading dot, surrounding whitespace — is refused at load with `LeanConfigError`, and one without the other is refused.
- **`verify.roster`** — the project roster's report command, argv form like
  `verify.test`: `{dir}` is the tree it runs in, `{report}` the absolute path it
  must write **JUnit XML** to — the report is the only place the roster reads
  test names from. Unset, the command is derived pytest-style from `verify.test`
  (`--junitxml={report} {dir}`), so with the roster on (the default) `ready`
  **refuses a run** whose `verify.test` has no argv word named `pytest` or
  `py.test`: `verify.roster is unset and verify.test is not pytest …`. A set
  `verify.roster` whose `--junitxml` path is absolute or climbs out with `..` is
  refused the same way (`verify.roster writes its report to …`). The rule
  is mechanical, not a guess — a wrapper that forwards to pytest without naming
  it sets `verify.roster` to its own derived form (`scripts/test.sh
  --junitxml={report} {dir}`). With a derived roster, the base leg runs the project's runner over the files
  containing the head's failing ids in one invocation. When the narrowed run stands, the base counts are its
  own; when the whole-suite fallback runs, they come from that fallback. A configured `verify.roster`, a
  non-pytest runner, a `--rootdir` or `-c` in `verify.test`, or a second pytest configuration above a selected
  file uses the whole suite instead. If the narrowed base run still fails a head failure, the whole suite runs
  again to judge it. A name that fits no tracked file makes the gate `unknown`;
  when the deduped head failure list reaches the names cap, the base leg is skipped. The gate records head, base
  and edited-file seconds separately as `rosterHead`, `rosterBase` and `rosterEdited`. Two recipes for runners that are not pytest:
  - **A shell runner** — `"roster": "sh scripts/roster.sh {report}"`, run with
    the tree as its cwd. Names must be the same at head and in the base checkout,
    so they are tree-relative:
    ```sh
    #!/bin/sh
    report=$1
    status=0
    {
      echo '<testsuite name="sh">'
      for t in tests/test-*.sh; do
        if sh "$t" >/dev/null 2>&1; then
          echo "  <testcase name=\"$t\"/>"
        else
          echo "  <testcase name=\"$t\"><failure/></testcase>"
          status=1
        fi
      done
      echo '</testsuite>'
    } > "$report"
    exit $status
    ```
  - **`cargo nextest`** — stable `cargo test` writes no JUnit, nextest does. In
    `.config/nextest.toml`, `[profile.ci.junit]` with `path = "junit.xml"` makes
    `cargo nextest run --profile ci` write `target/nextest/ci/junit.xml` under the
    workspace root; a wrapper copies it to `{report}` and keeps nextest's exit:
    `"roster": "sh scripts/roster-nextest.sh {report}"` with
    ```sh
    #!/bin/sh
    cargo nextest run --profile ci --no-fail-fast
    status=$?
    cp target/nextest/ci/junit.xml "$1" || exit 1
    exit $status
    ```
    A custom `store.dir` or `CARGO_TARGET_DIR` moves that file; the path is
    the operator's to check against their nextest version. The base leg runs in a
    fresh checkout, so it pays a cold build unless the target dir is shared.
- **`lean.direct`** — optional; the one value is `"attempts"`, and anything else is
  refused at load. Absent, the `direct` step is a developer and a finisher. With it, the
  step is [independent attempts](#independent-attempts).
- **`lean.protectedPaths`** — an array of repo-relative **gitignore-style globs**
  naming the paths *your* project will not let a child's edit survive. The lean
  folds already revert edits to a fixed built-in list (`.pi/`, `.github/`,
  `agents.json`, `CODEOWNERS`, `.gitmodules`) because those decide what the run is
  judged by; this field adds your own — a framework config, a lockfile, a theme
  directory — and a changed path matching one is **reverted by the reset and named
  in the step's reason** (`reverted: <path>`) exactly as a built-in one is. Read at
  the base commit like every other field, so a child cannot widen what protects it
  by editing the file.
  **The matcher** (`extension/src/lean/protected-globs.ts`, and the table test that
  reads each row off `git check-ignore`): `*` spans characters *within* one segment
  and may span none, so `package*.json` names `package.json`; `?` spans exactly one
  non-separator character; `**` spans zero or more *whole* segments, so `a/**/b`
  names `a/b` and `a/x/y/b`; an entry with no `/` is a basename matching at any depth,
  so `angular.json` also names `src/angular.json`; a trailing `/` means that
  directory *and everything under it*, so `theme/` names every file beneath it and
  never a file called `theme`. Matching is case-sensitive for the revert; `land` also
  holds a path that matches in another case, as it does for the built-in list.
  **Validity** — an entry is refused at load with `LeanConfigError`, which quotes
  it: absolute, a `..` or `.` segment, empty or whitespace-padded, a backslash, a
  leading `!`, a doubled slash, or any shell metacharacter or invisible / control /
  zero-width / bidi character — the invisible class is `\p{Cf}` (the format
  characters, TAGS block included) plus the controls, NEL and the line/paragraph
  separators. A pattern is a rule, not a document, so four counts are
  capped too: 256 characters, two `**` segments, four `*`/`?` wildcards in one
  segment, and **four wildcards in total** across all segments (each `**` counting
  one) — these ceilings and the positional refusal are retained unchanged for
  compatibility with the regex arm. The default matcher is a linear,
  non-backtracking segment walk; `PI_ENSEMBLE_LEAN_GLOB_LINEAR=0` restores the
  regex arm. Every rule a project
  actually writes sits at three wildcards or under. **A `*`/`?` beside a `**` segment with only
  literals between them is refused by shape, whatever its counts** — that wildcard is
  retried at every offset the neighbouring `**` can absorb on the regex arm, so its cost carries a
  length term on top of the depth term. The default linear arm does not pay that retry cost; the
  positional refusal is retained unchanged. The refusal names the segment; a leading `**` itself
  is allowed, and so is a wildcard after the last one, which is where `src/**/*.vue` and `**/*.lock` put
  them, and a **bare** `*` or `?` as a whole segment is allowed beside a `**`; this positional rule
  and its exemption are unchanged on both arms. `dir/**/` is refused as
  the same rule as `dir/**` written twice: the `**` already takes everything under
  `dir` and the trailing `/` then asks for one more segment below that, so the
  refusal points at `dir/**` — the spelling that says what it means. `*`, `?` and `**` are
  otherwise legal, so `verify.testGlob`'s stricter rules deliberately do not carry
  over — this field *is* a glob.
  **An entry that matches nothing is accepted**, not refused: a rule for a file the
  project has not written yet is a rule someone meant. It is *disclosed* rather than
  accepted silently — the step's reason carries
  `protected paths matched nothing: <entries>` for the **configured** globs that
  named no changed path, because that is the one way a protection can rot without
  anyone noticing. Built-in paths are not on that list: the built-in list is the
  shipped rule rather than one the project wrote, and a built-in path the child
  touched is already named in the `reverted:` clause.
  **The residual, stated plainly:** configured globs take part in lean's build and review-fix folds *only*. `--allow-protected`, the develop protected-path gate
  and the merge protected-path gate keep the built-in list, so a configured glob is
  not a path those gates refuse — it is a path the folds undo. A project that needs
  one enforced there too still needs its own verify-tier check for it.
- **`autoMerge`** — boolean, optional. One of the three merge permissions: `true`
  is yes, `false` is no, absent says nothing. `land` reads it at the run's base
  sha. An unreadable config refuses, naming the read rather than pretending the
  project declined. See [Who may say that a run merges](#who-may-say-that-a-run-merges).
- **`mergePauseAt`** — 1 to 50, optional, default `2`. `merge-audit
  --report` opens a `merge-paused` issue when this many `merge-fault` issues
  were opened in the last 14 days. It is read at the audited tip; with an
  unreadable or invalid file the first fault pauses.
- **`budgets`** — per state, each `{turns, tokens, minutes}`, non-negative
  integers (`0` is unbounded for turns and tokens; `minutes` absent or `0` is
  no minute bound, never "no time left"), merged
  **over** the shipped defaults, so naming `build` alone keeps the defaults for
  the others. A state name with no default row is **refused** — a typo'd key is
  a ceiling nobody reads.

**Shipped defaults** (`DEFAULT_BUDGETS` in `extension/src/lean/config.ts` — the
jsdoc there carries the measurements they were sized from; `test-lean-config.ts`
pins the table against literals, so changing a number is a deliberate edit):

| State | turns | tokens | minutes |
|---|---|---|---|
| `build` | 800 | 150M | — |
| `review` | 600 | 100M | — |

The step rows ship **no `minutes`** (#2753): the right length depends on the
endpoint's token speed, so a shipped guess only ever steered and killed slow but
working children. With no row, a step's child is bounded in time only by the
host's deadline (`--timeout` or the cycle env), from which its bound is derived
per dispatch, and the `review` step's own wall keeps only its deadline reserve.
A repository that wants a minute ceiling sets `budgets.<state>.minutes` itself.
| `ci` | 0 | 0 | 30 |
| `derive` | 30 | 2M | — |

The `build` row bounds each child the `direct` step dispatches: the first child, the finisher and a gate-fix round. A ceiling-stopped child is not re-bought; what it left on its tree is kept.

`derive` is not a state — it is the spec-intake child's row (see **Spec intake**
below), and it exists so an operator can price and bound a drafting pass without
touching a step's ceiling. It ships no `minutes` (#2759; was 10): the silence
detectors end a hung child, and `budgets.derive.minutes` still bounds it when set. The figure is declared in `lean/derive-budget.ts`, the
leaf both `config.ts` and `spec-derive.ts` read, so the ceiling and the code that
arms the child with it cannot drift.

**When a budget fires.** `turns` and `tokens` abort at once at a turn boundary.
`minutes` arms the child bound (`spawn-child-bound.ts`): a **wrap-up steer at the
bound**, then a kill at **bound + grace (`PI_ENSEMBLE_CHILD_BOUND_GRACE_MS`,
10 min)**. Every lever bounds ONE CHILD, not a step's whole spend. For `build` (the `direct` step) a breach is handled inside the step rather than routed: the child's tree is kept as it stands and the step goes on. **`review` is the exception**: it has no `budget` kind, so
a stopped review child THROWS `ReviewInfraError` whose message is the shared
`budgetSentence(state, fired)` and whose rows are the children the step bought;
the run hands back (**10**) with that sentence as its cause, on the step record
and in the host's `failure.message` alike. A review step therefore never carries
the `limit`/`value`/`used` trio — the prose is its channel. `PI_ENSEMBLE_DISPATCH_CAPS=0`
makes the wall clock inert, and the step says so.

**A review that threw over a green head is still a handback.** Every throw site of
`reviewOutcome` is read the same way: the bound stop, the budget stop, a refused re-review,
the lens-did-not-run refusals, the head-identity and entry assertions, and the config, issue
and threshold loads. The run is routed into the reporting step, which records the head origin holds,
uncertified, and pushes nothing. The run ends `handed-back` at exit **10**. There is no `publish` and no
`ci` arm for a head whose review did not complete, and no such head ever lands: `land` stays gated
on a decided green `ci` and a review done. The named reason rides the thrown message, so the
terminal cause line and the handback comment both carry it, and `issues[].reviewComplete` stays
`false` from the review step's own record. The handback keeps its draft state, so it carries no cap
string. `PI_ENSEMBLE_LEAN_REVIEW_INCOMPLETE_HEAD=0` is the only off value; off, the throw is
stamped where it stands, which is the behaviour of the release before the knob. A resumed run does
not re-dispatch `review` for a head it already handed back as incomplete; only an operator restart
does. Sources: `extension/src/lean-handback-cause.ts` (the arm's finding and its NEEDING line),
`extension/src/lean-errored-review-report.ts` (the routing), `extension/src/lean/handback-heads.ts`
(the rule) and `extension/src/lean-review-incomplete-head-switch.ts` (the switch, its only reader).

**The bound on one model request.** Every ceiling in the table above is read between
turns, so a child whose model request never answers spends no turns and emits no tokens: it
sits inside its own `minutes` bound while the cell's deadline passes under it, and the
deadline is checked only **between** steps — so the harness's outer wall takes the cell, with
no result document and the patch lost. The fourth lever of the same budget arm watches the
child's own progress stream: quiet for the derived window with **no tool call in flight** is
a hung request, and the child is aborted through the same `AbortController` the turns and
tokens levers use. The step ends as the `budget` verdict those levers already produce, with
`limit: `"stall"`, so the step record, the handback cause line and the host's
`issues[].failure` all name it rather than a wall-clock timeout.

| | |
|---|---|
| the window | **derived, never configured**: `PI_ENSEMBLE_HANDOFF_TIMEOUT_MS` + `REVIEW_DEADLINE_RESERVE_MS`, clamped to what the resolved deadline still leaves outside the handoff allowance. |
| not armed | no resolved deadline, `PI_ENSEMBLE_DISPATCH_CAPS=0`, or no room left outside the allowance — where the between-steps stop already decides. Each inert arm says which on the trace; silence is never a pass. |
| never a stall | a tool call in flight: a whole offline suite is one silent `bash` for tens of minutes (#951). |

`PI_ENSEMBLE_LEAN_REQUEST_STALL=0` is the only off value; it returns a hung request to being
bounded by the outer wall alone. Sources: `extension/src/request-stall-policy.ts` (the switch and the window),
`extension/src/lean-step-bound.ts` (the lean reserve, armed by `stepDispatchArms`), `extension/src/lean/step-budget.ts` (the arm and the verdict).

**The review step's own clock.** Every lever above bounds ONE CHILD; the `review` step also bounds
ITSELF, because it buys one proof reviewer, the checks the driver runs for it (three runs at the head,
one at the base).
Its bound is `budgets.review.minutes` (the same row the children are armed from), and its stop line is
the handoff allowance (`PI_ENSEMBLE_HANDOFF_TIMEOUT_MS`) plus the 30 s a child needs
(`lean-direct-proof-clock.ts`): publish has already run, so nothing else is held back. The clock is
asked before every child and every check run. A stop leaves the review incomplete, an `error`, so the
run **hands back**; the step's reason and warn line name the stop, and a stop whose per-child cause is
already on the record keeps that cause line beside it. Routing is the review row's: a clean
certificate with `PI_ENSEMBLE_LEAN_DIRECT_LAND=1` goes to `ci`, anything else hands back. Under
`PI_ENSEMBLE_DISPATCH_CAPS=0` the step clock is **inert** and carries the same "budget is inert"
warning the child lever prints.

A record the retired review wrote is refused on load, by name: a decided `verify` step, a `fixed`
review, a `review` step carrying its `rounds`, `waves` or `review` tallies, or any step carrying
`reviewBound` or `preFixHead`. Remove the named state file and rerun.

## Running it

**Interactive.** `/work <issue>` — one positional issue number, nothing
else (the `--timeout` flag is the headless verb's; the interactive command takes
the deadline from the environment, exactly as the headless one does). It seeds the
run with the mainline sha, drives it to a terminal state and notifies one summary
line: `work-lean #<issue>: handed-back (exit 10) — <reason>`, which is what `lean/command.ts` prints: the verb in it is the code's, not the one typed.

**From an agent.** `start_work_driver` (and its sibling `start_lean_driver`) is
the tool an orchestrating agent calls to start the same engine `/work` runs:
it takes `issue`, optional `specIntake`
(`require` or `derive`), optional `timeoutMinutes` and optional `restart`, where
`specIntake` and `timeoutMinutes` mean what `--spec-intake` and `--timeout` mean
to the headless verb, and `restart` is the tool's form of the operator's
`--restart`: it travels as a value into that run's engine options, never as an
environment write. The outcome arrives in the calling session as one
`[ensemble:async]` steer naming the issue and one of `landed`, `handed-back`,
`not-ready` or `crashed`. `specIntake` applies to that run only and never writes
`PI_ENSEMBLE_LEAN_SPEC_INTAKE`. The run's trust mode is the session's, so it is
gated exactly as `/work` from that session. The tool refuses an issue whose
lock (`.pi/lean-state/<issue>.json.lock`) is held, and says whether the holder is a run
it started or one it did not; for an issue whose state file already records a
finished run it replies with that outcome and starts nothing, unless `restart`
is set — then the finished record is superseded and a fresh attempt begins, and
against a record that has not finished the restart is refused with nothing
started (resume that run by calling without it). It has no merge
parameter, and `PI_ENSEMBLE_LEAN_MERGE` is not read here: the project's own
permission at the run's base decides, unless the record it resumes already holds
a `--merge` word the headless verb stored.
Killing the job with `dispatch_kill` lets the step already running finish, then
stops the run at the next step boundary the way the cycle deadline does: it ends
`handed-back` with a reason naming `job killed at <state>`, the reporting steps
still run, the job reads as killed, and the lock is released. A quit mid-step
reaches no boundary: the run resumes from its state file, and the next run takes
the lock over from the dead owner.

**Headless.** the lean verb `pi-rukas-headless work-lean <issue> [--timeout <minutes>] [--json]` (`work` is its identical second key) takes exactly one positional issue number; `--json` is accepted and changes nothing, as with every other subcommand. Stderr carries only NDJSON v1 log lines; stdout carries exactly one JSON document. The run's own code is the exit code; the verb adds no policy of its own. The classic driver was deleted in #2950: there is no other work verb.

**The caller's clock.** `--timeout <minutes>`, or `PI_ENSEMBLE_CYCLE_DEADLINE` /
`PI_ENSEMBLE_CYCLE_BUDGET_MS` exported by the host, arms the same whole-cycle
deadline `work` reads — one reader, so the two engines cannot disagree about what
one environment means (`features.leanDeadline`). When more than one is set the
ladder is fixed: `PI_ENSEMBLE_CYCLE_DEADLINE` first — it is absolute, and whoever
set it owns the clock — then the `--timeout` flag, then the exported
`PI_ENSEMBLE_CYCLE_BUDGET_MS`. The flag beats the budget because the flag is one
caller's word about THIS run and the budget is the host's default for all of them
(`features.timeoutFlagPrecedence`); `PI_ENSEMBLE_TIMEOUT_FLAG_PRECEDENCE=0` puts
the exported budget back above the flag, which is the order this verb had before
#2362, and logs nothing at all — the switch at `"0"` writes no line for any row. A
value the reader does not honour (a typo, a non-positive budget) is unset rather than
an arm, and the disagreement that does exist costs one `WARN` line naming both values
and which won — printed once, where the run first persists its arm. Step work ends at
`deadline − PI_ENSEMBLE_HANDOFF_TIMEOUT_MS`: the run starts no new step after
that and ends `handed-back` at 10 with its document, the way `work` parks. The
resolved absolute deadline is persisted on the run's state record (`deadlineMs`)
at the first boundary that resolves it, so a resume keeps the clock its first
round started and a host can tell a deadline stop from any other handback. A
step already running has each child bounded by what the deadline leaves outside
the allowance (#2660), or by the repository's own `minutes` row when that is
tighter; with neither, nothing bounds it in time but the silence detectors. The `review` step is the
one step that consults the deadline from *inside* itself, stopping when the time
left falls inside the handoff allowance plus `REVIEW_DEADLINE_RESERVE_MS` (see
"The review step's own clock" above). Pass the deadline so the run reports
before the caller's kill.

The **routed report** is the exception to "nothing runs past the line", and the one
step that therefore needs its own wall. When the clock stops a working step whose
newest work entry is a review, the run is not stamped where it stands: it is
routed into `handback`, so the comment and the head fields actually run.
That report is exempt from the stop test and
is not started through the step machinery, so it is unbounded by both the step
budgets and the clamp — it is bounded instead at `handoffReportBoundMs()`, the
allowance the routing spends **plus a 20 % headroom** (`REPORT_BOUND_HEADROOM_RATIO`),
raced against the reporting handler. The headroom is there because the awaits inside the
reporting step carry their own per-call `git` and forge ceilings and those sum to more than
the allowance: a bound equal to the allowance would cut a report in which nothing hung —
every call answering just inside its own ceiling — and lose the rewind. The headroom rides
on top of whatever you set `PI_ENSEMBLE_HANDOFF_TIMEOUT_MS` to, so raising the allowance
raises the bound with it. The bound is kept inside the child-bound grace
(`PI_ENSEMBLE_CHILD_BOUND_GRACE_MS`), the wrap past the deadline at which the run would be
killed: a bound at or past it would never fire, and every cut would be a kill. When that bound
fires the handler's verdict is dropped, no report entry is written, and the run takes
the plain deadline stamp with the timed-out report named in its reason and warned on
stderr — the record of a cut report is deliberately distinguishable from an ordinary
stop and from a kill.

**Who delivers the report.** On `PI_ENSEMBLE_HANDOFF_CHANNEL=host`
(`features.leanHandoffHost`) neither reporting step posts to the forge: `handback`
and `decline` still run and still leave their text on the step log, and the
result publishes it as `issues[].handoff.body` with `handoff.channel: "host"` and
`handoff.labelSkipped: "host-channel"` (`labelApplied` stays `false` — lean has no
label step). On the default `forge` channel both post, as before, and a post the
forge refused is reported by the contract's own pair (`handoff.bodyError:
"not-recorded"`, no body), which is how a host tells "the forge took nothing" from
"the host owns this".

**Why it stopped.** `failure.kind` is `timeout` for a step that blew its own
budget, `verify` for a red gate, `crashed` for a handler that threw and `process`
for exhaustion or a forge refusal. `failure.cause` (`features.leanFailureCause`)
is added only where the run recorded a kill it can attribute — a `minutes` ceiling
whose child row reported `ok: false` — and it comes from the same classifier
`work` uses (`self-killed:child-bound`). A `turns` or `tokens` ceiling stops a
child at a turn boundary and is not a kill, so it gets no cause: `failure.message`
already names the lever, and a cause the run never observed would send a host's
retry ladder off a fact nobody recorded.

With `features.workLeanResultSchema` in `--capabilities` (value `5`) that
document is the **schema-5 result** — `schemaVersion` and `issues[]` with one
entry, in the same field names `work` uses (`status`, `cap`, `failedStep`,
`failure`, `branch`, `prUrl`, `usage`), so a host comparing the two engines
reads one document. The fields `work` never writes are **`prState`** and
`reviewComplete`:

| `prState` | When |
|---|---|
| `ready` | the forge was read to say the PR is not a draft, AND the run's own gate certified the head publish shipped, AND no DECIDED `ci` has gone against it, AND `land`, if it ran, merged it or left the merge to a person. A run with **no `ci` step** is unjudged by the pipeline, not refused — a `ci` that ran blocks `ready` only when its newest step was not green |
| `draft` | the forge said the PR is one, or any half of the `ready` evidence is missing |
| `none` | no decided `publish` step left a PR URL |

`publish` opens the PR as a draft, and `review` marks a certified head's PR ready
(`PI_ENSEMBLE_LEAN_DIRECT_LAND=1`). It then reads the PR back and records the draft state together with the
head the PR stood on (`Outcome.prReadBack`). That record answers while no `publish` attempt follows it, it
names the published head, and `land` did not put the PR back to draft. A `land` that refused because the
forge no longer holds what was judged (another head, a failing check, a conflict, a closed PR) or could not
be read also answers `draft`: only a refusal that leaves the merge to a person (the merge permission, the
merge-author list, a protected path, a [`BLOCKED` no check explains](#a-pr-that-waits-only-for-an-approval);
`Outcome.personMerges`) keeps `ready`. A read-back the forge did not answer
does not stop the run, but nothing is recorded and `prState` stays `draft`. So does a red `ci`, although the
PR itself is still marked ready on the forge. The handback comment follows the same record: it says the head
stays a draft unless the forge was read to say otherwise, and then gives what `ci` or `land` answered.

Both sides of that rule are typed records (`Outcome.publishedHead` is the full
40-hex head the step pushed; the certificate's head is the direct head it judged)
and neither is read out of prose. `ready` is the only thing that earns a handoff
cap, and it does not earn it alone:
**`awaiting-human-merge` means `ready` with a completed review on the head the PR now
stands on**. The newest `review` step must have returned `done`, and no `publish`
after it may leave a head the review did not judge. A review that stopped at its own
clock ended in an error, and a log with no `review` step never reviewed. Either
these reports **`review-incomplete`** with `reviewComplete: false` instead (same exit 10,
its own `awaiting-human-merge` cap). `reviewComplete` is `true` only where the step's own
record says the review finished on the head that shipped, and `false` is never a default.
A throw is not a cap's subject: the run that threw never reached a ready PR, so it
carries no `review-incomplete` string and no `reviewComplete` key at all, only `failure` and the
handback's own head lines. The key is written only beside the two caps above, so a merged run, a draft or
a run that never reached `publish` carries neither cap nor field. A draft, or a PR over
a gate that did not clear its head, gets no cap and rides `failure` alone. A
build without the feature writes lean's own
pre-#1920 document (`state`, `summary`, `steps`, `prUrl`) and has no `prState`:
refuse the image rather than guess.

**Exit codes** (`EXIT_CODES` in `machine.ts`, plus the two the verb adds):

| Code | Meaning |
|---|---|
| 0 | `landed` |
| 10 | `handed-back` — a setup refusal at `ready` included (`failure.kind: "setup"`), and an empty `direct` attempt (`failure.kind: "direct-empty"`) |
| 11 | `not-ready` — the issue's spec was refused, or the issue needs a decision first (`failure.kind: "needs-decision"`) |
| 30 | the run threw, with `error.code: "crash"` |
| 40 | bad arguments, or a live run already holds this issue's lock (`error.code: "refused"`) |

30 and 40 come from the headless runner's `EXIT` table, not from the machine;
`0`/`10`/`11` are the machine's and are re-validated against it, so a run that
reported `{code: 99, state: "landed"}` is a crash rather than a document.

**Resume.** The state file *is* the resume. `runLean` loads it, folds the
append-only step log through the table, and refuses a file whose snapshot the
fold cannot reproduce. A step recorded **without** an outcome is a crash mid-step
and is the only thing re-run — so a crash never double-bills a build or re-posts
a comment. A run carrying a terminal `result` returns verbatim provided the stamp
agrees with the log (terminal state, matching code, and a `landed` whose land
gate actually holds); a stamp the log did not earn is a `LeanStateError`.
One record does not return: a `not-ready` one whose ticket text changed starts a fresh
run ([headless.md → Bad tickets for hosts](headless.md#bad-tickets-for-hosts)).

**Lock.** `<repoRoot>/.pi/lean-state/<issue>.lock`, taken atomically with its
owner identity (`<host> <pidns> <pid> <starttime>`) written inside it. Only a
holder this process can **prove dead** is reclaimed; a live, foreign,
unjudgeable or unreadable owner all refuse rather than risk driving one issue
twice. A refusal is `LeanLockError`, which is what the
headless verb maps to exit 40.

## Independent attempts

With `lean.direct: "attempts"` the `direct` step runs three plain sessions in parallel.
Each gets the ticket and the code at the run's base in a tree of its own, is told
nothing of the others, and is asked for the change and tests for it. After that no
model is asked anything:

1. Each attempt's changed paths are split into test-side paths and the rest (by
   `verify.testDir`, `testDirs` and `testGlob`, or by name where those are not set).
   Rename detection is disabled for the path reads, so a rename is a deletion plus an
   addition and the deleted side cannot disappear from the record.
2. Every runnable test file is run with `verify.test`, one file at a time and never
   through a shell. `green` continues, `red` is a failure, and `unclear` or `infra` is
   an error. Every file is attempted unless the deadline stops the cross-check: an error
   makes the whole cell an error, otherwise any red makes it a failure. A test set is
   **sound** when it passes on its author's change and fails at the base.
3. A cell for attempt A's tests on attempt B's change lays B's complete snapshot first:
   both B's non-test and test-side paths, including deletions. A's tests are laid on top.
   Thus a test-side file added by B can break A's tests instead of being invisible to
   the cross-check. A change **agrees** only when at least two other attempts left a
   sound set and it passes all of them; an unreadable cell is not a pass or a failure.
4. The attempt that passes the most sound sets of the others is committed with its own
   tests and published as a draft; a tie goes to the lowest number. The commit must contain
   exactly the pick's captured paths, bytes and executable bits; a missing, extra or
   different path prevents a `yes` verdict. The run tree is reset to the attempt's base
   before the pick is laid, and no directory is created through a symbolic-link ancestor.

A pick that adds, changes or deletes a test-side file that is not itself a runnable test
(a helper, conftest, fixture or snapshot), a file one of the `verify` commands names, or
runner configuration (`pyproject.toml`, `package.json`, `*.config.*` and the like) records a `supportFiles`
count and a printable `supportPaths` list, because such a file can change what the
project's own tests check. The count withholds `yes` and names the paths. Each attempt row also records `errors`: how many of the other sound sets
could not be run on that attempt's change. Those counts appear in the hand-back lines
and in each headless attempt row; cell errors are traced with their cause.

The run goes `publish` → `ci` → `handback`: there is no review step, and it never
merges, whatever `autoMerge` says. It ends with a **ready verdict**, in the hand-back
comment and in the headless result as `issues[].ready`
(`verdict`, `reasons`, `pick`, `attempts`):

| Verdict | When |
|---|---|
| `yes` | the rows independently establish agreement (the pick has no failures, passes every other sound set, and at least two such sets exist), the published change equals the pick's captured bytes, no support file needs disclosure, no project test that passed at the base fails, no weakened edited existing test's base version is reported red at the head, CI is green on that exact head, and no path a person has to merge changed |
| `no` | every session ran and no attempt left a change, or a project test, an actual red CI check or a person-path check was observed and failed |
| `could not verify` | a part could not run or a record is inconsistent: fewer than two other sound sets, no usable `verify.test`, an unclear/infra cell, a session or capture could not run, the deadline left no room, support paths changed, the commit differs from the pick, a weakened edited test's base version is red at the head, the gate is not bound to the delivered head, or CI did not run |

A CI `red` caused only by no configured full verify tier or by the forge reporting no
checks retains kind `red` for routing, but carries `ciNotRun: true`. Attempt readiness
therefore says **could not verify** with that CI step's reason, not `no: CI is red`.
The gate is used only when the direct step delivered the same head that the gate
verified; CI is used only from a step after the newest direct step.

**Known limits.** A script that only another script or `.pi/verify-cmd` calls (or that a
command reaches through a directory or a wildcard) is not recognised as steering the checks,
and the list of runner configuration names cannot be complete; list such files in
`lean.protectedPaths`. An attempt that replaces a file with a directory of the same name
ends as `could not verify`. A base failure caused by a missing non-test file still counts as
a failure at the base when the runner names the test file. An unedited project test that
becomes skipped is not noticed by this comparison.

The PR body states the verdict as it stood at publication, before CI had run. The trees
are separate, but they are not a security boundary between the sessions.

## What you get back

**A PR** — and today a PR plus a handback comment is the normal outcome, since
nothing past `publish` is built. The body (`publish-body.ts`) is the run's own
claim about itself, generated from the step log: one row per acceptance
criterion with the verdict the gate recorded for it — `green`, `red`, `not run`, `passed (command; …)`, or
`manual — needs a human`. It also carries the gate's reason verbatim (fenced),
the base sha, the version stamp, and the `role = model` pairs the run dispatched.
A run whose head
is not green, or whose spec has a `manual` criterion or an unrunnable `command`
criterion, opens the PR as a **draft**.
A body the public-text check refuses is replaced once by one without the words of the ticket, the review
and the gate; each of them then reads "a part of the report was withheld by the public-text check".

**A state file** at `.pi/lean-state/<issue>.json`, written atomically
(tmp + rename). It is WAL-shaped: `steps` is the append-only log (one entry per
visit, keyed `<issue>:<state>:<n>`, outcome stamped in when the step settles)
and `state`/`counters` are a cache that `resume.ts` re-derives rather than
trusts. Read it when you want to know what a run actually decided.

**The certificate.** On a direct-only run the `review` step's outcome also carries
`directCertificate`: whether this head's own evidence is clean (the gate, the proof review, the
criteria, the head's identity and the gate files), and every reason why not. The
merge grant and the merge author are not in it: `land` judges those alone. The gate-file predicate here is wider than `land`'s
hold, so it is the guard for `.gitmodules` at any depth and doctrine prose below the root. With `PI_ENSEMBLE_LEAN_DIRECT_LAND=1` `review` and `land` read it; otherwise it is a record
and nothing else, and the PR stays a draft. Absent means no certificate: the review threw, or the record
was edited, written under another rule or copied onto a step that is not `review`, in which case loading
the run drops it and changes nothing else.

| Field | What it says |
|---|---|
| `causes` | every reason it is withheld, empty on a certified head; the closed list is `CERTIFICATE_CAUSES` in `lean-direct-certificate.ts` |
| `head`, `shas`, `shasEqual` | the delivered head, and the seven commits that have to be one: `direct`, `gate`, `reviewed`, `published`, `origin`, `worktree`, `pr`. `null` is a commit nobody read |
| `gate` | the gate reading: `from`, always the `direct` step (`fix-loop` appears only in certificates an older release wrote), the `head` it was taken at, the verdict (`unreadable`: a record the state loader would refuse), whether the clock cut it, whether `PI_ENSEMBLE_LEAN_DIRECT_CERTIFY=0` kept it from certifying (`certifySwitchedOff`), seconds per leg, and the suite's numbers. The direct step's reading is evidence about the direct head only |
| `criteria` | each `command` criterion as `passed`, `not-run` or `unrecorded`, and how many are `manual` or `test` |
| `review` | completeness, the proven HIGH/CRITICAL findings (`blocking`), the unproven HIGH/CRITICAL findings, which do not withhold, and the refused checks |
| `autoMerge`, `authorAllowed`, `gateFiles` | the grant at the base, the merge author, and the gate files `base..head` touches |

`shas.pr` and `authorAllowed` are always `null`: reading them takes a forge call this step does
not make. The project's CI runs after `review`, so it is not in the record, and a certified
head is one that would still have to pass it. A `test` criterion is counted and not held
against the head, because the direct route freezes no test for it. To count heads offline, take
each run's newest `review` step on a run whose `direct` step `delivered`;
one without the field counts as not certified.

**The moved head.** On a direct-only run the `review` step also saves `directMoved` when the branch is
no longer at the direct head: the `head` it moved to, and `gate`, a reading taken at that head when one
was recorded (only states an older release wrote carry one). The handback reads it, so it never tells the direct gate's green as one
about a head that gate did not read. Where origin was read, origin's head decides, and the recorded
reading counts only for that very head. **Rollback:** a run that died mid-review after a move cannot be
resumed by a binary older than this field; that binary refuses to load the run.

**The handback's head.** A handback reads origin's branch once and
records the head origin holds as `shippedHead` with `shippedVerified: false`. Nothing vouches for
a head a review did not complete on, and nothing is rewound: such a head stays on origin, named as unverified. The host's reading of the same fact is `issues[].gates.handback.verified`, a
`boolean | null` whose `null` means the projection has no answer (`work-lean-gates.ts`), present only
when `features.leanGates` is reported ([headless.md](headless.md)).

### The ready verdict of a direct run

The handback comment of a direct run that published a head opens with whether that head is ready to
merge (after the sentence of an unprepared run), and `issues[].ready` says the same: `yes`, `no` or `could not verify`, with one reason per part.
It is a report. No step reads it: the PR's state, the exit code and `land` are the same without it. It is
derived from `steps` at each read and never stored (`directReadyOf` in `lean-ready-verdict.ts`, which
also takes a loaded state file). Every fact has to be about the head origin holds, as the handback read
it; one that is missing, or about another head, is `could not verify`, and so is a run that never read
origin. After a repair visit the new head has to be reviewed again, and CI counts only after the newest
`direct` step. A `no` in any part wins, and `yes` needs all six. An `attempts` run states its own
verdict instead ([Independent attempts](#independent-attempts)), so a comment holds one ready block.

| Part | `yes` | `no` | `could not verify` |
|---|---|---|---|
| `finisher` | the last developer child ended by itself | | it was cut, lost the work, or had no time; a repair that left no new commit |
| `tests` | tests ran and none the base passes fails | a test or tier the base passes fails | the gate is not green or was cut; no test passed; a tier was red at the base too, or red once; an edited test file's old version fails; a test is skipped; the change touches a file that may decide which tests run. The reason quotes the gate, clipped |
| `review` | it finished and no finding holds | a finding's check passes at the base and fails at the head, at any severity; a CRITICAL or HIGH finding is proven at the head and the base fails it too, also when every reader weighing it lists it and the change ships as `(rare, listed)` | it did not finish; a finding's check never answered, at any severity: refused, not run, stopped by the clock, or red without an assertion or only sometimes |
| `requirements` | every criterion is a `command` that ran and passed | a `command` ran and failed | no criterion has a command; a `test` or `manual` criterion, named by its id; a command that did not run; the criteria the review read are not the ones the gate ran |
| `ci` | the `ci` step was green | the `ci` step was red | not run (it runs only with `PI_ENSEMBLE_LEAN_DIRECT_LAND=1` on a certified head), or it found no checks or no full tier |
| `paths` | no changed path needs a person | | a protected path or gate file changed, named; the run is stacked on a branch the caller named |

A finding whose check passes at the head on each of its three runs is refuted and counts nowhere; one that
passes and then fails never answered. A MEDIUM or LOW
finding proven at the head that is not a regression is named in the `review` reason and never decides the
part; one whose check never answered is `could not verify`, as at any severity.

A file may decide which tests run unless it is outside the test tree, no `verify` command names it, and it is
a document (prose at the root or under a documentation directory) or a source file with no test, config, setup,
fixture or mock word in its path. The rule is coarse on purpose: a changed `package.json`, and a project with
one skipped test, are `could not verify`. A `yes` does not see a test that vanishes because a plain source file
it is generated from changed, a `command` that passes without the change too, or what the review missed.

### Republishing to the PR the run's own `publish` opened

A `publish` that runs again finds origin holding the sha its own previous `publish` wrote, with the forge's single unsettled row for the branch being the PR that same run opened. The lease check has to tell that apart from a branch somebody else is working on.

`pushLeaseTarget` (`lean/publish-republish.ts`) now compares three sources before it
calls a row somebody else's: origin's ref for the branch, the `publishedHead` and
`prUrl` the run's newest DECIDED `publish` recorded, and the forge's rows for the
branch. The push goes when all three agree the branch is this run's own — origin still
holds exactly the recorded `publishedHead`; that sha is an ANCESTOR of the head being
pushed, so the move adds commits and rewrites none (`git merge-base --is-ancestor`);
and the forge answers exactly ONE unsettled row whose url is the recorded `prUrl` and
whose `headRefName` is this branch. It is a re-push, not a re-open: the PR is reused and
its body re-attested. The push remains `--force-with-lease=<branch>:<sha read before the
forge was asked>`, so a move in that window is refused by the lease rather than
overwritten.

A PR that will carry the pushed head is a draft before the push. If it is ready, `publish`
sets it back to draft and reads it back first, so a repository that merges by itself never
sees an unreviewed head on a ready PR. If the forge refuses, or does not report a draft,
nothing is pushed and the run is handed back. The same goes for a list of open PRs that
cannot be read, also when origin does not hold the branch yet, and for a branch that more
than one open PR stands on, since the push would reach them all. The state is read once more
after the push, for a PR that was opened or marked ready in between. Pinned by
`test-lean-publish-draft-before-push.ts`.

Each side of the comparison fails closed on its own: a record missing `publishedHead` or
`prUrl`, a forge listing two unsettled rows, a row whose url or head branch is not this
run's, and a head that does not descend from origin's all keep the old refusal. So does
an ancestry read that cannot answer — a `PublishInfraError` naming the branch and what
git said, never a silent "no" and never a silent "yes". **The reading of PR state is not
this rule's**: `isSettled` stays fail-closed, so a row whose state the forge did not
answer is unsettled and blocks the push.

The rule ships default-on with no switch of its own. Pinned by
`test-lean-publish-republish-own-pr.ts`, which drives the exemption and every refusal
beside it against a real origin.

### Which PR is the run's own

A forge lists open PRs by the NAME of their head branch, and that name belongs to no one repository. One rule
(`lean/own-pr.ts`) says which row is the run's own, for `publish`, the look after a lost create,
`--continue-pr` and the comment with a review's open findings: the one from this repository, and against the
run's base when it was started with `--base`. A row from another repository is passed over: it is not reused
and not changed, and by itself it stops no push. One from this repository against another base is not reused
either, but it can stop a push to the branch. Where the forge does not say which repository a row on the
branch is from, the run is handed back, and the comment is not posted. A run on a fork whose PR goes to the
parent repository is handed back too.

The list holds 100 rows at most, whatever repository they are from. When it is full and origin's branch holds another head, `publish` refuses
before the push: the run's own PR may be one that the list left out. Close those nobody needs, then start the run again.

After `publish`, `review` and `land` go by the number that step recorded and not by the name. Before they
comment on that PR, mark it ready or put it back to draft, they ask which repository it is from, and a
hand-back asks it before it labels the PR or gives its address. Before `land`
leaves a merge to a person it asks the same; one from another repository, or one the forge does not name, is
refused and reported as a draft. A target other than the run's base is named in the reason: the base given
with `--base`, else the mainline. A granted merge is held for a person then.

Pinned by `test-lean-own-pr-rule.ts`, the `test-lean-own-pull-request*.ts` smoke tests and
`test-lens-residuals-own-pr.ts`. `test-pull-request-list-law.ts` holds every place in the source that lists
pull requests, with its reason.

### A create whose answer is lost

A call that opens the PR can fail and open it all the same: a server fault, a time limit, a dropped line.
`publish` (`lean/publish-create.ts`) then waits 15 seconds and asks for an open PR on the branch. One that is
there is taken, and is a draft before the run goes on. With none there the call is sent once more, and a
second failure is read back the same way. The list is asked four times at most; if it never answers, nothing
more is opened, and the run hands back and says that a PR may be there. When the second call is refused
because a PR exists already, the list was late: it is asked again, and the PR is taken. Any other refusal by
GitHub (a 4xx, a login, a GraphQL error that is not its own fault) hands back at once; one that `gh-failure.ts`
does not know, as a refusal by GitLab, is looked up first. Pinned by `test-lean-publish-create-again.ts`.

### The publishable-branch guard, and the mainline it refuses against

Both sites that force-push the run's branch — `publish` and the review step's fix
push — ask one guard first (`assertPublishableBranch`,
`lean/publish-deps.ts`), because the branch they push is state-file data: `main` is
a legal ref name, so legality is not permission. The guard asks its rules in order:
the ref's charset, then the `lean/` prefix, then the mainline — and the pushed
branch must equal the resolved mainline EXACTLY to be refused, so a mainline that
spells `trunk`, a fork's default, or `lean/trunk` is caught by name rather than by
prefix (that last case was already correct before the fix — the probe strips only
`origin/` and the comparison is exact — and is pinned, not claimed as new).

The third rule is fail-CLOSED. The guard first reads the mainline locally (`origin/HEAD`,
then `gh repo view`); when neither answers it asks origin directly with `git
ls-remote --symref origin HEAD`, over the transport the push itself uses, and refuses
with the causes each probe gave when that fails too. A clone that can push can answer
that probe, so the arm that refuses is a clone that could not have pushed — and `gh`
is not required on any arm. The guard runs on the publish, review and rewind paths
alike, so one unreadable mainline no longer skips the check at the two sites that
inherited it from the third. The guard fails closed: when neither the clone nor
origin will name the mainline, the push is refused rather than guessed at — the fail-open
#2255 is the fix for. Pinned by `test-lean-publish-guard-fail-closed.ts`, including the
production wiring.

The guard path itself resolves the forge through no probe: its mainline rules are
`resolveMainline` (`mainline.ts`) and `originHeadBranch`, and the adapter a lean run uses
comes from `resolveCycleForge` with `allowProbe: false` (`lean/io.ts` `forgeFor`), so a
lean run issues no HTTPS probe at all. The probing callers sit outside lean, where
`detectForge` is called with no `allowProbe` — `detectForge(ctx.repoRoot, {})` in
`work-driver-handoff-consolidate.ts` is one — and each then asks a host the known-host
table does not name at `/api/v4/version`, `/` and `/api/v1/version` unless `CI` is truthy
— not `0`, `false` or empty — or `PI_ENSEMBLE_FORGE_PROBE=0` (`shouldProbe`,
`forge-probe.ts`; the switch's own semantics are in [configuration.md](configuration.md)).

What an offline consumer does have to expect on this path is network git, not an HTTPS
probe: when neither `git symbolic-ref` nor `gh repo view` names the mainline, the guard
still runs `git ls-remote --symref origin HEAD` (`originHeadBranch`) before it fails
closed. All three carry the same 30 s `MAINLINE_PROBE_TIMEOUT_MS`, and the network probe
keeps it — the `runNetGit` ceiling that would otherwise apply is 300 s, so the shorter
request wins — which is what makes an unreadable mainline a bounded round of calls and a
refusal rather than a publish step that never answers.

**A handback comment** on the issue, in this order of usefulness: the newest
budget breach **that no step other than a report (`handback`, `decline`) is newer than**, else the newest red `ci`, else the last error; then
`Branch:` and `PR:` (or "no PR yet"). The PR gets its address there, and the label `needs-human-attention`, only
once the forge has said that it is from this repository. For one from another repository the line says "the
recorded PR is not this run's"; where the forge did not say, the address stands with that remark. A comment that could not be posted is
recorded; it never changes the verdict.

## A repository with no verify settings

`work <issue> --unprepared draft` runs lean where the base commit states no test command at all: no
`verify.fast`, `full`, `test` or `roster` in `.pi/work.json` (and, with no `work.json` at all, no `.pi/verify-cmd`)
(`extension/src/lean-unprepared.ts`). The default, `refuse`, is the setup refusal. It is a flag of the headless
verb only, and it is stored when the run is created, so a resume keeps it.

- `ready` says so on stderr and records `notConfigured`. Every later step reads that record.
- The run is `direct`, `publish`, `review`, `handback`. The builder is a model in the worktree and may run the
  project's tests itself; the proof review runs only its own checks.
- **The driver compares the project's own tests, base against head, when the base commit shows pytest**: a
  `pytest.ini`, a `conftest.py` or `pytest` in `pyproject.toml`, all at the root, and no `package.json`
  (`extension/src/lean/config-detect.ts`). It runs `pytest -q` over the whole tree at the head and, when a test
  fails there, over the failing tests' files and one passing test's file at the base, in the
  [restricted environment](#what-a-project-command-can-see), and records the answer on the `direct` step as
  `directVerify`. Nobody confirmed the command, so it is never landing authority:
  - `red`: a test that passed at the base fails at the head, or one the base has no result for fails (a new test,
    which the reason does not call broken). The first kind buys the one fix round a prepared run gets.
    When all of those passed at the base, the whole suite runs once more at the same head: only if that run
    exits 0 with every test of the first run passing is the head not red, and the gate's reason names the tests.
    A `verify.full` that is the same command is not run after a red roster: it could only say the same red again.
  - `green`: tests passed at the head, and every failure is one the base has too. A test that passed at the base
    and neither passes nor fails at the head (deleted, skipped or not collected) is `unknown`, when the base run named
    every test. With no failure at the head the base is not run; the reason says so, and that a missing or skipped
    test is not seen.
  - `unknown`, "not verified" with the reason: no pytest found (a Node test script gives no per-test names), no
    `test_*.py` or `*_test.py` at the base, `pytest` not on `PATH`, no readable report, no test passing in the base
    run, a test that passed at the base and is not run at the head, or a run that was cut. A project that sets
    `python_files` is compared by pytest's two default names all the same: the setting is not read.
- **Time.** The gate's clock bounds it: head and base each get at most 30 minutes, or half of what the host's
  deadline (less the room kept for publish and review) or `PI_ENSEMBLE_LEAN_DIRECT_GATE_WALL_MS` leaves. A run
  that is cut is killed, its files are removed and the comparison is `unknown`; the run goes on.
- It ends as a **draft** at exit 10, whatever `--merge`, `autoMerge` or the prose says. The PR and the report
  say: "Not verified locally. Lean did not wait for the project's CI. Review checks, if any, are listed
  separately." The result carries `localVerification: "not-configured"`.
- When neither child of `direct` keeps a source change, the run hands back as `direct-empty`.
- Still a setup refusal: an invalid `.pi/work.json`, a base that states some test commands but not a usable
  `verify.test`.
- A record that holds only the setup refusal gives way to a run started with `--unprepared draft`.
- `.pi/lean-state/` is added to the clone's `.git/info/exclude`, so `git status` stays clean.

## Test commands from the caller

Whoever starts a headless run can give it the test commands, so the project needs no file:

```
pi-rukas-headless work-lean 42 --verify-full "npm test" --verify-test "npx vitest run {file}" \
  --verify-roster "npx vitest run --reporter=junit --outputFile {report}" --test-dir test --test-glob "*.test.ts"
```

Each option stands in for one `verify` key (`full`, `test`, `roster`, `testDir`, `testGlob`) and has that key's
rules; an invalid, empty or repeated value is exit 40. A value cannot begin with `--`. `--verify-full` runs in a
shell, the other two commands do not (`extension/src/lean-caller-verify.ts`).

- **The caller fills gaps.** Per field, at the base commit: `.pi/work.json`, then `.pi/verify-cmd` (full only),
  then the caller. A committed command is never replaced, nor is the report command derived from
  a committed pytest. An option the base already answers is ignored, changes nothing, and is named in the messages
  and in `issues[].callerCommands`; both are read at the base each time, never from the run record. Beside a
  `work.json`, lean's gate and `ci` step read the tiers from `work.json` alone, and no step runs
  `.pi/verify-cmd`; yet a committed one still counts as the full command, so `--verify-full` is ignored and
  the `ci` step is red for want of a full tier. Put that command in `verify.full`. Lean runs `.pi/verify-cmd` only where the base has
  no `work.json`.
  An invalid `.pi/work.json` still refuses.
- **Stored at creation, and the run's own.** A record that has taken a step, decided or not, keeps the commands
  it was created with: a start that gives none or the same ones resumes it, and a start that gives any other is
  refused (exit 40, `callerCommands.differ` names the options) before a step runs, a `--merge never` it carries
  still stored. A setup refusal gives way to a run that brings commands. No variable, committed file, issue text
  or tool parameter gives them: a run record that git tracks cannot supply them, a record with no step in it is
  no run and supplies no commands (its `--merge` and `--unprepared` are read as any record's), and a `work`
  started inside a run is refused them (exit 40). This is a rule, not a sandbox: a process with the same user's
  rights can write an untracked record with a step in it, and lean then takes its commands, as it takes
  `--merge`. A host that needs a boundary there runs lean in its own container.
- **A typo never counts as a pass.** Before the issue is read and before any model call, `ready` refuses as
  `setup`, in the options' names: a command whose program is not found, a test location that is missing beside
  `--verify-test` or `--verify-roster` or matches no file at the base, and a missing full tier, which `ci` runs. The two
  commands that run without a shell need a program on `PATH`: a shell built-in is refused, and so is `FOO=1 pytest`
  (write `env FOO=1 pytest`). The rest only a run can show. A caller's tier that is red at the head and that the
  base ran and did not pass is never excused, not by the same named failures either: the direct gate is
  `unknown`, `verify` hands back, `ci` is red. A caller's suite in which every test fails at head and base is no
  roster: the direct gate is `unknown`, and a `verify` that builds one hands back. A command that exits 0 without
  testing anything is not recognised.
- **A pre-existing failure stops a landing.** Known and deliberate: a suite that fails at the base cannot land on
  the caller's commands, because lean cannot tell such a failure from a command that never ran a test. Commit a
  `.pi/work.json` with the same commands, whose base-red rule excuses failures named at both, or fix the failure
  first.
- **Prepared as far as they reach.** Such a run is an ordinary one: `--verify-test` is required when the base
  has none, a runner other than pytest needs `--verify-roster`, the roster needs the test location, and `ci` needs a
  full tier; `ready` asks for each of them when it can tell.
- **With `--unprepared draft`** the commands come first. That option acts only when nobody, base or caller,
  gives any command; some commands without a usable `verify.test` stay a setup refusal.

A command is run as a committed one is, with the same environment, and may be quoted to a model child and in a
report: put no secret in it.

## What a project command can see

The commands lean runs from the repository or the caller — the `verify` tiers, `ci`'s full tier, the roster,
per-file and frozen-test runs, the runner preflight, `verify.format`, `verify.freezeCheck`, the compiler canary,
the oracle repair and blocked-build runs, `.pi/worktree-setup`, the direct gate's legs and the caller's commands —
run with one environment (`extension/src/lean-project-env.ts`). `test-lean-project-env-sites.ts` runs each
of these places with a fake login in the driver's environment and fails if the command sees any of it;
`test-lean-project-env-guard.ts` lists every executor call in `src/lean/`, `src/lean-*.ts` and
`src/oracle-repair-*.ts` and fails on one it does not list. The guard cannot see a shared module outside those
files, nor a command run through a function it does not name. The environment is the driver's own minus the
ways to the operator's forge login that a tool finds on its own:

- **Gone:** the forge tokens (`GH_TOKEN`, `GITHUB_TOKEN`, `GITLAB_TOKEN`, their enterprise and access-token
  forms, `OAUTH_TOKEN`, `CI_JOB_TOKEN`), the SSH agent (`SSH_AUTH_SOCK`), askpass helpers, git config injected
  through the environment (`GIT_CONFIG_COUNT`/`KEY_n`/`VALUE_n`, `GIT_CONFIG_PARAMETERS`), and the driver's knobs.
- **Reset:** git reads `credential.helper` and `http.extraheader` as empty after every config file. The helper
  reset empties every helper, URL-scoped ones included, so a helper in the system config, an included file or
  the clone's `.git/config` does not answer. The header reset empties only headers that are not scoped to a
  URL: a header under `http.<url>.extraheader` (the form CI checkouts write) survives it, so lean also resets
  `http.https://github.com/.extraheader` and `http.https://gitlab.com/.extraheader`, plus both schemes of any
  enterprise host the environment names (`GH_HOST`, `GITHUB_SERVER_URL`, `GITLAB_HOST`, `GITLAB_URL`) — the
  form GitHub Enterprise and self-hosted GitLab logins take; and every other `http.<url>.extraheader` key git can see
  from the repository is reset by its own key.
- **Redirected:** `GH_CONFIG_DIR` and `GLAB_CONFIG_DIR` are an empty directory; `HOME`, `XDG_CONFIG_HOME` and
  git's global config are a directory of lean's own whose `.gitconfig` holds only your `user.name`,
  `user.email` and `init.defaultBranch`, so `~/.git-credentials`, `~/.netrc`, `~/.config/gh`
  and a credential helper there are not where a tool looks. Git over SSH is refused (`GIT_SSH_COMMAND=false`,
  which also overrides a `core.sshCommand`).
- **Kept:** `PATH`, `TMPDIR`, the locale, proxies and every other variable. Toolchain caches stay warm: the
  locations that default to your home (`XDG_CACHE_HOME`, `XDG_DATA_HOME`, `PYTHONUSERBASE`, `npm_config_cache`,
  `BUN_INSTALL_CACHE_DIR`, `CARGO_HOME`, `RUSTUP_HOME`, `GOPATH`, `GRADLE_USER_HOME`, and the version managers'
  `PYENV_ROOT`, `RBENV_ROOT`, `ASDF_DATA_DIR`, `VOLTA_HOME`, `NVM_DIR`) point back at it unless you set them.
  Settings kept only in your home (`~/.tool-versions`, `~/.config/mise`, `~/.m2/settings.xml`) are not seen: put
  them in the repository or name them by variable. Caches that no variable moves (`~/.m2/repository`,
  `~/.nuget/packages`, `~/.ivy2`) are cold: the first run fills a cache under lean's home, which is removed at
  exit. The identity is read with `git config --global`, so a `user.name` kept in a file the global config
  includes is carried only as git reads it there. Git works on the repository itself, and a suite can commit
  in a repository of its own.

The home is made once per process under the temp root, named with the process id, and removed at exit; a home
that cannot be removed (a command left a read-only directory in it), or one of a killed process, stays on disk
and does not change the exit code. The next start removes up to 16 such homes whose process is gone from this
pid namespace; one it cannot remove does not count. A process in another pid namespace that shares the same
`TMPDIR` looks gone and can lose its home: give such a process a `TMPDIR` of its own.

A suite that needs a credential — a private package registry, a private git dependency — no longer finds it in
`~/.npmrc`, `~/.pypirc`, `~/.netrc`, `~/.docker` or a credential helper. Point the tool at its file by a
variable (`NPM_CONFIG_USERCONFIG`, `PIP_CONFIG_FILE`, `DOCKER_CONFIG`) or give the credential by one it reads
(`PIP_INDEX_URL`, `UV_INDEX_URL`, `CARGO_REGISTRIES_<NAME>_TOKEN`); those pass through. Or install the
dependencies before the run. A proof review check runs in its own stricter environment (an allow-list, a
throwaway home and `TMPDIR`, no git transport) and takes the toolchain locations and the git resets from this one.

**What it changes in a gate's verdict.** Before this environment, the direct gate's `command` leg ran with an
empty environment and every other seat with the driver's whole one less its knobs. Now:

- the direct `command` leg finds a runner that is only on `PATH` (it was declined as not runnable and now passes
  or fails), and a check that needs `LANG`, `HOME` or `TMPDIR` can pass where it failed;
- per-file, frozen, preflight and format runs and `ci`'s full tier no longer see `PI_ENSEMBLE_*` knobs or the
  real `HOME`; the verify tiers and the oracle repair runs already ran without the knobs and now also run
  without the real `HOME`;
- proof checks gain `PYTHONUSERBASE`, the cache roots and the version-manager roots, so a check that needed
  user site-packages or a warm cache can now run;
- a suite that read a forge token, a credential helper or a file under the real `HOME` (other than the
  toolchain roots) fails or behaves as on a machine without them.

**What it does not stop.** It is a guardrail against a test that uses the login by accident, not a boundary.
A command can still read a file under the account's home by its path (`~/.config/gh/hosts.yml`, `~/.ssh/id_*`;
`ssh` itself reads keys from the account, not `$HOME`), the cargo and gradle credential files under the
cache roots it is pointed at (`credentials.toml`, `gradle.properties`), the session keyring over DBus, and a
Docker socket it can reach. Tokens in variables this list does not name (`NPM_TOKEN`, cloud keys) pass. The
model's own child agents run their shells outside this environment. The compiler canary caches its verdict
by the compiler's identity, not by the environment it ran in. Untrusted repositories belong in a sandbox.

## Who may say that a run merges

`land` asks three sources, in this order (`landGrant`, `extension/src/lean-land-grant.ts`):

1. **The caller.** `work <issue> --merge allowed|never`, or `PI_ENSEMBLE_LEAN_MERGE` for a host that
   cannot pass a flag. No project file is needed. The value is stored on the run record when the run is
   created. A resume with `never` replaces it: the record is written and stderr says so before any step
   runs, and a write that fails stops the run. A resume never raises it: `allowed` given then changes
   nothing. While another process holds the run, the call is
   refused (exit 40) and that run goes on with the word it has: stop it, then resume with `never`. A run
   that had already ended is replayed as it stands.
2. **`.pi/work.json` `autoMerge`** at the run's base. `true` is yes, `false` is no, no key or no file says
   nothing.
3. **The project's prose** in root `AGENTS.md` / `CLAUDE.md` at the run's base, read by the judge `/work`
   uses. It is asked only when 1 and 2 say nothing and such a file exists. A yes needs a quote the driver
   finds in the file; a judge that fails, times out or finds no rule is no permission.

`--merge never` on the run record and `autoMerge: false` at the base win over every yes, and a prose
"forbidden" is a no when it is asked. Prose is not read when 1 or 2 already answered, so `--merge allowed`
is the caller overriding what the prose says. A source that exists and cannot be read refuses; an absent one
is not a refusal. Nothing stated is no merge, and the reason names the option for a new run: this run's PR
is for a person to merge. A new run is one with no run record in the checkout, or whose refused ticket has
changed since. When 1 or 2 granted the merge and a root document stands at the base, the sentence ends
"project prose not consulted". The sentence is on the `land` step, in the trace, on the handback comment and
in the result (`issues[].mergePermission`). Text quoted from the repository is made inert first, and
withheld when the public-text check refuses it.

A permission skips no other check: the review, CI and head rules below still apply, and the
merge-author rule where `.pi/merge-authors` exists at the base (without that file every author passes). **A person
merges any change that touches** root `AGENTS.md` or `CLAUDE.md`, the file in the repository one of them links
to at the base, a protected path (`.github/`, `.pi/`, `CODEOWNERS`, `agents.json`) or a path in
`lean.protectedPaths`, in any case, whatever the permission. The PR stays ready.

**A person also merges a PR whose target branch is not the run's mainline, or not the base it was started
with. One that comes from another repository is refused.** Both facts come from the forge read that gives the
CI verdict and the head; one the forge did not answer refuses. The mainline is `resolveMainline` (`mainline.ts`), the branch the changed paths are
compared with and the one `publish` refuses to push to: `origin/HEAD`, whatever it is called. A fork whose
PRs merge into itself lands as any other repository does; a PR from a fork into its parent does not.
The `/work` driver does not ask either question.

**Why the caller's word is safe to honour.** It comes from whoever starts the process, who already holds the
forge login the merge uses. Nothing in the checkout, the issue or a child can set it:

- only the headless verb reads it, and it removes the variable from its environment before anything starts;
  every model child's environment is built without it, and no prompt carries it;
- while a run lasts, its environment carries `PI_ENSEMBLE_LEAN_RUN`. A `work` run that finds it, or the
  marks of a model child, refuses `--merge allowed` (exit 40);
- a run record that git tracks is the repository's word, so a stored `allowed` in one is refused. A state
  directory outside every repository is not tracked; a git that cannot answer refuses.

This is a rule, not a sandbox: a process with the same user's rights can clear a variable or edit an
untracked record, as it can use the forge login directly. A host that needs a boundary runs lean in its
own container.

## What lets a run land

Before `land` runs, the engine's arrival gate (`landEarned`, `lean/engine-facts.ts`) asks that the run is
not unprepared and that its certificate is clean and `ci` green (`directLandEarned`). A head whose
project roster shows a weakened edited test failing at the base is withheld by the certificate's
`roster-land-rule` and hands back. `land`
itself then merges only when each check below passes, in this order (`extension/src/lean/land.ts`):

1. **A certified head.** `PI_ENSEMBLE_LEAN_DIRECT_LAND=1` must be set and the run direct-only; the head is the one `direct` delivered (`landableHead`). Otherwise nothing lands.
2. **The grant.** `landGrant`, as [above](#who-may-say-that-a-run-merges).
3. **The certificate.** The newest `review` step must be `done`, and its direct certificate (`lean-direct-certificate.ts`) must carry no cause and cover that head (`landReviewRefusal`, `directLandRefusal`). A refusal puts the PR back to draft and hands the run back at exit 10, naming the cause.
4. **The forge evidence and the head pin.** The PR must be open and its merge evidence readable, and the forge must answer `mergeStateStatus` `CLEAN` with no failing, still-running (pending, queued, in progress, waiting) or `skipped`/`neutral` required check. The PR head must equal the certified head, and the merge is pinned to it. A `BLOCKED` PR is never merged, whatever the grant says.
5. **The merge-author gate.** `.pi/merge-authors`, when present, is read at the run's base.
6. **The landing hold** (`landHold`). A change to a root or linked rules file, or to a protected path, and a PR not into the mainline, are held for a person whatever the grant says.
7. **The certificate again**, asked against the head the forge answered, with nothing between that answer and the merge.

Then the squash merge is read back. An unprepared run never reaches `land`: `review` hands it back. A refusal of the grant leaves the PR as it was.

Three things follow:

- **A red `ci` hands back.** There is no rebuild: the run reports the red and stops.
- **Direct landing is off by default.** Without `PI_ENSEMBLE_LEAN_DIRECT_LAND=1` a delivered head is reviewed and handed back as a draft; nothing lands.
- **The classic switches do not reach lean.** `PI_ENSEMBLE_ALLOW_UNREVIEWED_MERGE` is read only by the classic merge guard (`merge-guard*.ts`); the one switch `land` reads is `PI_ENSEMBLE_LEAN_DIRECT_LAND`. `PI_ENSEMBLE_MERGE_AUTHORITY=0` grants nothing here (`lean-land-grant.ts`).

### A PR that waits only for an approval

Where branch protection asks for an approval, GitHub answers `BLOCKED` although every check passed. It
answers the same for a required check that never reported, and such a check has no row in `gh pr checks`. So
over passing rows the driver reads which checks the target branch requires, from classic branch protection
(`GET /repos/{owner}/{repo}/branches/{branch}`) and from rulesets (`…/rules/branches/{branch}`); read access
is enough for both.

- **Every required check is among the passing rows:** `ci` goes on to the full tier, and `land` asks the same
  questions again and leaves the merge to a person, with or without a grant. The run ends at exit 10 with
  `prState: ready` and `awaiting-human-merge`, and the reason says that the forge still asks for something.
- **Anything else stays a red `ci`,** and the reason says which: a required check with no row, a ruleset rule
  that may want a verdict no row shows (a required workflow, code scanning, a deployment, a rule this build
  does not know), or an answer that does not name them. A read that fails is [asked
  again](#a-failed-read-of-github-in-ci) and is never a red.

Checks are matched by name. A classic "require deployments" setting is in neither answer, so a run can also
leave a PR that waits for a deployment to a person. GitLab has no `BLOCKED`: its composed readiness decides
as before.

Pinned by `test-lean-ci-blocked.ts`, `test-lean-blocked-pr-state.ts`, the `test-lean-land-*`, `test-lean-direct-land.ts` and `test-lean-direct-land-switch.ts` smoke tests.

### A failed read of GitHub in `ci`

When `gh` fails to read the PR, its checks or the checks its branch requires, `ci` waits 15 seconds and starts
the poll again, so the head and the checks still come from one moment. It does so for two minutes at most, and
never past the step's own bound or into the handoff allowance of the cycle deadline. A failure that is itself
an answer is not asked again: a refused login, a missing permission, a PR that is not there, a flag this `gh`
does not know. A failed read is never green or red: when the time is over the run hands back, and the reason
says how often it was asked and the last line that `gh` wrote.

`land` reads the same evidence once. Pinned by `test-lean-ci-read-again.ts` and `test-gh-failure.ts`.

## Limits today

- **`review` is a gate, not a grant.** A clean certificate still has to clear `ci`
  and the `land` grant to merge, and a run that never earns the merge leaves the PR
  and a handback.
- **A stale `origin/HEAD` refuses the landing.** `land` compares the PR's target
  branch with the mainline that name gives. After the default branch was renamed or
  changed on the forge, run `git remote set-head origin --auto`.
- **`publish` does not choose the PR's target branch.** The forge opens it against its
  default branch. Where `origin/HEAD` names another branch, a person merges the PR.
- **A linked rules file is followed one step.** A link behind the linked file, or a
  linked directory on the way to it, is not followed.
- **The permission is read at the run's base.** An `autoMerge: false` committed
  after the run started is not seen by that run.
- **The old `/work` driver is a separate program.** `extension/src/work-driver.ts`
  with state at `.pi/work-state/<issue>.json`; lean is
  `extension/src/lean/` with state at `.pi/lean-state/<issue>.json`. Neither
  reads the other, and lean has no grouping, no explore and no plan step. Its merge-author gate is the shared one, read from `.pi/merge-authors` at the run's base.
