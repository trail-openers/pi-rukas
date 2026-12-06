# pi-rukas troubleshooting

Symptoms → causes → fixes. Most issues here come from running an older sandbox image; the first move on anything weird is usually `./install.sh` from the pi-rukas repo to rebuild + refresh.

## Verify commands and the driver's environment

### Handoff or grouping smoke tests fail only inside `/work` cycles

**Symptom:** under `/work` (or a headless runner), a cycle parks as `change` with the verify output naming 10–20 unrelated smoke tests (`test-handoff-*`, `test-work-driver-grouping`, `test-spawn-semaphore`, ...). The same tests pass when you run them by hand on the same commit.

**Cause:** the driver runs the project's verify, smoke and verify-full commands with its own environment. The driver's `PI_ENSEMBLE_*` knobs (for example `PI_ENSEMBLE_HANDOFF_CHANNEL`, `PI_ENSEMBLE_PARALLEL_WORK`) leaked into the project's tests, which behaved as if they were configured. Those knobs configure the driver, not the project's tests.

**Fix:** the shell-form executor scrubs the driver's own knobs (every name in the headless inventory, `extension/src/headless/inputs.ts`) from the child environment (`shellExecp` in `extension/src/work-driver-verify-shell.ts`, over `verifyChildEnv` in `extension/src/work-driver-verify-cmd.ts`). Each dropped name is traced once per process (names only, never values). The verify loop's own knobs (`PI_ENSEMBLE_VERIFY_TEST_JOBS`, `PI_ENSEMBLE_VERIFY_TEST_TIMEOUT_S`, `PI_ENSEMBLE_SMOKE_HOST_GIT`) are not in the inventory and pass through, because the shell loop reads them inside the child. `extension/smoke-tests/test-verify-child-env.ts` fails if a site stops routing through the helper. If a project test genuinely needs a driver knob, have the test set it itself.

**The scrub is not only in the shell executor (#1642).** The executor-level scrub covers a command that reaches `shellExecp` with no `env` of its own; it does not cover a seam that builds the child env by hand or passes none and lets the child inherit the parent. The commit-pr / integration tier (`work-driver-integrate-verify.ts` and its flake re-run, which build `{ ...process.env }` for the #1404 report channel), the ci verify-full tier (`work-driver-verify-full.ts`, `work-driver-ci-verify.ts`), the per-worktree and smoke tiers, the consolidated develop probe, and the baseline probes each pass `verifyChildEnv()` themselves, so a headless runner's knobs cannot reach the suite at any of those gates; `test-verify-child-env-paths.ts` drives each one with `PI_ENSEMBLE_HANDOFF_CHANNEL` set in the driver's own environment and asserts the child never sees it. The one deliberate exception: a verify probe's own `git worktree` calls keep `PI_ENSEMBLE_HANDOFF_CHANNEL` (`verifyChildEnv`'s `keep`) — they are the driver's calls, and scrubbing them would silently move a host-channel cycle's handoff into the forge for the length of one probe.

## Lean runs

### Symptom: a lean run's verify reason says `frozen tests timed out (the head's code may hang)`

**Symptom:** a lean run comes back from `verify` red with a reason that opens
`frozen tests timed out (the head's code may hang): tests/AC1-….test.sh`, and the next
build round's "Why this round exists" repeats that sentence. The frozen test passed the
whole specify and build steps and only misbehaves at the gate.

**Cause:** the head's own code makes a frozen acceptance test never return — most often
something the change added that spins on the input that test feeds it. The test itself is
not broken: a file enters the frozen contract only after a runner proved it red against
the base inside the time bound, so it has already been seen failing and finishing. The
code under build is the only new thing at verify, which is why this is graded as a verdict
that routes a build round rather than a machine fault. The wording leads the reason
because the line is clipped on its way into the builder's prompt and the hang hint is the
part that must survive.

**Fix:** read the hang as a defect in the change, not in the test or the harness.
Reproduce it in the run's worktree with the project's own runner (`verify.test` with
`{file}` replaced by the named path) and look for a loop, a lock, or a wait the change
introduced on that test's input. Two things this is **not**: a runner that could not
start at all, or a `verify.test` template that names nothing to run — those still end
the run as `handler error at verify: the frozen test … could not be judged: the runner
could not be started` / `runner template has nothing to run`, and the thing to fix is
the project's `verify.test` configuration in `.pi/work.json`. Nor is it a slow suite — and
there is no bound to raise: the per-file limit is a constant, so a test that legitimately
needs more of it has to be made faster or split. Nor is it a test that printed too much:
a flood of output hands the run back as `the frozen test … could not be judged: the
runner's output passed the executor's bound`, and is not graded red — the executor's
output kill is a different shape from its clock kill, and only the clock kill is a hang.
One hang is also all the gate will wait for: the wall clock is per file and the files run
serially, so after the first kill the remaining frozen files are **not** run and the reason
closes `— N other frozen file(s) not run`. That is a cost bound, not a verdict about those
files — a contract where every file hangs would otherwise pay the full bound once per file,
and the reason says the same thing about all of them either way.

### Symptom: a lean run hands back with `review fix produced no change`

**Symptom:** a lean run reaches `review`, pays for its fixer, and hands back at exit 10 with
`review fix produced no change: the fix wave left the branch at <sha12> — it fixed nothing, and
re-reviewing an identical commit is a pass the run should not be given`. The gates had real findings,
the fixer ran, and the branch never moved.

**Cause:** the wave bought exactly one fixer, and it came back having changed nothing the step can
prove. The step's predicate reads two heads out of git — the commit the gates reviewed and the one the
wave left — and an unchanged head is never a pass: re-reviewing a commit identical to the one a gate
just read would certify a head nobody looked at twice. What kind of nothing it was is told by the rest
of the line, and the two arms need opposite responses:

- **plain cause, nothing appended** — the fixer ended its turn normally with no edit and no commit. It
  read everything and answered nothing, or declined every finding. Read its transcript under
  `~/.pi/agent/ensemble-runs/<date>/` before deciding anything: a fixer that declined findings as
  contradicting the issue is a spec problem, not a model problem.
- **`— the fixer's last turn was cut off at the output-token limit (<n> tokens) before any edit, and
  one continuation changed nothing`** — the child hit its provider's output cap on the turn that was
  going to make the edits. The step already gave it one more turn in the same session, in the same
  tree, and the head still did not move. The token count is the child's own recorded output, so the
  line distinguishes a provider cap from an early stop.

**Fix:** for the truncation arm, the model's output ceiling is the thing at its limit, and this harness
never raises it — that ceiling belongs to the model and its provider configuration, and neither
`budgets.review` nor `PI_ENSEMBLE_LENS_FIX_BOUND_MS` has any effect on it. The useful move is to make
the wave smaller: a single fixer handed a dozen findings is the shape that runs out, so narrow the
issue's scope, or re-run — the finding list is the same and a second attempt is not guaranteed to
truncate in the same place. To take the continuation out altogether (returning every arm to the
behaviour before it, cause line included), set `PI_ENSEMBLE_LEAN_FIXER_TRUNCATION_REASK=0`; the cost
row still records each child's stop reason either way, so the record keeps showing a cut child. For the
plain arm, the handoff names the findings that bought the wave — if a finding is genuinely unfixable
inside the issue's scope, that is an issue-body correction (`gh issue edit <n> --body-file`), and the
run is restarted rather than resumed.

### Symptom: a lean run ends `build` as `exhausted: the developer produced no change` after a full-priced child

**Symptom:** a lean run pays for a whole `build` child — minutes of wall clock, tens of thousands of
output tokens — and the step ends `exhausted: the developer produced no change`, with nothing
committed and no blocked report filed. The transcript for that child (`~/.pi/agent/ensemble-runs/
<date>/`) ends in the middle of a sentence, or after one short paragraph, and contains no tool call.

**Cause:** the child spent its turn reasoning and never acted. Two shapes reach this verdict: its last
recorded turn hit the provider's output-token limit (`stopReason: "length"`) before it emitted a tool
call, or it answered one clean turn with no tool call at all, so the change fold had nothing to commit.
Neither is the no-work retry's to catch — that arm needs a child that DIED, and a child cut at its
output cap reports success. The step's own re-ask recognises both: it gives that session one more turn,
in the same tree behind the same fence, through the same seam the review fixer uses. So a reason that
carries **`— its last turn hit the output-token limit (<n> tokens) before any tool call, and one
continuation changed nothing`** says the ask was spent and the model still produced nothing.

**Fix:** the output ceiling is the model's and its provider configuration's, and this harness never
raises it — no `budgets.build` row and no bound has any effect on it. The clause's token count is the
child's own recorded output, which is what distinguishes a provider cap from an early stop; a bare
reason with no clause means the child answered one turn and declined to edit, and its transcript says
whether it read the issue at all (a builder that read the issue and refused every acceptance criterion
files `report_blocked` instead, so a silent decline usually means it never got that far — check the
issue body). Narrowing the issue's scope is the useful move: a builder handed a whole feature in one
turn is the shape that runs out of output. To take the re-ask out — every arm back to the bytes this
build wrote before it existed, reason included — set `PI_ENSEMBLE_LEAN_BUILD_REASK=0`; each cost row
still records its own final stop reason either way, so the step record keeps showing a cut child.

### Symptom: a re-ask or continuation records `no-answer` with 0 turns and a ~14-second `ms`

**Symptom:** an adversarial round's record carries `verdictFromReask: false` with
`reaskFailure: "no-answer"`, or a lean build/review-fix wave's continuation cost row carries
`ok: false` and 0 turns. The parent's trace names the reason ("got no answer") but says nothing
about the child itself, the child's
`ms` is roughly one Pi startup, and its usage is all zeroes — so it reads like a provider that
answered nothing rather than a child that was never asked.

**Cause:** the one-shot rpc children (the verdict re-ask, the explore reply re-ask, a developer
session continuation) each wrote their single `prompt` command and closed the child's stdin on the
same tick, on the belief that closing stdin is the rpc protocol's "no more commands". Pi's rpc mode
does not work that way: it starts a `prompt` with `void session.prompt(...)` and returns at once, and
its `process.stdin.on("end", …)` handler runs its shutdown path — dispose, then exit — without waiting
for the in-flight prompt. The child therefore died before its first model turn, and its stderr was
discarded, which is why nothing in the record named the cause.

**Fix:** keep the switch as it is — this was a harness fault, not a provider one. All three children
now go through one protocol module (`rpc-oneshot-child.ts`) that holds stdin open and ends it on the
first `agent_end` the child prints, with each child's existing bound still the backstop for one that
never answers. When a failure row still appears, it now carries the child's own diagnosis beside its
`reason`: `stderrTail` (the child's last stderr, bounded and secret-redacted) and `exit` (the code or
signal the child reported, absent for a child the bound killed, which reported nothing). All three
callers print that diagnosis on their own trace line — the verdict re-ask's
`adversarial: verdict re-ask got no answer (<reason> exit=… stderr=…) for <transcript>`, the explore
re-ask's `work-driver-explore-reask: the ask got no answer (<reason> exit=… stderr=…) for
<transcript>`, and the continuation's bound/no-answer line — because it is the consumer's line an
operator greps, and a field no consumer prints is a field nobody reads. That tail is
the thing to read — a `FATAL provider … 503` there is a provider question, and a tail naming a
session file is a dispatch that resumed nothing.

### Symptom: a re-ask or continuation runs its FULL bound and keeps no stdout at all

**Symptom:** one of the one-shot children — the verdict re-ask, the explore reply re-ask, a
developer session continuation — consumes its whole bound (minutes, not the ~14 seconds a child
that never got its turn costs), then reports `reason: "timeout"` with 0 bytes of stdout kept. The
child had already answered: its final `agent_end` is in the stream, and nothing read it.

**Cause:** the shared one-shot protocol module bounds the stdout it accumulates
(`rpc-oneshot-child.ts`, a 4 MiB cap — a chatty resumed session held whole is the parent's OOM).
Past that cap the pump used to drop what it had kept and return before scanning the chunk, so it
stopped seeing lines entirely: the final `agent_end` never closed stdin, the child stayed open on
the belief its parent would end it, and the caller's bound was the only thing left to end it. Each
tool result of a resumed session is replayed in several rpc events, so a continuation passes the cap
after roughly a quarter of its own unique tool output — which is why it hit the continuation path
most often.

**Fix:** the pump now drains and scans past the cap and retains a bounded TAIL of the newest bytes
(1 MiB, `ONE_SHOT_STDOUT_TAIL_BYTES`), so the `agent_end` that ends an answered child is read
whatever came before it, and the caller's reader still finds the reply. Below the cap nothing is
given up: the whole stream is retained there, up to 4 MiB, and only past the cap are the retained
bytes bounded to about 1 MiB (eviction is whole-chunk, so the kept bytes may run over that bound by
up to one chunk). With `PI_ENSEMBLE_DEBUG=1`
the parent logs `rpc-oneshot-child: the child's stdout passed its cap; a bounded tail of its newest
bytes is retained` once per child — that line beside a full-length bound is this arm. A child that
overflows the cap and never prints a final `agent_end` is still ended by the bound and still reports
`timeout` with no exit status, which is the row that keeps the drain from becoming an unbounded read.
Two cases remain unreadable by design, both at the 1 MiB `ONE_SHOT_STDOUT_TAIL_BYTES` bound: a final
`agent_end` line longer than the retained tail is cut mid-object, and a final `agent_end` line glued
behind a newline-free run longer than the bound has its start clipped out of the line buffer before
its newline ever arrives. The first reads as `no-answer` — the readers skip lines they cannot parse —
and the second runs to the caller's bound, since the pump never sees the line that would close stdin
(the answer may still be in the retained tail for the caller's reader). The bound is sized so a
realistic final line fits inside it.

### Symptom: a lean run hands back with `frozen contract defective: <cmd> fails on frozen file <path>`

**Symptom:** a lean run's `verify` step ends it as `handler error at verify: frozen
contract defective: <cmd> fails on frozen file tests/AC1-….test.sh`, and no build
round was billed. Or, earlier in the run, a `specify`/`challenge` reason carries
`dropped 1 — verify.freezeCheck tests/….test.sh: fails verify.freezeCheck <cmd>`
and that file is missing from the frozen contract.

**Cause:** the project configured `verify.freezeCheck` — a check over test-file
*content*, like a style lint or a forbidden-spelling grep — and the named file
does not satisfy it. The check is not the bug. A frozen file is untouchable by
contract: `build` may not edit one, so a run whose contract carries a file the
project's own gate refuses has no round left that could make that gate green. The
gate says so rather than spending the builders. At the freeze the same rule drops
the candidate before it is ever committed, so the usual case never reaches `verify`.

**Fix:** make the named test satisfy the project's check and let the run rewrite
it — a file that has already been frozen cannot be repaired by that run, so the
run is over and the next one gets the corrected contract. Two things this is
**not**: it is not the tier the tier named (that red was real, and only a check
whose own output names one of *this run's* frozen paths attributes the failure to
the contract), and it is not a check that misfired — a freeze check red at the
base, or one that could not be run at all, blocks nothing and is only disclosed in
the step's reason. If the check itself is wrong for test files, that is a
`.pi/work.json` change: `verify.freezeCheck` is optional and absent means nothing
runs.

### Symptom: a lean run hands back with `could not prepare the worktree …` / `is not a worktree of this repository`

**Symptom:** a lean run ends as `handler error at specify: could not prepare the worktree
<repoRoot>/.worktrees/lean-<issue>: the directory … is not a worktree of this repository at
<branch> or <base sha> — refusing to reset a tree this step does not own (its HEAD is <sha>,
expected <base sha>)`, and the run exits 10 with no tests frozen. The step touched nothing: the
refusal happens before a single `reset --hard`.

**Cause:** the ownership gate that stands in front of every reset a lean step makes. A directory at
the `.worktrees/lean-<issue>` path is not the step's to `reset --hard` and `clean -fdx`, so it is
first proven to belong to this run: registered in `git worktree list` of the repository, sitting on
the run's branch, and at a commit the step may discard. `specify` discards by resetting the tree to
the run's base, so a tree still on the run's branch whose HEAD merely DESCENDS from the base is its
own to reset — that extra commit is normally its own previous attempt's child, which committed a
test file in its assigned worktree (policy allows a child to commit) before that attempt ended
retryable and the step came back to prepare the tree a second time. The gate reads HEAD before the
reset that would restore it, so a HEAD the reset would have removed read as somebody else's tree.

**Fix:** nothing to do by hand — this hand-back is the harness refusing to destroy a tree it cannot
prove it owns. What the gate enforces is exactly this: the tree is registered in `git worktree list`
of the repository, AND either it sits at the commit the step is allowed to discard, or — with the
ahead-of-base tolerance `specify` uses when it resets the tree itself next — it is on the run's branch
and that branch descends from the base. The second arm is the one that insists on the branch: the
reset is about to move commits, and a HEAD that names no branch (detached, or a `symbolic-ref` that
would not answer) cannot be shown to belong to this run, so it is refused. A tree sitting exactly AT
the base is the exception, detached included, because that is where the step's own reset leaves its
trees. What to check if a run still hands back here: whether the worktree is really registered
(`git worktree list` names it), whether it is on the run's branch rather than detached or on a branch
another tool made, and whether its HEAD is a descendant of the run's base sha
(`git merge-base --is-ancestor <base sha> HEAD` in that tree — it must exit 0). A tree that fails any
of those is left exactly as found, deliberately: the alternative is a `reset --hard` in somebody
else's work. Where a foreign directory really does sit at that path, move it out from under
`.worktrees/` and re-run.

### Symptom: a lean run hands back with `criterion <id> has no red test`

**Symptom:** a lean run ends `handed-back` at exit 10 with `failure.kind: "red-test-gap"`, and its
handback comment lists `criterion <id> has no red test`, the dropped files with their reasons
(typically `exited 0 on base`), and the line *a test that passes on the base may also mean the
criterion already holds there*.

**Cause:** `specify`'s own adversary could not prove that criterion red against the base after its
attempts. That is the run failing to write a falsifiable test, not the spec being refused, so it hands
back rather than declining the issue at exit 11. A spec that fails readiness is still refused at exit
11 before any child is dispatched; a project with no `verify.test` never reaches `specify`, since
`ready` refuses it as a setup fault (exit 10, `failure.kind: "setup"`).

**Fix:** read the dropped-file reasons. A test that exited 0 on the base either asserts too little or
describes behaviour the base already has; if the criterion already holds, the issue is done or its
criterion needs restating; otherwise remove the finished run's `.pi/lean-state/<issue>.json` (a
finished record answers a second run with its stamped result) and re-run. The gap has no lever: it
hands back, and a `no-red-test` decline at exit 11 means the spec itself failed readiness.

### Symptom: a red-test-gap handback names a criterion that was meant to keep holding

**Symptom:** a `red-test-gap` handback lists a criterion whose test the child wrote as a guard for
existing behaviour, and the comment carries the line *a test that passes on the base may also mean the
criterion already holds there*, beside the newer *if this criterion must keep holding, declare it as
preserved when submitting*.

**Cause:** the child wrote a good red test for every other criterion and a green guard for that one, and
did not declare it. A preservation criterion states behaviour the base already has, so its file cannot be
red there; before the declaration existed that was simply the gap and the cycle ended. A declared row whose
file the step's red proof could not classify is still the gap: the proof's green verdict is the step's only
evidence that the base already passes the file, and a verdict that observed nothing freezes nothing.

**Fix:** re-run with a child that passes `preserves: true` on that criterion's `submit_tests` call (the
specify prompt names the field, so a current child can state it itself). The declared file is frozen as a
must-pass file and `verify` runs it at head, so it is a real check rather than a waived one. What the run
still refuses: a criterion with no file, a file that cannot fail, a declared file the proof could not
classify, and a spec whose every criterion is preserved. A preserved test that asserts nothing looks exactly
like a genuine guard at specify - the mitigations are that it must stay green at head and that the ids of the
files that really froze are named in the handback comment and the PR body. `PI_ENSEMBLE_LEAN_SPECIFY_PRESERVES=0` restores the release where the field did not exist.

### Symptom: a lean run hands back with `frozen tests cannot all pass together`

**Symptom:** a `build` handback names `frozen tests cannot all pass together: <path> — <reason>`, and its
step record carries `blockedBy` with that path and `blockedEvidence` holding the command the driver ran and
what the runner printed.

**Cause:** the builder claimed a frozen acceptance test contradicts the contract, and the driver re-ran the
named file on the builder's tree and watched it come back red. That is a proven claim, not the child's word:
the run spends its ONE repair round on it (`PI_ENSEMBLE_LEAN_ORACLE_REPAIR`), handing the named file back to
the adversary that wrote it in a tree reset to the commit the red was judged at, blind to the builder's diff
and prose. What comes back is judged mechanically — a named file only, never the frozen bytes, and RED under
the project's own runner in a real checkout of the run's base on a case the original never printed — so a
replacement that merely drops the failing assertion is refused.

**Fix:** read which of the two happened. `the repair round was refused: …` names the judge's reason and means
the oracle still stands; re-run the issue and, if the same refusal repeats, restate the criterion, because a
replacement nobody could make red at base is usually a criterion the base already satisfies. A run that was
repaired and still cannot meet the contract hands back as a draft with the repaired file and whether it passes
at head — that needs implementation work, not an oracle fix. `PI_ENSEMBLE_LEAN_ORACLE_REPAIR=0` takes the
round out entirely and restores the immediate handback. Source: `extension/src/lean/repair.ts` (the step),
`extension/src/oracle-repair-judge.ts` (the gate), and
`extension/smoke-tests/test-lean-build-blocked-repair.ts` with `test-lean-oracle-repair-base-tree.ts` (the pins).

### Symptom: the build quit after a red frozen test and no repair round ran

**Symptom:** a `build` step ends with no change and no claim, the handback names a red it got from `verify` or
from the child's exhausted run, and the step log holds no `blocked` outcome and no `repair` step at all.

**Cause:** the child found a frozen test it could not satisfy and had nothing to do with it. A claim is the
only door into the repair round, and the release before this knob invited only one claim shape - the frozen
tests cannot all pass together - so a builder handed a single wrong test quit instead of reporting it.
`PI_ENSEMBLE_LEAN_BLOCKED_SINGLE_CLAIM=1` (the default) widens the invitation to the second shape: the
builder may also report ONE frozen test that cannot pass for a reason the problem statement contradicts.
What it does NOT change is the proof. The driver still re-runs the named file with the project's own
`verify.test`, honours the claim only on a red it watched at the builder's head with bytes still matching the
freeze, and never classifies the child's reason. So a run whose builder quit without the claim still routes
exactly as it did, and a claim filed for a test that passes at the head is still refused. If the invitation is
off (`0`) this symptom is expected: the second shape is not offered, and the prompt, the tool description and
the step record are the bytes of the release that named only the conflict shape.

**Fix:** confirm the switch is not at `0`, then read the trace line the refusal prints, in the form
`lean build #<issue>: blocked report ignored (claimed <path>) — <why>` (the whole line is built by
`blockedClaimKey` in `extension/src/oracle-repair-prove.ts` and emitted by `lean/build-blocked.ts`):
`every named frozen test passed` means the test is right and the implementation is not, and the entry to
write is an implementation round, not an oracle claim. Source:
`extension/src/blocked-claim-invitation.ts` (the invitation of both arms),
`extension/src/oracle-repair-prove.ts` (the executed proof), and
`extension/smoke-tests/test-lean-blocked-single-claim.ts` with
`test-lean-blocked-single-claim-off-arm.ts` (the pins).

### Symptom: a lean step says `the child never submitted a test` although its files are in the tree

**Symptom:** a `specify` (or `challenge`) handback names `the child never submitted a test`, yet the
run's worktree holds the red test files the child plainly wrote — and the step went on to dispatch a
second author, whose attempt starts from a reset tree.

**Cause:** the child declared its files from inside a codemode script. Pi records a call a tool made
to another tool on the *parent* call's own tool result as `nestedCalls`, not as an assistant tool
block, and a release before #2618 read submissions only from the child's own blocks. So every
submission the script made went unread, and the step's silence rule — no row, no unreadable call,
nothing dropped — fired exactly as designed on evidence it never saw.

**Fix:** upgrade. The transport now credits the nested `submit_tests` and `report_blocked` calls, so
the same child is credited on its first attempt. A host that cannot upgrade sets
`PI_ENSEMBLE_CHILD_CODEMODE=0`, which takes codemode out of every child and leaves the direct channel
as the only one — at the cost of the codemode tool itself. Source:
`extension/src/spawn-collapse-events.ts` (the nested read), `extension/smoke-tests/test-spawn-collapse-nested-calls.ts`
and `test-lean-nested-submit-steps.ts` (the pin).

### Symptom: a lean run hands back with `the test runner could not run a test file: <command>`

**Symptom:** a lean run ends as an infrastructure hand-back (exit 10) whose message is
`the test runner could not run a test file: <the rendered verify.test command> — <the runner's first
lines>`, with no adversary dispatched and no test frozen. The sibling shape of the same hand-back is
`the worktree's submodules could not be initialised in <worktree>: git submodule update --init
--recursive — …`. Both are exit **10** and both are unconditional: the probe and the reset's submodule
pass shipped on, and the lever that could take them out was retired with #2657, so a run cannot be
moved back onto the red proof's gap.

**Cause:** the step asked the project's own runner one question before paying an adversary — *can you
run a test file at all?* — and the runner could not. It is handed an EMPTY test file (removed again on
every path; hidden and at the worktree root or just outside the configured `verify.testDir`, except for
a Python project — whose `verify.testGlob` names `.py` files — where it is a visible, dot-free
`_lean_runner_probe.py` inside `verify.testDir`, because a runner that has to import the file cannot
import one whose name starts with a dot), and the answer is read from one exit status: **0 or 5 is
healthy**, anything else is not — with one exception, below. So this hand-back is what a runner that
dies *before* collection looks like from the outside: a `pytest` that exits 4 on an import error, a
suite that needs an environment variable the run's environment does not carry, an empty directory where
a git submodule should have been populated, or a runner that could not be started at all.

**The shape this hand-back used to produce falsely: every pytest repo.** The probe was first written
as a hidden dotfile, and pytest's default prepend import mode cannot import a module whose name starts
with a dot — so an EMPTY hidden `.py` exits 2 and the path pytest cannot even match exits 4, neither of
which is a healthy answer. A healthy pytest bench therefore handed back at `specify` with this message,
and the reason was the probe's own name rather than anything about the project's toolchain. Fixed in
`extension/src/lean/specify-preflight.ts`: a `.py` glob is probed with a visible `_lean_runner_probe.py`
inside `verify.testDir` (checked against the project's own `testGlob` so the runner can never collect
the probe as one of its tests), and an exit 4 there is read as *the runner rejected the probe file* —
recorded on the step's reason and the run goes on to the adversary, since the bench answered and this
step's filename is what did not. **On an older release the workaround was
`PI_ENSEMBLE_LEAN_RUNNER_PREFLIGHT=0`**, which ran no probe at all; #2657 retired it, so on the
shipped build the probe is unconditional and the runner itself has to be made able to run a test file.
`PI_ENSEMBLE_LEAN_PREFLIGHT_PROBE_CONTAIN=0` restores only the probe parent's containment check; the
Python probe's name and its exit-4 reading have no lever — they are the behaviour. Before this check existed, none of those printed anything naming the file, so the red
proof graded the run "unclear", `specify` declined with `criterion ACn has no red test`, and the issue
was refused for an environment nothing had tested. The preflight costs one runner invocation —
bounded at 120 s — and no model call, and it never guesses at a runner's flavour: no per-runner
exception table, no `pytest`-specific case.

**Fix:** read the command and the excerpt in the hand-back — they are the runner's own words, run in
the run's own worktree. The usual four:

- **A submodule directory that is empty.** The step populates submodules after every reset it makes
  (a `clean -fdx` de-populates them, which is why the population is on the reset path and not only
  the create path), and by default it takes them from the SUPERPROJECT — its module store under
  `.git/modules/<path>`, else its populated checkout — so an offline host, a dead remote or a
  URL nothing can reach is no longer a reason a run hands back: the bytes come from the tree the
  base commit's own verify ran against. There is no arm on which the step hands a recorded URL to
  git: a hand-back naming the submodule means git was ASKED to populate it and refused, so read the
  command and the excerpt it quotes rather than debugging a remote the step never contacted. When the
  superproject simply never held that submodule there is nothing left to fix: the run proceeds and
  the path is disclosed — named in the step's reason, the hand-back's message and the run record —
  because the base commit's verify ran without it too. What that disclosure does NOT say is
  worth as much as what it does: it reports the SUPERPROJECT's state (neither a module store nor a
  populated checkout for these paths), not that the bytes exist nowhere on the host or that the base
  commit was never populated — the step measures one tree and says only what it saw there. It also
  distinguishes "nothing there" from "could not tell": a submodule-state read that died is disclosed
  as its own failure rather than as the clean answer an empty one would be, so a reason naming a
  path is a measured absence and a reason saying the state could not be read is an outage. Neither
  is a remote problem, and neither is a run that was tested against a submodule it should have had.
- **A missing environment variable the suite needs.** The probe runs in the run's own
  ambient environment — the same environment the red proof runs the frozen tests in —
  so a variable the suite requires is missing here exactly as it will be at prove time.
  Export it for the run, or give the project a tier that does not need it.
- **A runner that reports "no tests" as an error.** Exit 5 (pytest's `collected 0 items`)
  is accepted; a runner that exits 4 for an empty file is refused, correctly, because the
  same exit is what a collection failure produces and the step cannot tell them apart —
  and being wrong in that direction costs a hand-back rather than a frozen contract
  nobody ran. Give the probe-shaped file what the runner wants (a collectable test in the
  configured folder is the project's own convention).
- **A runner that is not runnable at all** — wrong path, not executable, dependencies
  never linked. The hand-back quotes what the runner reported (`exited <n> …`, or the
  runner's own first lines), which is the toolchain question `verify.fast` was never asked
  when the project has no fast tier: a configured `verify.fast` runs FIRST, and a base
  that fails it hands back before the probe is ever attempted.

A missing `verify.test` is NOT this hand-back: `ready` refuses it first, as a setup fault
([`failure.kind: "setup"`](#symptom-work-lean-hands-back-at-once-with-failurekind-setup)).
Note also that the probe is not the only place this step can hand back on the environment: a base
whose submodules cannot be populated fails earlier, in the worktree preparation that runs
before it. Both gates are always on — every lean reset asks git to populate the submodules its
own `clean -fdx` de-populated (specify's, `build`'s fold, and the review fix round's), and every
`specify` pays the probe. The run is seeded from the superproject, so an un-populated submodule is
a DISCLOSURE naming the path, not a hand-back. A runner that dies on
the probe-shaped file is graded by the red proof alone.

### Symptom: a derived lean run stops on `criterion ACn has no red test; … exited 0 on base` for a "still passes" line

**Cause:** the derived contract made a ticket line that only asks existing checks to keep passing
("the existing checks and the build still pass") into a criterion of its own. Such a line is green
on the base, so no red test for it can exist, and `specify` ends the run on that gap (a handback at
exit 10).

**Fix (shipped):** derive sets such lines aside as regression guards, which the run's full verify
tier enforces at `ci` — so the project needs a full tier (`verify.full` or `.pi/verify-cmd`). A wording the guard rule does not recognise
can still become a criterion; rewrite the line as "the existing … still pass", or add a `pi-spec v1`
block by hand (or with `/plan`).

### Symptom: a lean run stops at `ready` with `could not read the issue: approved spec …`, or a `work` cycle halts `step-failed:explore` with `approved spec …`

**Cause:** the issue's `manifest.json` names an approved spec, and the entry does not match
the files beside it: a size other than `bytes`, bytes that do not hash to `sha256`, a symbolic
link, a `file` that is not a plain name, a `block` other than `1`, or an `approved.json` whose
`number` is another issue. The tail of the message names which.

**Fix:** the host rewrites the directory so the files are the ones it approved. pi-rukas
never falls back to the bare issue body, because building against bytes that are not the
approved spec is the larger mistake. See [Approved spec for hosts](headless.md#approved-spec-for-hosts).

### Symptom: a `work` cycle halts `step-failed:commit-pr` with `approved spec block: …`

**Cause:** the PR body does not end in a readable `tehas:spec v1` block and the driver could
not repair it: a GitLab PR whose body the driver did not create (it has no GitLab body edit),
a body the public-text check refused, or a PR it could not read. A manifest that stopped
verifying since explore halts the same way with `approved spec …`, and one whose spec was
replaced since explore with `approved spec is not the one explore read`.

**Fix:** correct the body or the manifest named in the evidence and rerun the cycle (a replaced
spec needs a fresh cycle, since the work was built against the old one); the block it writes carries the manifest's sha256 and is never recomputed.

### Symptom: a lean run hands back with `the base commit … could not be checked out for the baseline probe: … could not create leading directories … Permission denied`

**Cause:** before 0.15.4, verify's base probes (the baseline tier probe, the roster's base suite and
the freeze check) checked the base out BESIDE the repository, in its parent directory. A sandboxed
cycle that mounts only the repository writable cannot create anything there.

**Fix:** upgrade to 0.15.4 or later. The probe trees now live under the repository, at
`.worktrees/lean-<issue>-<kind>-base`, beside lean's own trees.

### Symptom: a lean run hands back with `baseline red: tier <name> is red at the base commit`

**Cause:** the project's own verify tier fails on the run's head AND on its base commit, and
the two runs did not print the same failures. A tier red at HEAD re-runs once, and a still-red
tier is re-run at the base in a throwaway checkout. There is ONE rule for excusing that red: take EVERY
line each run printed — the ones the shared failure-line classifier reads and the ones it cannot
alike — trim it, strip that run's own tree root from the front of its path, and the tier is graded
green — with its failures recorded as `preexistingFailures` and disclosed in the PR body — only when
EVERY head line is a line the base printed, verbatim. Nothing is folded, normalised or discounted
beyond that, and no shape of line is exempt: two runs of one check print the same line, two checks
print two lines, and a line nothing read is a defect nothing excused: the whole failure line is the
unit of comparison, never a token read out of it. Any runner the classifier reads is excusable — pytest
`FAILED path::name`, TAP/bats `not ok`, go `--- FAIL:`, a script tally, a `FAIL` header, the
driver's own diagnostic dialect.

Besides the rule itself, these refuse: any line past the classifier's own scan window on either
side (a line no judge read whole is not evidence); a re-run or base run that observed nothing (a
kill, a buffer overflow, an un-startable command); a base run whose red is the shape of a checkout
whose dependencies were never linked (the probe's provisioning, not the commit's); a probe tree
that resolves to the run's own tree; and a stream whose recognised set is empty on either side.

What hands back, and is the accepted cost of one rule rather than a defect:

- **A PR that adds passing tests to a suite already red at base.** Its runner summary
  (`===== 1 failed, 5 passed =====` where the base printed `… 3 passed`) is a line the base never
  printed, so the tier's red stands.
- **Renumbered TAP/bats output, or any timing or duration line that moved.** `not ok 3 - x` is not
  the line the base printed as `not ok 1 - x` — a runner numbers checks by the order they ran, so the
  index is part of the line — and a `(0.31s)` that changed by a hundredth is a different line too.
- **A line the classifier cannot read, printed only at head** — a bare `killed`, a bare
  `Exit code: 1`, a jest `●` block, a `# not ok 9` TAP comment, a zero-width character inside a
  name. Each is text the head printed and the base did not, so the red stands; the base's own copy of
  the identical bytes settles it. The one exception is the executor's `Command failed: <cmd>` echo,
  discounted only when it is the head's lone extra line AND quotes the very command both runs ran.
- **A `$`-traced command line or a renumbered check** the base never printed.
- **`ci`'s extra base probe.** A red full tier is judged on `ci`'s OWN probe of the base commit, so
  a run whose verify already excused the same tier pays one more full-tier run rather than reusing
  verify's record.

Every one of these is a hand-back, never a green — the rule fails only in the safe direction.

**Fix:** the run's verify reason names the tier and the hand-back; the head's capped failure lines,
the base commit and the true total are on the verify/ci step's record in the step log
(`preexistingFailures`), which is what the PR body's `## Pre-existing test failures` section renders.
A head-only line is the run's own regression and belongs in a build round. If you believe the two
runs really did fail identically, compare them by hand: the tier's command, run in the run's
worktree and again in a throwaway checkout of the base sha, and diff every line either run printed.
Anything you can only make match by ignoring part of a line is a genuine difference the rule is
right to refuse. A tier that prints no recognised failure line cannot be excused at all — give the
gate a runner that prints one failing-test line per test (`pytest -v`, `go test -v`, `prove`, a bats
run). A base red shaped like a missing dependency tree means the dependency install is not
reproducible from a bare checkout; make it so, or configure a tier that does not need the tree.
A run whose every failure line the base also printed does NOT hand back: it is graded green, the
failures are recorded, and the PR body's section carries the line `publish` renders for them —
"Failing on the base commit too; not introduced by this change." — naming the tier, its command, the
base commit, the capped failure lines and the true total.

## Platform support

### `./install.sh` fails on Windows — bash parse errors, or a half-finished install

**Symptom:** you read the platform line ("Tested on macOS; should work on Linux"), run `./install.sh` from a Windows terminal, and get either a bash parse error (`command not found`, `/usr/bin/env: 'bash'` not found) or a partially completed install — a symlink or two landed, then the script died — with no indication of what went wrong or what would actually work.

**Cause:** native Windows is not supported. Every entrypoint is a bash script, the install works by symlinking skills / the extension / the CLI, and the sandbox bind-mounts the project at its host **absolute** path (Pi buckets sessions by absolute `cwd`) — a `C:\` path cannot satisfy that inside a Linux container. This is a structural mismatch, not a missing flag, so no Windows setting fixes it. (`install.sh` now refuses to proceed early on a non-Linux/non-Darwin kernel and points at WSL2 instead of proceeding to a partial install — see the fix below if you are on a newer checkout.)

**Fix:**

- **Use WSL2.** WSL2 (Windows Subsystem for Linux 2) is **expected to work but untested** — do not treat it as supported until someone has verified it end to end. The one real condition: **sandbox mode needs a Docker daemon reachable from WSL2** (Docker Desktop with WSL2 integration enabled, or an equivalent Docker Engine) to pull the published image. Without a Docker daemon you can still run **host mode** (`pi`) inside WSL2, which does not need the sandbox image.
- **Do not attempt a native-Windows install.** There is no supported path.

**Verification (the "expected to work" bar).** WSL2 is upgraded from "expected to work" to "supported" only once someone records a clean run: `./install.sh` completes, one sandbox image pull succeeds, one subagent dispatch runs, and `/mcp` shows the `codebase_memory` server. Record the configuration — repo location (`/home/...` vs `/mnt/c/...`, which interacts with the absolute-path mount premise) and the Docker variant.

**Note on the prerequisites:** several tools have no native-Windows install path, which is part of why the platform is unsupported — `codebase-memory-mcp` installs by curl-to-bash, `parallel-cli` by a Homebrew tap, and `vipune` / `oo` by cargo from source. Under WSL2 (a Linux kernel running inside a Windows VM) all of these install normally.

### `docker` / the sandbox image is unreachable from inside WSL2

**Symptom:** on a WSL2 host, `./install.sh` gets past OS detection but the sandbox image pull fails, or `pi-rukas` launches and the container can't start — `docker` commands report the daemon is unreachable.

**Cause:** WSL2 is a separate Linux VM; the Docker daemon you want it to talk to lives on the Windows host (Docker Desktop) or must be its own Engine. A bare WSL2 distro has no Docker daemon, so the sandbox — which is a Docker container — has nothing to run in.

**Fix:** enable Docker Desktop's **WSL2 integration** (Settings → Resources → Integrations → enable your distro), or run a Docker Engine inside the distro and start its daemon. Verify from inside WSL2: `docker version` shows both client and server, then `./install.sh` again so the image pull succeeds.

## A strict or headless child dies with `Tool "forge_read" conflicts with …child-guards.ts`

### Symptom

Every **strict or headless** child exits at once, before its session attaches, and its report opens with:

```
Error: Failed to load extension "<repo>/extension": Tool "forge_read" conflicts with <repo>/extension/src/child-guards.ts
Hint: Start without extensions using "pi -ne".
```

`pi-rukas-headless plan` ends at exit 40 (`ALL-ANGLES-FAILED`), and headless `/work` / `work-lean` have no working children. Interactive **trust-mode** children are unaffected — which is why an interactive session looks healthy while every headless run dies.

### Cause

Your `pi` is 1.5.2 or newer. A strict/headless child is given **both** pi-rukas entry points on its argv — `--extension <repo>/extension` (the full extension, forwarded because the subagent guard is on) and `--extension <repo>/extension/src/child-guards.ts` (the harness companion, appended in every mode) — and before this fix **both** registered `forge_read`. Pi 1.5.2's `detectExtensionConflicts` treats a tool name that two loaded extensions each registered as a load-time error, and `main.js` exits 1 on any extension-load error. Pi 1.4.0 tolerated the duplicate, so the shape ran until the bump.

Confirm it before concluding something else is wrong — run the two-flag child load directly and read the error:

```bash
EXT=$PWD/extension
PI_ENSEMBLE_SUBAGENT_MODE=1 pi --no-extensions --extension "$EXT" --extension "$EXT/src/child-guards.ts" --print "reply OK"
```

### Fix

Nothing to do — the companion is now the single owner of `forge_read` in every mode: the forwarded full extension registers no `forge_read` at all (its child entry point, `registerSubagentGuard`, never calls the registration), so a child registers the tool exactly once, from `child-guards.ts`, whichever way round the two extensions load. The tool itself is unchanged — same schema, same parent-broker transport — so the fix moves ownership, not behaviour. Detected by `extension/smoke-tests/test-child-forge-read-single-owner.ts` (offline: both entry points into one fake API, and the trust shape) and `extension/smoke-tests/test-strict-child-forge-read-live.ts` (live: one strict-shaped dispatch that loads, answers, and reads the forge once).

If you must run an unpatched build on pi ≥ 1.5.2, the operator-side workaround is to make the child a trust child — the shape that forwards no full extension at all, so only the companion loads: export `PI_ENSEMBLE_TRUST_MODE=1`, or dispatch inside a `/work` cycle (the driver sets `workCycleTrust` on its own dispatches for exactly this reason). That trades away the per-call permission gate for the cycle's children, so prefer the fix.

PR: [#2382](https://github.com/trail-openers/pi-rukas/issues/2382)

## Every subagent takes 10 s or more before its first model call

### Symptom

Each dispatched child sits silent for about 10–15 s before its first turn, every time, even for small roles.

### Cause

The child compiles the pi-rukas TypeScript from scratch: jiti's compile cache lives under `TMPDIR`, and every child gets a fresh `TMPDIR`. This is the default (`PI_ENSEMBLE_CHILD_EXTENSION_LOAD=source`).

### Fix

Set `PI_ENSEMBLE_CHILD_EXTENSION_LOAD=warm` to reuse the parent's cache, or `aot` after `cd extension && bun run build:aot` to load prebuilt bundles ([configuration](configuration.md#child-extension-load)). If the delay stays, look for a `child-extension-load: … not used/linked (…)` warning: it names why the child fell back to `source`, most often bundles older than the sources after a pull. A bare `pi -p` (a sandboxed factory worker) or an interactive pi has no such warning to look for: it pays the compile for the copy Pi discovers in its agent dir, which no `--extension` argument or mode controls. `./install.sh` registers the bundles when `bun run build:aot` completed, so re-run it (with bun available) — a hand-run `build:aot` after a pull does not move the registration, and a stale registered bundle runs silently. `PI_ENSEMBLE_REGISTER=source` keeps the registration on the TypeScript deliberately; unset it if a sandbox image carried it.

## Subagents fail to start after updating pi-rukas

### Symptom

After updating pi-rukas (the 1.0.0-upgrade line, #959), every `dispatch_specialist` fails immediately — children exit at once instead of running.

### Cause

Your global `pi` is below 1.0.0: the new subagent spawn path passes `-e builtin:mcp` (and, unless `PI_ENSEMBLE_CHILD_CODEMODE=0`, `-e builtin:codemode`, issue #1030 — re-enabling the MCP built-in that `--no-extensions` also disables under Pi 1.0.0), and pi < 1.0.0 does not know those flags. `./install.sh`'s preflight refuses the install on old pi and prints the exact upgrade command (`npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.0.0`).

### Fix

Upgrade pi first, then re-run `./install.sh`:

```bash
npm install -g --ignore-scripts @earendil-works/pi-coding-agent@1.0.0
./install.sh
```

PR: [#959](https://github.com/trail-openers/pi-rukas/issues/959)

## A read-only child dies with `Unknown provider` (#2368)

### Symptom

Every **read-only** child — `explore`, `code-review-specialist`, `adversarial-developer`, and the `/plan` gap-gate investigators — dies roughly eight seconds after spawn and its report reads:

```
Error: Unknown provider "<your-provider-id>". Use --list-models to see available providers/models.
```

`developer` and `ops` children, and the parent session, are unaffected and run normally. Because the model name appears in the child's own result, it reads like a provider or `models.json` problem, and `pi --list-models` from the shell prints the provider happily.

### Cause

The child does not have your `models.json`, `auth.json` or `settings.json` — it is looking in the wrong directory. A read-only role's child runs with a scratch `HOME` of its own (`PI_ENSEMBLE_REVIEWER_SCRATCH_HOME`, `reviewer-scratch-home.ts`) so a probe that writes through `$HOME` or an XDG root lands in its own per-spawn dir rather than your live state. That env is the **child process** env, so it also moves where the child's own pi looks for its config: pi resolves that directory from `PI_CODING_AGENT_DIR` and falls back to `<HOME>/.pi/agent`. When the re-export list carried only pi-rukas's own `PI_AGENT_DIR` name and not the one pi reads, the confined child resolved `<scratch>/.pi/agent` — a directory with no model catalog and no credential — and model resolution failed before its first turn.

The tell is the role split: a developer or ops child gets no scratch `HOME`, so it inherits your config dir and never sees this.

### Fix

Nothing to do — the re-export list now pins `PI_CODING_AGENT_DIR` to the value the **parent** resolves, exactly as it pins `VIPUNE_DATABASE_PATH`, so the redirect costs a confined child nothing it needs. Detected by `extension/smoke-tests/test-reviewer-scratch-home-live.ts` (offline half: `test-reviewer-scratch-home-coding-agent-dir.ts`).

To confirm the diagnosis on your machine before concluding something else is wrong, run one confined child with your config dir explicitly exported — it runs, which is what the fix does unconditionally:

```bash
PI_CODING_AGENT_DIR="$HOME/.pi/agent" pi-rukas-headless --capabilities | head -1
```

If read-only children work with the variable exported and die without it, the defect is this one. Turning the redirect off (`PI_ENSEMBLE_REVIEWER_SCRATCH_HOME=0`) also restores them, and is the operator's escape hatch for the isolation itself — but it puts the child's bash back on your real `$HOME`, which is what the redirect exists to prevent, so prefer the fix.

## pi-lens is missing from a subagent, or does not format a developer's writes

### Symptom

With pi-lens installed, its tools (`lens_diagnostics`, `symbol_search`, `lsp_navigation`, …) are absent from explore, reviewer and ops children. In a developer child they are present, but pi-lens neither autoformats nor autofixes the files the developer writes, nor runs tests on write, whatever the project's `.pi-lens.json` says.

### Cause

Deliberate. pi-lens rewrites files and runs tests through the filesystem, not through a tool call, so `--exclude-tools` and the write fence cannot contain it. It is forwarded to the `developer` role only (develop and lens-fix children), from either source: `<agent dir>/extensions/` or `settings.json` packages. There it loads with `--no-autoformat --no-autofix --no-tests`, which outrank a project `.pi-lens.json`. The developer keeps the LSP diagnostics and navigation, its diff stays exactly what it wrote, and the verify step runs the project's own checks.

### Fix

Nothing to do. To confirm, run with `PI_ENSEMBLE_DEBUG=1`: the pi-lens `auto-forward --extension <path>` trace line (tagged `(pi-lens)` from `extensions/`, `(package)` from `settings.json`) appears on `spawn[developer]` lines only. Detected by `extension/smoke-tests/test-discover-extensions.ts`.

## Subagent provider requests fail while the parent's succeed

### Symptom

The parent session talks to its provider normally, but every subagent fails on its first request — rejected, unauthorised, or `Unknown provider` — and the extension that sets that provider up (an auth extension, a custom provider) was installed with `pi install npm:…` or `pi install git:…`.

### Cause

Children start with `--no-extensions`, and pi-rukas adds the parent's extensions back one `--extension` at a time. A `pi install` package is declared under `packages` in the user `settings.json` and installed under Pi's own `npm/` or `git/` directory, not under `extensions/`, so a forwarder that scans only `extensions/` never passes it on.

### Fix

Nothing to do: every spawn also forwards the extension files of the packages in `<agent dir>/settings.json`, resolved by the running Pi's own package manager (under `pi-rukas-headless`, a plain bun process, the copy installed beside the extension), so the `pi` manifest, conventional directories and per-package `extensions` filters apply exactly as in the parent. The agent dir is Pi's (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`). Not forwarded: pi-rukas itself, `pi-mcp-adapter`, and pi-lens to any role but the developer (as for `extensions/`), a package that is declared but not installed (a spawn never installs one), and project `.pi/settings.json` packages. With `PI_ENSEMBLE_DEBUG=1` each forwarded file is traced as `auto-forward --extension <path> (package)`; a Pi without the package-manager API prints a `WARN … settings.json packages not forwarded` line instead. Detected by `extension/smoke-tests/test-discover-extensions.ts`.

## Subagent silently "finished" but the worktree wasn't touched

### Symptom

PM dispatches a subagent (developer / explore / ops); the `[ensemble:async]` report comes back looking normal — "Subagent finished — N turns, Tm Ts" with what reads like a final assistant message (e.g. *"Step 1: Read sweep_stats.rs"*). PM proceeds as if work was done. You arrive at the desk and find `git status` clean, no commits, no PR — the agent never actually wrote anything.

### Cause

The provider HTTP request hung mid-stream. pi-ai turned the timeout into a synthetic assistant message with `stopReason: "error"` and empty content. Pre-#236 the dispatch report treated that as a normal completion and displayed the agent's last successful thinking block as if it were the final reply. Pi's default HTTP timeout is ~10 minutes (provider SDK default), so a degraded provider could burn 4 retry attempts × 10 min = 40 min before failing — and the failure looked like a success.

This is **independent of the LLM backend**: across recent runs on more than one provider and model, these failures occurred roughly equally.

### Fix

```bash
cd ~/.config/opencode/pi-rukas && git pull && ./install.sh
```

Post-#236 (retuned by #295), `install.sh` writes `retry.provider` defaults into `~/.pi/agent/settings.json` (10 min per request, 3 retries with backoff), plus the top-level `httpIdleTimeoutMs` (300000). If you have non-default settings you want to keep, they're preserved — install.sh only writes the retry block when it's missing, with these exceptions, all our own footprints: the old #236 value of exactly `180000` (3 min) is repaired to the new default, a `maxRetryDelayMs` of exactly `10000` is repaired to `60000`, and a `retry.provider.httpIdleTimeoutMs` (a key Pi never reads, #1347) is removed, its value moved to the top level unless it is our old `120000`.

The dispatch report also now distinguishes the failure mode visually:

- Header: `Subagent \`developer\` (job X) FAILED-PROVIDER-ERROR — N turns, Tm Ts`
- Body prefix: *"Provider request error: \<errorMessage\>. Last text below is the agent's pre-failure activity — VERIFY DIRECTLY before assuming progress."*
- Scrollback line: `▸ ensemble: ⚠ developer terminated mid-stream — provider request error, see report`

PM treats `FAILED-PROVIDER-ERROR` as a failed dispatch per existing doctrine (routes through the cap-hit handoff from #233), so you'll see the `needs-human-attention` label and PR comment when you check.

### Tuning

Do NOT set this below the longest single turn your subagent models legitimately produce. A thinking-heavy model (e.g. `xhigh` thinking level) routinely streams a single turn for 10-17 minutes; with a too-tight timeout, pi's client burns two stacked retry layers (~10-17 min of total silence) and then reports `"Request timed out."` / `"terminated"` **on a perfectly healthy endpoint** — the signature of the #295 regression (constant "endpoint sporadically failing" reports across endpoints that check out fine). Edit `~/.pi/agent/settings.json` directly:

```json
{
  "httpIdleTimeoutMs": 300000,  // top level: Pi does not read it under retry.provider
  "retry": {
    "provider": {
      "timeoutMs": 600000,    // 10 min per request (the #295 default)
      "maxRetries": 3,
      "maxRetryDelayMs": 60000
    }
  }
}
```

Keep `maxRetries * timeoutMs` comfortably below the per-role wall-clock caps in `spawn.ts` (`ROLE_TIMEOUT_DEFAULTS_MS`); otherwise retries get truncated.

**Do not lower `maxRetryDelayMs`.** It is a *ceiling* on a provider's `retry-after`, not a delay we add. Pi's own backoff is `min(0.5 * 2 ** i, 8) * 1000`, capped at 8s, so raising the ceiling costs no wall-clock unless a provider explicitly asks us to wait longer. Its only effect is deciding which provider instructions to discard — and when it discards one, **nothing waits at all**: the throw happens inside `getRetryDelayMs` while computing the next delay, before any sleep, so the `maxRetries` budget is never even consumed.

pi-rukas shipped `10000` here for several releases on the mistaken reasoning that it "added 3 x 60s of backoff". Providers routinely ask for 59-60s, so every real throttle became a hard failure. Measured on one run: three parallel `/research` children and two `/work` developers all died on `Server requested 59s retry delay (max: 10s). 429 status code`, having gathered ~305k characters of research between them, all discarded. `install.sh` now repairs a value of exactly `10000` on sight — including on hosts where `timeoutMs` was already set, which previously skipped the whole block and so were never fixed.

If you have deliberately chosen a value below 60s, it is preserved; the extension traces a warning at startup instead, visible in `/ensemble-debug`.

PRs: [#236](https://github.com/trail-openers/pi-rukas/pull/236), [#295](https://github.com/trail-openers/pi-rukas/issues/295)

## Dispatch reports

### A parallel child reports `fail (exit 0) · 1 turns · (no output)`

**Symptom:** `dispatch_parallel` returns a batch report in which one or more children show no output and no reason, while a sibling completed normally. The obvious reading — "the dispatch never got going, or the brief was bad" — is usually wrong.

**Cause:** the batch report rendered `text || "(no output)"` and never looked at the child's `errorStop`. The single-job report had handled it all along, so the two paths disagreed. A child killed mid-flight has no final assistant text, and `collapseEvents` counts turns from `agent_end.messages`, which on an error carries only the last turn — hence `1 turns` for a child that had actually made 41 tool calls across 105 transcript turns.

The real cause was almost always a provider 429 (see [Tuning](#tuning) above). Measured on one `/research` run, three of four children died this way after gathering ~305k characters between them; the PM read the report, concluded "a dispatch failure, not a research failure", and re-dispatched with tighter briefs — treating a rate limit as a prompting problem.

**Fix:** both report shapes now share one `describeOutcome`, so a killed child names its cause. A 429 is classified with the same `classifyFailureCause` the driver uses, which distinguishes a burst (*"provider asked for a 59s wait"* — waiting is the remedy) from a quota window (*"a ~24h quota window, so retrying now cannot help"*). `(no output)` now means what it says: the child really produced nothing, and did not fail.

### A child reports far fewer turns than it took

**Symptom:** a dispatch reports `29 turns` when the transcript on disk has 57 assistant messages; a killed child reports `1 turns`. Not confined to failures — healthy children were under-reported too.

**Cause:** `agent_end.messages` is not the session. It carries the messages produced *since the previous* `agent_end`, and Pi emits one per in-process retry boundary. `spawn.ts` kept only the last one (a deliberate memory bound — unbounded event accumulation had caused a ~3.7GB parent OOM), so the reported counts were the last segment. Measured: `rust-slack` recovered from five 429s and its final segment was exactly 29 messages, against 57 on disk. A child that *dies* ends on the error, so its segment is the lone error stub — hence `1 turns`.

**Fix:** `reconcileObservedCounts` restores the counts from the live `runningState`, which `ingestEvent` accumulates across every segment. It only ever revises upward: a lower live count would mean missed events, and the replay is then the better source. A failed child that did work now also shows `· 41 tool calls before it died`.

### `/runs` shows `tool calls: 0` for a run that clearly used tools

**Cause:** the transcript parser matched Anthropic's `tool_use` / `tool_result` block names and expected tool results as blocks inside a `user` message. Pi emits `toolCall` blocks with an `arguments` string, and gives tool results their own `toolResult` role — the local type did not even permit that role, so the branch could never run. `/runs` therefore reported zero tool calls for **every** transcript.

**Fix:** the parser accepts both spellings. Turn counts were always correct; only the tool call/result lists were empty.

Check the raw transcript under `~/.pi/agent/ensemble-runs/<date>/` before concluding a child did no work.

## Review gates

### A merge was refused: review ledger

**Symptom:** An agent (PM, ops, or a subagent) runs `gh pr merge N` or `glab mr merge N` and the command is refused with a message like *"no passing adversarial review on file for branch …"*, *"no passing lens review on file for branch …"*, or *"PR #N does not report green CI — …"* (#2106). The same guard also holds commands that are not merges at all — see "A read-only command was refused with merge text" below.

**Cause (by design):** The mode-independent merge guard (issue #912) checks the per-clone review ledger before allowing any agent-run PR/MR merge. The ledger lives under the git common dir (`git rev-parse --git-common-dir` + `review-ledger.json`) and is written by `adversarial_loop` and `dispatch_lens_review` at completion. The guard requires:

> **Ledger path override:** `PI_ENSEMBLE_REVIEW_LEDGER_FILE` (an absolute path) makes `ledgerPathFor` return that path verbatim without any git call. The override is re-read from the Pi process environment on every ledger access (it is not cached at startup); a command's own env (`FOO=… gh …`, `export` inside a bash call) never reaches the Pi process, so setting it inside a command still has no effect. Tests set it to a private temp file so their fixture writes never touch the real per-clone ledger (concurrent test runs across worktrees would otherwise race on it and clobber it); operators normally do not set it.

1. The **latest** adversarial entry for the branch to be `passed: true` **and** its `patchId` to match the branch's current merge-base patch-id (a change to the branch since the review refuses; main moving does not — see "The patchId base" below).
2. The **latest** lens entry for the branch to be `passed: true` (any `patchId` — a passing lens entry may predate a later commit; a later **failing** lens run is what the latest-ness protects against). The lens `passed` boolean follows the project's review threshold (the same bar the driver's verdict used — see `lensBlockedByThreshold` / `lensPassed` in review-ledger.ts).
3. **After** both ledger conditions and the round-cap path, the PR's **executed CI evidence** (#2106): `gatherMergeEvidence` (the same gate the driver's own merge consults) must report `ok` — a failing, pending, skipped or neutral check, a `mergeStateStatus` that is not `CLEAN` (`BLOCKED`, `UNKNOWN`, `DIRTY`, `DRAFT`), zero check rows, or a `gh` read that cannot be answered all refuse, and the refusal names the check and its state. Ledger rows attest that the reviews ran; only this says the checks passed. GitHub only — the `glab` path is unchanged.

This is the structural floor for the incident where a PM merged two PRs on a developer's self-report plus CI, skipping both reviews. The prompt doctrine demanded both; the prompt layer is what failed. The guard cannot be bypassed by trust mode, sandbox mode, or `agents.json` overrides — it fires in every mode, for every role, before any short-circuit — and it reaches subagents too: every spawned child is loaded with the child-guards companion extension (`extension/src/child-guards.ts`), which registers the guard in trust mode (where the full pi-rukas extension is not forwarded) and no-ops in strict mode (where the full extension already registers it), so a trust-mode child's `gh pr merge` gets this refusal, never gh's not-found error.

**What this guard is — and is not.** This is a **safeguard** against an agent that *forgets* the gates — a PM who merges on a developer's self-report plus CI without running the reviews. It is **not** a security boundary: anything with shell access to this clone can write or delete the ledger file (it is a plain JSON file under the git common dir), and the head check (the fetched head must equal the PR's `headOid`) is a **freshness gate**, not atomic with the merge — a concurrent push between the check and the merge is not detectable here. The threat model is the honest-but-forgetful agent, not an adversary: an agent with credentials can always merge by other means (a direct `git push` to the base branch, a merge spelled entirely from shell expansions). Those paths are **consciously out of scope**: branch protection is the git-level control for pushes. The guard's job is to catch the case where the reviews simply weren't run — which the ledger detects.

**The patchId base.** The writers (adversarial-ledger.ts, lens-ledger.ts) store their entries against the **merge-base** of HEAD and `<remote>/<mainline>` (resolved via `detectMainline` + the forge remote, never a hardcoded `origin/main`), over the working tree (so uncommitted fixes the adversarial loop made are covered). When those fixes are committed unchanged, the id the guard recomputes at merge time matches the stored one. The guard (and the #973 residual-marker poster) compute the same construction over committed content (#1305): the patch-id of `git merge-base <remote>/<head> <remote>/<mainline>`..`<remote>/<head>`, after fetching both refs. Main moving after the review therefore does **not** make the review stale — only a change to the branch's own content does. (Merging main *into* the branch does move the merge-base, so that does need a re-review.) A residual marker whose `patch=` differs from the guard's identity — including one posted by a pre-#1305 build — is treated as absent until the lens review re-posts it. A PR whose base branch is **not** the mainline has no recorded identity to match: the guard refuses it by name (*"the PR's base … is not the mainline …"*) and the poster posts nothing — fail closed; merge such a PR by hand. Any failure to compute the identity (mainline unresolved, no merge-base, a git error) likewise refuses, naming the cause. The git remote is resolved the same way forge detection does (`origin` → `upstream` → first remote; no remote → refuse), so a repo whose remote is not named `origin` still resolves the same ref on both sides.

**Carve-outs (not agent merges):** release-please branches (`release-please--*` head or `autorelease: pending` label) and dependabot PRs (`dependabot/*` head or `dependabot[bot]` / `app/dependabot` author) pass through without a ledger check. The `autorelease: pending` label leg is settable by any collaborator, which is accepted under the forget-the-gates threat model: the carve-out exists for release-please, and the threat model is the honest-but-forgetful agent, not an adversary.

**The driver's mechanized merge is exempt by construction.** The `/work` driver's `mechanizedMerge` (work-driver-merged-mechanized.ts) is an in-process `execp` call, not a `tool_call` — it does not pass through the guard's hook. The driver's own adversarial and lens reviews are recorded in the ledger (the driver passes the cycle's branch name to the writer), so a driver cycle that reaches `merged` has its entries on file.

**Grouped multi-workstream cycles.** A grouped `/work` cycle (N>1) records its adversarial entries per workstream tree, not against the integrated branch. A hand/ops fallback merge of the **integrated** branch (e.g. after a handoff) may therefore be refused — the ledger holds no entry under the integration branch's name — until the reviews are re-run on that branch. The driver's own mechanized merge is unaffected (it is exempt by construction and its entries were written against the cycle's branch).

**A branch stays unmergeable however many reviews ran: they ran on a detached HEAD.** A hand-run review keys its ledger row on the explicit branch, a branch-named `head`, or the checkout's own branch. A worktree whose HEAD is detached names none, so a review of it puts nothing on file for the PR's branch, and the guard refuses that branch for ever. A hand-run review in that state is reported as **failed** — `REVIEW NOT RECORDED`, `ok: false` — whatever its verdict, so it cannot be taken for a pass. Two things keep a tree from getting there. A `developer` dispatched with `dispatch_specialist` or `dispatch_parallel` into a detached linked worktree, and the fix developer of an `adversarial_loop` that may fix in `workCwd`, have that worktree moved onto `wt/<worktree directory name>` before the child starts, and the dispatch reply names the branch. The reviews of that tree record against that branch, so its PR is opened from it; renaming the branch means re-running both reviews. An existing branch of that name is only fast-forwarded. A dispatch is refused, with the reason, when that branch holds commits HEAD lacks or git will not check it out (for example because another worktree has it). The operator's own checkout is never moved. And `/do` creates its worktree on a `do/<slug>` branch. To recover a tree that already holds reviewed work: `git -C <worktree> switch -c <branch>`, open the PR from that branch, and re-run both reviews. The `/work` driver is unaffected, because it names the cycle's branch to every review it runs.

**Escape hatch (operator-set only):** `PI_ENSEMBLE_ALLOW_UNREVIEWED_MERGE=1` waives the **review** gates for the whole session — the ledger entries, the CI evidence and the command-form refusals — so use it only when you have reviewed by other means and want to merge by hand. It is **not** a waiver of the merge-author gate: with the hatch set, a PR whose author is not listed in the repository's `.pi/merge-authors` gate file is still refused, and so is one whose author or gate file cannot be read (#2181). It is read once when Pi starts; setting it inside a command (`env …`, `export` in a subshell) has no effect. **It is never the answer to a blocked read** — see "A read-only command was refused with merge text": widening merge protection buys nothing when nothing was being merged.

**Which commands the guard checks (#962).** The guard accepts exactly one form of merge, run as a command of its own:

```
gh   [-R OWNER/REPO | --repo OWNER/REPO | --repo=OWNER/REPO] pr merge [N] [flags]
glab [-R GROUP/REPO | --repo GROUP/REPO]                     mr merge [N] [flags]
```

`N` is a plain positive integer right after `merge`; without it the guard checks the current branch's PR. One repo selector at most. The accepted flags are the ordinary merge flags (squash/merge/rebase, delete-branch, subject/body/body-file and the like; never `--admin`, and never a deferred merge — gh `--auto`, glab `--when-pipeline-succeeds` / `--auto-merge`, which runs later against whatever head the PR has then). A glab merge is accepted **only** with the explicit opt-out `--auto-merge=false` (the spaced `--auto-merge false` is refused); a bare `glab mr merge <N>` is refused with that accepted form named, because recent glab queues an auto-merge by default. The list is `GH` / `GLAB` in `extension/src/merge-allowlist.ts`. Words may be quoted.

**What is refused, and why.** A command that names a forge or HTTP client (`gh`, `glab`, `hub`, `curl`, `wget`, `http(s)`, `api.github.com`, `gitlab`) *and* the word `merge` (or `mergePullRequest` / `enablePullRequestAutoMerge`), or that says `pr merge` / `mr merge` / `mr accept` (glab's alias, always refused) at all, must be that form, or it is refused with *"merge refused: the merge guard checks only one plain merge command"*. That covers chains and pipes (`cd x && gh pr merge 17`, `echo … | sh`, `xargs`), substitutions, variables, globs and braces, redirections, heredocs, newlines, comments, `bash -c` / `eval` / `alias`, wrappers (`env`, `command`, `nice`, `time`, `timeout`, `sudo`, `exec`, `oo`), `--admin`, unknown flags, a branch or URL instead of a number, two repo selectors, and every REST or GraphQL merge (`gh api …/merge`, `curl … /merge`, `hub merge`) whatever its method. Outside single quotes the guard refuses every shell metacharacter, expansion, comment, control character and non-ASCII character. The guard used to parse arbitrary shell to find a merge wherever it hid. Every review round found a shape it read differently from bash, so it now checks only a form whose words it reads exactly as bash does.

**GraphQL merges are refused too, under both forges' names.** `gh api graphql` / `glab api graphql` with a `mutation` naming a merge (`mergePullRequest`, `enablePullRequestAutoMerge`, `mergeRequestAccept`, `acceptMergeRequest`, and the other GitLab merge names) is refused like any other merge, whatever the HTTP method. A GraphQL call whose query is read from a file, stdin or a variable (`-F query=@q.graphql`, `--input q.json`, `-f query=$Q`, `curl -d @body.json …/graphql`) is refused outright, because the merge is not in the command text. An inline read-only query (`gh api graphql -f query='{ viewer { login } }'`) is allowed.

**Interpreters are forge clients too, when they are given code.** A command naming `python`, `python3`, `node`, `bun`, `deno`, `ruby`, `perl` or `octokit` together with the word `merge` is refused, so a script that calls the forge API is held to the same form — and the same holds for a shell (`bash`, `sh`, `zsh`) or `eval`. What decides is **where the code comes from**, not the program's name: an inline-code flag (`-c`, `-e`, `-E`, `--eval`, `-p`/`--print`, `eval`, including glued forms like `-lc`) holds the command whatever its body spells, so `python3 -c "…gh pr merge…"` and `bash -c "gh pr merge 17"` are refused. A program running a **script file** is not: its argv is data to that script, not commands bash runs, so `bun run smoke-tests/test-merge-guard.ts`, `python3 scripts/merge.py` and `python3 scripts/order.py move 12 --why "the merge guard holds merge words"` run. A shell script file (`bash x.sh`) stays refused, because its body is neither readable here nor judged. `gh run list --workflow merge.yml` and `gh pr comment 5 --body "please merge"` are not held either: a `gh` subcommand that cannot land a PR (`comment`, `view`, `list`, `checks`, `create`, `edit`, `diff`, `review`, `workflow`, `run`, `release create` …) is never a merge command, so its arguments and `--body-file` are prose. `gh pr merge` and `gh api` keep their hold, and `gh pr merge 326 --squash` without a head pin is still refused.

**Every refusal names a reason code.** A merge refusal ends with `[reason: <code> — <what to change>]` (composed in `mergeFormRefusal`, and nowhere else) so you know what to change; a HOLD refusal has no bracket — `renderHold` renders `command held (not a merge): …` prose instead, and the bare code goes to the trace line as `reason=<code>` — so a hold never reads as a merge verdict. The codes: `unknown-flag` (the flag is not in the accepted list; the refusal names the offending word, e.g. `the offending word is `--auto``), `repo-count` / `repo-value` / `repo-repeated` (the `-R` selector), `not-a-number` (the PR argument is not a positive integer), `extra-command` (a positional word the form does not take), `flag-missing-value`, `forbidden-char` (a shell character outside single quotes; the code carries the character, e.g. `forbidden-char:!`), `control-or-non-ascii`, `quote-unbalanced`, `expansion-command-word` (the command word is `$…` or quoted), `body-indirect` (a forge API or HTTP call whose body is read from a file, stdin or a shell expansion, e.g. `-f query="$(cat q)"`, `-d @body`, `-T file`), `brace-expansion` (a `{a,b}` or `{a..b}` pattern in a forge command), `not-pr-merge`, `not-a-forge-command`, `too-large` (the command is past the 8000-char size bound, so nothing in it was analysed — split it into shorter commands; note the bound holds only a command that names a forge word AND spells a merge shape, so a long read is never held for length), and `glab-auto-merge` (which has its own message). A command that needs anything beyond the accepted form cannot run as a merge through the guard; use the escape hatch or the forge UI. A command the command-word rule excuses (`vipune add "… merge …"`, a branch name, a script-file run) never reaches these codes at all: it answers *not a merge* before the grammar is asked, so it is not held and no reason is rendered.

**A merge word in an argument is prose, not a command.** The hold keys on what bash would **exec**, never on argument text. Once the trigger has fired, a command whose every command word (in every `;`/`&&`/`||`/pipe segment, after `env`-style prefixes are seen through) is literally readable **and** reaches no forge is not read as a merge at all — it answers *not a merge* the way an inert file write does. That is what lets `vipune add "run gh pr merge 12 once CI is green" --memory-type guard`, `git checkout -b fix/forge-merge-x`, `git branch -D fix/forge-merge-x`, `ls extension/src/forge-merge.ts` and `bun run scripts/merge-report.ts` run: none of them execs `gh`, `glab`, an HTTP client, a shell given code, `xargs` or `git merge`. What keeps its hold is a command word that *can* reach a forge or run text the guard has not read — the forge CLIs, `curl`/`wget`/`http`/`httpie`, `xargs`/`parallel`, `npx`/`bunx`/`uvx`/`dlx`, a code-taking interpreter, `eval`/`source`/`.`, a path (`./x`, `/bin/x`), a variable or quoted command word (`"vipune" add merge`, `$GH add merge`), a shell reserved word (`for`, `while`, `if`, `case`, `do`, `done`, `in` — a loop body the predicate has not read), `env`/`nohup`/`time`/`nice`, or any tool the allowlist does not name. `timeout 120 gh pr merge 12 --squash --match-head-commit <sha>` is classified exactly as the unwrapped command: `timeout` is transparent for a bare forge merge, and a `timeout` in front of anything else keeps its own verdict. `env FOO=1 gh pr merge 1` and `x=gh; $x pr merge 1` are still refused.

**A segment that pairs a code flag with a shell or interpreter word is held whatever its head is.** The read above is per *segment*, not per command word: if ANY word of a segment is a code-taking flag (`-c`, `-e`, `-p`, a combined short flag like `-lc` or `-ce`, `-E`, `--eval`, `--command`, `--print`, `--exec`, or the bare `eval` verb) and ANY word of that same segment names a shell or interpreter (`sh`, `bash`, `zsh`, `dash`, `ksh`, `fish`, `python*`, `node`, `bun`, `deno`, `ruby`, `perl`, `php`, `lua`), the segment is held — no matter which word stands in command position. So `echo ok sh -c 'gh pr merge 1'`, `git status bash -c 'gh pr merge 17 --squash'` and `jq . f node -e "…"` are held although their command words are `echo`, `git` and `jq`: the shell word in the arguments is what runs the payload, and the payload is one quoted word no word comparison ever opens. The same rule holds the shapes whose flag belongs to an ordinary tool (`vipune add bash -c merge`, where `-c` is `vipune`'s own switch and `bash` is one of its arguments), because the guard reads command text and knows the option sets of shells and interpreters only — it cannot tell a tool's own `-c` from a shell hand-off, and holding is the answer it can defend. What the rule does release is a segment where the two halves are not paired: `vipune add "… gh pr merge 12 …" --memory-type guard`, `vipune add bash merge`, `vipune add -c merge` and `mkdir -p tmp/x` all run.

**The command-word rule has its own size limit.** Past the classifier's 8000-character bound the predicate declines rather than walks, so a long prose command is held by the size bound as before (`too-large`) — a memory write of that length is a rare shape, and holding it is the fail-closed side. Under the bound, the same command runs. `PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD=0` turns the rule off and restores the earlier behaviour exactly, which is what to set if you want the old over-refusal back.

**This still over-refuses on purpose.** Prose that sits in the command words themselves is refused: `echo "gh pr merge 12"` has `echo` as its command word but the guard cannot tell an `echo` that pipes into a shell from one that does not, and a command whose words the predicate cannot read is held, not excused. A gh command is exempt from the merge-word trigger when it is a genuine read or a creation judged by `READ_ONLY_GH`, or when its subcommand cannot land a PR (the list above).

**Residuals the trigger cannot name.** A merge assembled entirely from expansions with no literal `merge` word (`gh pr m$X 17`, `$G pr m$X 17`, `gh pr m?rge 17`), a merge built by concatenating quoted pieces that never spell the word (`node -e "x['mer'+'ge'](…)"` spells no merge word, so it is not read), and a script file the command runs (`bash x.sh`, `python3 x.py`) are not recognised. A client library the trigger does not name (anything other than the forge, HTTP and interpreter words above) is not recognised either. The review that added the body and brace checks named three more, which stay open: a script whose *file name* contains `merge` (`bash scripts/merge-pr.sh`), whose body is not read; an interpreter not on the list (`php`, `lua`, `go run`, a compiled client) that calls the API; and a percent-encoded path in an API call (`gh api repos/o/r/pulls/17/%6derge`), which spells no merge word.

**Outside the command guard entirely.** The guard reads the commands an agent types. It does not see anything a forge does on its own. Label-, comment- and review-driven merge bots (bors, Mergify, an auto-merge label, a `/merge` comment) and dispatched workflows can merge a PR without any command the guard reads. A pre-existing auto-merge enabled outside the guard can fire when a review is approved or the PR is marked ready, so `gh pr review --approve` and `gh pr ready` can satisfy it. These are the same class as a direct push to the base branch. Disable such automation where the guard is the gate, or accept that it is not.

**A chain is refused — run each command on its own.** `git merge --ff-only origin/main && gh pr view 17` is refused, because `&&` is a shell metacharacter the guard will not read through, even though the `gh` part on its own is an ordinary read. A command that never triggers (it spells no merge word) runs whatever it chains — but a read should be one command anyway.

**What the guard treats as a read.** Two things make a command inert, and both are narrow — see "A read-only command was refused with merge text" below for what to do when one of them is the reason a read ran, or the reason it did not.

1. **The read allowlist** (`READ_ONLY_GH` in `merge-allowlist.ts`) exempts `gh` only, and only for `pr view|list|checks|diff|status|create`, `issue view|list|create`, `release list|view`, `search <anything>`, `label list` and `repo view` — genuine reads and creations. When it fires, a merge word in the arguments is prose: `gh pr list --search "merge conflict"` runs. It is judged on the whole command, so the command must also be one the strict lexer can read (no chain, pipe or redirection carrying a shell metacharacter outside single quotes).
2. **No trigger at all.** A command that spells neither a merge word nor the `pr merge` / `mr merge` / `mr accept` verb pair is inert however forge-shaped it looks. That is what lets an issue read through: `gh api repos/o/r/issues/250 --jq '{number,title,state,closed_at}'`, `gh api "repos/o/r/issues/248/labels?per_page=100" --jq '.[].name'`, a `timeline` or `events` read with a `--jq` filter, and `curl` of a forge URL — none of them names a merge, so the guard never reads them. The `--jq` filter is the point: the trigger looks for literal words, and a read carries none.
3. **A chain of commands none of which is a merge.** A line joined with `;`, `&&`, `||` or newlines, with heredocs, is read one simple command at a time, so a merge word in one command and a forge word in another hold nothing: `git fetch && git merge-base HEAD origin/main && gh pr view 3` runs, and so does `cat > b.md <<'EOF'` with prose that says "merge", followed by `gh issue comment 5 --body-file b.md`. A heredoc written to a file is prose unless a line spells a merge command (the next command could run it); a heredoc fed to any other command (`bash <<'EOF'`) is read line by line as commands. The chain is held whole when any command in it is merge-shaped on its own, when it pipes, backgrounds or substitutes, or when bash expands a `$` anywhere in it.

The shapes that defeat them, and what to do:

- **A merge word plus a pipe, a substitution or a `$` is held whole.** `gh pr view 17 --json body | grep merge` is refused with `forbidden-char:<c>`: once the merge word triggers, the command must be the one plain merge form, and outside single quotes the lexer refuses every metacharacter — so it is never read as a gh read. The same read with no merge word in it (`gh pr view 17 --json body | head -20`) runs. When a read is held this way, run it on its own and do the filtering or logging in a second call.
- **An API call with a body from a file or an expansion** (`-F body=@f`, `--input f`, `-f body="$(cat f)"`) is held as `body-indirect` only when its endpoint could merge: `graphql`, an endpoint that spells `merge`, one that is not a literal path right after `api`, or any HTTP client. `gh api repos/o/r/issues/5/comments --input b.json` runs.
- **A merge word in a non-exempt gh verb is prose the guard cannot tell from a merge.** `gh pr comment 5 --body "please merge"`, `gh pr edit 17 --add-label automerge`, `gh workflow run merge-release.yml`, `gh run list --workflow merge.yml` are refused. Put the prose in `--body-file` or drop the word; name the workflow without `merge`.
- **A `glab` read has no allowlist** — only `gh` has one. `glab api "projects/1/issues/250/notes" --jq '.[].body'` is inert because it spells no whole merge word (`merge_requests` is one token, not the word `merge`), but a bare `merge` anywhere in a glab command is held whatever follows it, and there is no exemption to fall back on. Drop the word.
- **A forge API path that spells the verb is a merge door, not a read:** `gh api repos/o/r/pulls/17/merge` is refused whatever its method. Read the PR with `gh pr view 17 --json mergeable,mergeStateStatus` instead.

**The documented residual.** The guard reads the command text only, so a merge whose words never appear there is not recognised. That covers a merge assembled from shell expansions (`$G pr m$X 17`, `gh pr m$(echo e)rge 17`, `gh pr m?rge 17`) and a merge written to a script file and run (`bash x.sh`). It also covers a gh/glab alias the operator configured beforehand (`gh m 17`) and a direct `git push` to the base branch. These are outside the threat model: an honest-but-forgetful agent does not hide a merge from itself, and branch protection is the control for pushes. Recent glab versions queue an auto-merge by default when the pipeline is still running, so the guard requires `--auto-merge=false` on every glab merge (see above); `--sha <reviewed head>` pins the head but does not make the merge immediate. A merge aimed at the other forge (`glab mr merge 12` in a GitHub clone) is refused, because the guard reads the PR on this repo's forge. Each forge-detection git call is bounded at 30s (a few run in sequence); a stall resolves no remote, so the guard refuses with *"could not determine the forge"*.

**To satisfy the guard:** run `adversarial_loop` (the `adversarial_loop` tool) and `dispatch_lens_review` (the `dispatch_lens_review` tool) on the branch, let them complete, then merge. The ledger entries are written automatically at completion.

**Binding refusals on an `adversarial_loop` row (#1360).** A tool-path adversarial row now records `passed: false` when the review it claims to attest did not actually cover the branch. The row's `detail` (quoted verbatim in the guard's refusal) starts with one of five prefixes. Each means the same thing underneath — the range the reviewer read is not the range the merge would ship — and the fix is the same for all five: re-run `adversarial_loop` with `base` = the branch's merge-base (`git merge-base origin/<mainline> HEAD`) and `head` = the branch tip, and make no edits while the round is running.

| Prefix | What happened | What to change |
|---|---|---|
| `range-not-branch` | The `base` you passed is not the branch's merge-base — typically `base=HEAD~1` (only the last commit reviewed) or a base on a side branch. | Pass `base` = `git merge-base origin/<mainline> HEAD`. |
| `range-unverifiable` | A check could not run: a ref that does not resolve, no merge-base, a git error, or the round's capture never completed. Fail-closed by design — a check that cannot run is never a pass. | Fix the ref (typo, deleted branch, unpushed tip) and re-run; a capture failure names its own cause in the same detail. |
| `head-not-current` | The head under review was never the checkout's tip: you named an older commit explicitly, or the ref the round captured no longer resolves to the commit the row is written against (the branch moved elsewhere while the round ran). | Pass `head` = the branch tip (or omit it for `HEAD`) and re-run against the current tip. |
| `head-moved` | The reviewer approved, then the branch was committed to before the row was written. | Re-run the round after the last commit — review, then merge, with no commits in between. |
| `tree-changed` | The reviewer approved, then the working tree was edited (an uncommitted fix) before the row was written. | Commit or revert the edits, then re-run — or run the loop last, after the fixes land. |

The cleanest shape, and the one the `/work` driver uses: run the reviews **after** the code is final, with `base` at the merge-base and `head` at the tip, and touch nothing until the row is on file. The lens half of the gate has no equivalent binding yet (known residual — see `adversarial-ledger-binding.ts`), so a lens row still passes on the whole-branch identity regardless of the range it was given.

PR: [#912](https://github.com/trail-openers/pi-rukas/issues/912) · PR: [#1360](https://github.com/trail-openers/pi-rukas/issues/1360)

### A merge was refused: the author is not on the allowlist

**Symptom:** `gh pr merge N` (or `glab mr merge N`) is refused with a message that the PR's author is not listed in `.pi/merge-authors`, or that the allowlist is absent, unreadable or empty. The PR's ledger rows and CI may both be green.

**Cause (by design):** The merge-author gate (#2181) runs beside the head-equality check in the mode-independent merge guard. It is **opt-in per repository**: a repository lands any author it likes until it commits `.pi/merge-authors`, and once that file exists at the cycle's base commit the PR's author must be listed in it — one login per line, matched case-insensitively. A file that exists and is unreadable, a symlink, a directory, or empty after comments; a login that is not on it; and an author the forge did not report all refuse. No override reaches it: `PI_ENSEMBLE_ALLOW_UNREVIEWED_MERGE`, `PI_ENSEMBLE_MERGE_AUTHORITY` and `--merge` are all statements about permission and reviews, never about who opened the PR, so none of them clears this gate. A cycle with no recorded base commit is refused too — it cannot show the file was absent at its own base.

**Fix:** Two different fixes, and the refusal tells you which. If the message says the author is not listed, add the PR's author to `.pi/merge-authors` (one login per line; the match is case-insensitive) and re-run the merge — or land the PR yourself. If it says the file could not be read, the file is present and broken: fix or remove it, and note that removing it opts the repository out entirely (see "A repository with no `.pi/merge-authors`"). The file is read at the base commit, so the entry must exist before the cycle's merge step — editing it mid-cycle does not retroactively clear a parked cycle; re-run the cycle once the file is on disk.

### A repository with no `.pi/merge-authors` lands any author

**Symptom:** a `/work` cycle or a lean run merges a pull request whose author nobody chose, and no refusal mentioning an allowlist appears anywhere.

**Cause (by design):** the gate is opt-in. Absence of `.pi/merge-authors` at the base commit is read as "this repository has never named the maintainers whose pull requests an agent may land", so the author gate is not applied and every other gate — authority, evidence, the head check, protected paths, declared gate files — keeps its meaning. `/work` and lean run in repositories that are not this one, including seeded trial repositories that commit only `.pi/work.json`, and an allowlist that opted out by default would refuse every landing there.

**Fix:** commit `.pi/merge-authors` (one login per line) to make the repository opt in. It is a gate file under `.pi/`, so a cycle may not add or widen it itself — an operator commits it, or the cycle runs with `--allow-protected .pi/merge-authors`. Once it exists, it fails closed: an unreadable, symlinked, directory or empty file refuses every merge.

PR: [#2181](https://github.com/trail-openers/pi-rukas/issues/2181)

### A read-only command was refused with merge text

**Symptom:** An agent reading an issue's labels, timeline or comment history — to work out, say, why a cycle was parked — is refused. The command contains no merge, and the refusal talks only about merging and offers the merge override as the remedy:

> merge refused: the merge guard checks only one plain merge command — … Operator override: `PI_ENSEMBLE_ALLOW_UNREVIEWED_MERGE=1`

The three reports are three issues from one project: #244 and #253 (twelve refusals of plain reads between them — issue `view`/`list` reads with `--json`/`--jq` filters, plus `labels` / `timeline` / `events` API reads) and #261 (an installer script held the same way). The guard was active even though the session logged `permission-guard: PI_ENSEMBLE_SANDBOX_MODE=1 — bypassing all tool gating` — it is registered before that short-circuit, so neither sandbox nor trust mode silences it.

**Cause:** the guard is a **trigger**, not a merge parser: a command naming a forge, HTTP client or interpreter **and** a merge word is held to the plain-merge form whether or not it merges anything (see the two exemptions above). A read trips it when a merge word appears anywhere in its text — in a `--jq` filter, in an argument, in a log-file name — because once the trigger fires the command must be the one plain merge form, and a read never is. The refusal text made it worse a second way: it read as a merge refusal whatever had actually been held, and the only remedy it offered was widening the merge safety switch. **An operator who follows that advice to unblock a read weakens merge protection to fix something that was never about merging** — that is the failure this entry exists to stop.

**Now:** the reads in those reports are inert, and a refusal says what it held:

- **Reads are reads.** Each command in the three reports classifies as not-a-merge through one of the two exemptions above, and never reaches the ledger path: `gh api … --jq '{number,title,state,closed_at}'` runs as plainly as `gh issue view 250 --json number,title,state` always did. **Length is not a reason to hold a read either:** the size bound that refuses an unreadably long merge command (`too-large`, #955) applies only to a command that spells a merge word, so a 9 kB `--jq` filter or a changelog pasted into `gh pr create --body` runs. It is not a sandboxing limit — the guard reads no files — and a read whose length does get held is reported as a false hold rather than widened by hand.
- **A refusal names the hold, not a merge.** A classifier refusal ends with `[reason: <code> — <detail>]` naming the shape that was held; a hold rendered by `renderHold` carries that shape as prose (`command held (not a merge): …`) and logs the bare code to the trace line, not a bracket. Only a command that could actually have merged — one the grammar read as a merge and rejected on its flags — is told the accepted merge form. When the held thing is not a merge (`body-indirect`, `brace-expansion`, `not-a-forge-command`, `too-large`), the text names that shape instead and does **not** name `PI_ENSEMBLE_ALLOW_UNREVIEWED_MERGE`: a held non-merge never offers the merge override.

**If a read is still refused:** read the reason code first — it names a shape, not a permission. Then, in order: run the read as its own command, with no chain, pipe or redirection; drop the merge word from the argument, or move the argument to a file; and for a gh verb outside the read allowlist, use the read verb (`gh pr view`, `gh issue view`) rather than the mutating one. **Do not set `PI_ENSEMBLE_ALLOW_UNREVIEWED_MERGE`** — for a read there is nothing to override. If none of that helps, the command is genuinely forge-shaped: the held text names the word the guard stopped on, and the shape it does check is a plain `gh api` GET with no merge word in the filter.

**A command that mentions merge in its arguments is no longer held at all.** The hold now keys on what bash would exec, not on argument text (#2390): a command whose every command word reaches no forge — a `vipune add "… gh pr merge 12 …"` memory write, a `git checkout -b fix/forge-merge-x` branch name, `ls extension/src/forge-merge.ts`, a `bun run scripts/merge-report.ts`, a `python3 scripts/order.py move 12 --why "… merge …"` — answers *not a merge* before the grammar is asked, logs no `merge-guard: HELD` line and spawns no forge or git read. So a refusal for one of those shapes is a **classifier defect to report**, not something to rename around. Four shapes still hold, and each is something that could execute or that the guard cannot tell apart from something that could: a word that can reach a forge or run unread text (`gh`, `glab`, `hub`, `curl`/`wget`/`http`/`httpie`, `xargs`/`parallel`, `npx`/`bunx`/`uvx`/`dlx`, `eval`/`source`/`.`, a code-taking interpreter, a package manager's `install`/`run`), a word the guard cannot read literally (a path, a quoted or `$`-built command word, a shell reserved word like `for`), a command past the 8,000-character size bound, or **a segment that pairs a code-taking flag with a shell or interpreter word** — held whatever its command word is, because the guard reads text and knows only a shell's or interpreter's option set, so `echo ok sh -c 'gh pr merge 1'` and `vipune add bash -c merge` cannot be told apart and both are held. `PI_ENSEMBLE_MERGE_GUARD_COMMAND_WORD=0` restores the pre-#2390 behaviour exactly, which is the knob to set if you want the old over-refusal back rather than a fix to the classifier.

PR: [#1417](https://github.com/trail-openers/pi-rukas/issues/1417)

### A merge was refused: latest lens passed=false / REVIEW_INCOMPLETE although the review reported APPROVED

**Symptom:** `gh pr merge` is refused because the branch's latest lens entry says `passed: false, detail: "REVIEW_INCOMPLETE", round: 1` — but the hand-run `dispatch_lens_review` you just completed reported `APPROVED`. Inspecting `.git/review-ledger.json` shows the genuine entry is missing or shadowed by a `REVIEW_INCOMPLETE` row written at a nearly-identical timestamp (12–17 ms apart, same `patchId` / `headSha`).

**Cause (#1069):** Two independent writers could race on the same ledger file. The primary one was the offline smoke suite itself: tests that drive `runLensReview` / `runAdversarialLoop` with `process.cwd()` (the real worktree, not a temp repo) write their fixture rows through the same `appendLedgerEntry` path the tool uses. Because `review-ledger-path.ts` maps every worktree of the clone to the MAIN clone's `.git`, the fixture rows land in the real per-clone ledger — a `REVIEW_INCOMPLETE` row for the branch under test that shadows the genuine entry a few ms later. The secondary one was the `appendLedgerEntry` rename-race fallback: when a concurrent writer won the rename, the loser's fallback re-read the file (now containing the winner's row) and — pre-#1069 — deduped BEFORE pushing the new entry, so both rows survived for the same `(branch, kind)` and the round counter duplicated.

**Fix (shipped):**

1. Every smoke test that can reach `appendLedgerEntry` (directly or via `runLensReview` / `finishLensReview` / `writeLensLedgerEntry` / `runAdversarialLoop` / the lens tool) now self-isolates the ledger via `PI_ENSEMBLE_REVIEW_LEDGER_FILE` (a per-test temp file), a temp git-repo cwd, or a mocked `appendLedgerEntry`. `test-ledger-isolation.ts` enforces this statically and names any non-isolated file as a failure.
2. The race-fallback merge step is extracted into a pure, fs-free helper (`mergeAfterRace` in `review-ledger-merge.ts`) — push the bumped entry first, then dedupe — and is unit-tested directly without mocking `node:fs`.

**Recovery for an existing corrupted ledger:** re-run the lens review on the branch (`dispatch_lens_review` with `base origin/main` + `head <branch>`). A completed round replaces the `REVIEW_INCOMPLETE` row outright — one row per `(branch, kind)` is the ledger's dedupe invariant, so there is nothing left to shadow (the `at`-tie ordering is what decides which row wins when two writes land in the same millisecond). If you also see duplicate rows for the same `(branch, kind)` (the pre-fix race-fallback symptom), delete the older row from `.git/review-ledger.json` by hand, then re-run the review.

PR: [#1069](https://github.com/trail-openers/pi-rukas/issues/1069)

### A review reported APPROVED and the merge guard still says "no lens review on file"

**Symptom:** `dispatch_lens_review` (or `adversarial_loop`) completed and reported `APPROVED`, its summary showed the expected verdict, and `gh pr merge` is then refused with `no lens review on file for branch \`<branch>\` (latest: none)`. `.git/review-ledger.json` contains no row for the branch — and no one can say whether the review ran.

**Cause (#1449):** `PI_ENSEMBLE_REVIEW_LEDGER_FILE` relocates the ledger, and `ledgerPathFor` honours it *before* any git call. The var is read on every ledger access and inherited through the process tree, so one stale value makes the writer and the #912 guard agree on the same redirected file — and neither side can notice. Nothing was wrong with the review; the row was simply in a file the guard would never open. The leak that produced it was in the test helpers: `isolateLedger` used to honour an already-set value as its own isolation target instead of minting a fresh private one, so a caller adopted an inherited path, never restored it, and `rmSync`'d a directory it did not own on exit. A hand-run review in a process whose environment inherited such a value wrote its rows to a `/tmp` file while the real ledger sat untouched.

**Fix (shipped):** the misdirection is now *reported*, because it cannot be *detected* from the guard. Both writers (`lens-ledger.ts`, `adversarial-ledger.ts`) compare their resolved path against `cloneLedgerPathFor` — the override-BLIND resolver that always reports the clone's own ledger — and when the override is what moved the path they (a) stamp `writtenTo` on the row they did write and (b) add a `⚠ LEDGER WRITE MISDIRECTED` line to the tool summary naming the file and the var. The write still counts as `recorded: true` — it genuinely succeeded — and the round-cap still spends the round, so a redirect never hands the same round to the next run. The guard's refusal gained the matching distinction: a row carrying `writtenTo` produces `a lens review DID run and recorded its entry at the overridden path \`…\` … unset PI_ENSEMBLE_REVIEW_LEDGER_FILE in the reviewing process and re-run` instead of the plain never-reviewed text. With no write-side provenance it says nothing about a redirect — it does not guess.

`isolateLedger()` now always points at a fresh private temp file, saves and restores the env around its own use, and removes only the directory it created. Honouring an operator's scratch ledger is a separate, explicit call — `adoptLedgerOverride()` — which creates nothing and registers no cleanup. `test-ledger-isolation.ts` asserts a second call cannot inherit the first one's path and that the process's env is what it was before.

**What is NOT this bug:** the four legitimate no-write outcomes (`noReview`, carry, no branch, no patch id) write nothing at all and are worded differently on purpose — none of them mention a path. If the summary has no misdirection line and the ledger has no `writtenTo` row, the review really did not record, and the refusal's own reason says which: `no branch to key the ledger entry on`, or the step the patch id failed at — the mainline or remote could not be resolved, the merge-base failed or does not exist, `git patch-id` failed, or `empty diff: …` (the reviewed tree has no change against its merge-base with the mainline). A lean run's own round never produces that `empty diff`: the step binds the ledger row to the reviewed head, not to the run checkout at its base commit.

**Recovery:** unset `PI_ENSEMBLE_REVIEW_LEDGER_FILE` in the reviewing process (`env | grep PI_ENSEMBLE_REVIEW_LEDGER_FILE` to find it; check the parent shell and any test helper that exported it), then re-run the review so the round is recorded where the guard reads. The redirected file is the record that the review happened — read it to confirm the verdict before re-running. Do not hand-copy a `writtenTo` row into the real ledger: it stamps a path the guard did not write and would be refused as an unbound row.

PR: [#1449](https://github.com/trail-openers/pi-rukas/issues/1449)

### `commit-pr-incomplete-consolidation` — check the plan's `paths:` first

Before assuming a workstream's work is genuinely missing, look at how the plan declared its paths. A qualified declaration — `src/config/data.rs (lines 21-44, function body only)` — used to be split on the inner comma into two fragments with unbalanced parentheses, which nothing downstream could normalise back into a path.

That broke two gates in opposite directions: the plan-time overlap check compared the mangled strings, saw no collision and allowed a fan-out where every workstream edited one file; then the consolidation gate looked for those same mangled strings in the committed diff, never found them, and reported every such workstream MISSING *even after a correct integration*. Two of nine measured cycles halted there. Commas inside parentheses are no longer separators.

If the cap fires for real, the recovery commands now match what the driver itself does — stage inside the worktree first (`git diff HEAD` omits untracked new files), capture with `--binary`, apply with `--3way`. The old advice used `git diff HEAD | git apply --index`, which dropped new files and rejected any second workstream touching the same file.

### A subagent was refused a `git checkout` / `reset --hard` / `clean -f`

Deliberate, and it holds regardless of trust level. A validation subagent once "cleaned up scratch commits" with `git checkout`, wiped an uncommitted deliverable, and then "restored" it by re-applying an older patch — silently reverting two reviewed defect fixes. It was caught only because a diffstat line count looked wrong.

Nothing stopped it at any layer: trust mode (the default on an interactive host) and sandbox mode (the default in a container) both bypass gating entirely, and under strict opt-in the `oo git *` catch-all in `agents.json` allowed it explicitly. So the refusal sits ahead of all three.

The distinction: the permission layers answer *"may this role run git?"* — yes. This answers *"may anything destroy work nobody has captured yet?"* — no. The container fence and the operator's trust both protect the **host**; neither protects the developer's own diff.

**Still allowed**, because they lose nothing: `git checkout <branch>` (git refuses to clobber local edits), `git reset` without `--hard`, `git restore --staged`, `git stash push` (recoverable via `git stash list`), and `git clean -n`.

Opt out with `PI_ENSEMBLE_ALLOW_DESTRUCTIVE_GIT=1`.

### A subagent's git edits landed in the main checkout (`GIT_DIR` inherited)

**Symptom:** a child working in `.worktrees/<id>` reports success, yet its staged files, resets or checkouts show up in the main checkout, sometimes over another session's uncommitted work. Git printed no error.

**Cause:** `GIT_DIR` (or `GIT_INDEX_FILE`, `GIT_COMMON_DIR`, …) was set in the environment pi-rukas was launched from, typically a git hook, `git rebase --exec` or a wrapper that exported it. Git honours these ahead of the working directory. `GIT_DIR` without `GIT_WORK_TREE` takes the index and objects from `GIT_DIR` and the work tree from the cwd, then exits 0 on the wrong tree.

**Fix (#1571):** pi-rukas removes git's repository-location variables from its own process env at activation and from every child it spawns (`extension/src/git-env.ts`), so every git command it runs follows its `cwd`. There is no opt-out: nothing in pi-rukas sets these variables on purpose. If you need a different repository, launch pi-rukas from inside it. Work already lost this way may survive in `git stash list` or in `git fsck --lost-found` on the main checkout; don't run `git gc` until you have looked.
### The queue says a group "did not start"

Not a failure, and not a halt. The driver declined to run that group — usually because a live cycle already owns the issue, but also for a terminal status, a `needs-human-attention` label, or state-file inconsistencies. All five of those return in about a millisecond.

Previously the queue could not distinguish them from a cycle that ran and parked, so it read whatever state file was on disk — which in the interesting cases belongs to the cycle that is *actually running* — took its most recent `cap-hit` as this group's park reason, and recommended `--restart`. Restarting a live cycle wipes its state file and starts a second driver on the same issue, which is the interleaving the claim check exists to prevent. The field report was *"finished — 0 merged, 2 parked"* while both explores were still alive, with `updatedAt` only 1.3 s after `startedAt`.

Two independent guards now: the queue refuses to interpret a state file at all when the driver reports it never started, and `parkReason` separately refuses to call a `running` cycle with a live owner "parked".
### An inactivity kill — read `line(s)` before touching the budget

A kill now reports the shape of the silence, not just the budget:

```
[pi-rukas] killed after 1800000ms inactivity (override: PI_ENSEMBLE_INACTIVITY_TIMEOUT_MS)
  · last output: toolCall 1500s before the kill, after 412 line(s)
```

That number separates two failures a bare cause could not:

- **`0 line(s)`** — the child never spoke at all. A provider stall, an auth failure, or a bad model id. Nothing was produced, nothing is recoverable, and the problem is upstream of the agent. Raising the watchdog changes nothing.
- **a large count** — the child worked and then went quiet. A genuine hang, with real output on disk in its worktree worth recovering before you re-run.

**A `tool-inactivity` kill** is the same watchdog with its in-flight-awareness on: `last output: toolCall in flight: <tool>` means the silence happened *while a tool call was running* — a long bash (a full offline gate, a CI watch) or a tool that genuinely wedged. Its bound is `PI_ENSEMBLE_TOOL_INACTIVITY_TIMEOUT_MS` (default 60 min), separate from the model-silence budget below; the two knobs disable independently (`0` on one does not touch the other).

**A child hung inside one tool call** shows in `dispatch_peek` as `no new turn for <duration>` next to its wall-clock age. A steer cannot reach it — a steer lands only when the current tool call returns — so the action is `dispatch_kill <id>` with the id the peek row or the `[ensemble:slow]` notice printed; that works for adversarial round and lens children (`<run>/<label>`) too, and the waiting step then sees a failed dispatch. Steers no longer postpone the tool-inactivity kill: Pi acknowledges each one on stdout, and those acknowledgements used to count as output, so a child steered at every slow-run level outlived the 60-minute bound.

**`dispatch_kill` answered `Refused`** — the job belongs to a running `/work` driver cycle, which `dispatch_status`, `dispatch_peek` and the `[ensemble:slow]` notice now mark as `owned by the /work driver, not you`. The PM tool kills such a child only with `force: true` (for a hung one; the driver then sees a failed dispatch), and never kills the cycle's own `work-driver` job, whose abort stops nothing. The agent-list `x` is not gated. A PM `dispatch_specialist` / `dispatch_parallel` of `developer` or `ops` with a `cwd` inside `.worktrees/issue-<N>-*` is refused while the cycle for #N is live in that session; `explore` and the reviewer roles are let through, and so is everything once the cycle has ended.

The 30-minute model-silence budget (and the 60-minute tool-inactivity bound) are deliberately sized for the silence shape each owns: model turns at the model-silence budget, long tool executions at the tool-inactivity bound. Raising a wall-clock number to cover a cause you have not identified is exactly the mistake the six per-role timers were deleted for — each was raised twice, and each time the finding was that the number was too small for a *healthy* child.

### Reading a handoff

Every handoff carries three things it previously withheld.

**The review's own findings**, severity-ordered worst-first, with lens, path and line. These used to be replaced by a pointer — *"Review the JSON findings in the state file"* — in the GitHub body, and omitted entirely from the in-chat message. Four measured cycles handed off with CRITICAL findings that nobody read, and the same defects were later rediscovered by hand from the diff. If a round reports issues but records nothing readable, the handoff says *that* rather than staying silent.

**Whether we killed the subagent.** A `timeout` or `inactivity` kill is now named as ours, with its cause. Previously `killCause` and `errorTail` were written to the event and rendered nowhere, so a wall-clock kill was indistinguishable from a crash, a 429, or a provider error — and two perfectly good issues were described to their operator as ambiguous because of it.

**Recovery commands that match reality.** A cycle halting before the branch step has no branch, no worktree and no PR, and no longer receives `git status` / `git push -u origin <branch>`. The predicate is the absence of a branch name, not a list of caps — so a newly added pre-branch cap cannot fall through to the wrong text again.

### The six-pass review said APPROVED but nothing looks reviewed

A lens that exits 0 without calling `report_finding` used to be indistinguishable from one that reviewed carefully and found nothing, so a silent review reported APPROVED. It now reports `REVIEW_INCOMPLETE` unless every lens produced either findings or a closing summary. If you see REVIEW_INCOMPLETE with no obvious failure, check the lens transcripts under `~/.pi/agent/ensemble-runs/<date>/` — a lens that returned only thinking content is the usual cause.

### `NO REVIEW — no changes since the last lens review` right after a round failed

**Symptom.** A lens round ends `REVIEW_INCOMPLETE` — every lens blocked on a missing skills dir, a spawn that died on a provider quota error, or a killed child. Re-dispatching at the same head with no new commit answers `NO REVIEW — no changes since the last lens review (…)` with no verdict, no findings and no fan-out, and only a `full: true` review recovers.

**Cause (fixed).** The incomplete round recorded a row carrying the head it was invoked at — resolved before the fan-out runs — and the next round's delta base was read from that field. A round that ran no lens had made its head look reviewed, so the follow-up resolved an empty delta and answered with the no-review outcome instead of reviewing the branch. An incomplete row now carries the last **completely** reviewed head forward (or none, on a branch that never completed one), and both delta readers skip an `REVIEW_INCOMPLETE` row before they compare heads: the round after a failed one reviews the whole range.

**The escape hatch.** `PI_ENSEMBLE_LENS_INCOMPLETE_FULL=0` restores the old reading, where an incomplete row is the delta base again and a same-head round gets that refusal back. On (the default) is the right setting for anyone who treats review coverage as the point; off is for a host that decides re-reviewing after a failed round costs more than the coverage it lost. The row is recorded and still counts against the incomplete-round cap either way (`PI_ENSEMBLE_LENS_ROUND_CAP`), so a chronically failing lens cannot be re-run for free.

### A lens lane finishes unusually fast, or its report says it ran out of turns

**Symptom.** A lens row reports few findings and its transcript shows the child being steered with lines like `Budget: turn 40 of 40. Report your findings now, then end your turn.` — usually on a small diff, where the lane looks like it stopped early.

**Cause (by design, [#2127](https://github.com/trail-openers/pi-rukas/issues/2127)).** Each lens child is spawned with an **advisory turn ceiling** scaled to the diff it was handed: `min(150, max(40, 10 × ceil(changedLines / 100)))`, counted as added + removed lines of the diff the prompt inlines (`lensTurnCeiling` in `extension/src/lens-turn-ceiling.ts`, computed in `runLensChild`). It exists because lens review was the largest token consumer in a cycle and the cost tracked turns, not diff size — on one measured 24-line diff a lens took 10 turns and 0.37 M tokens while another took 152 turns and 14.6 M, re-deriving a diff that was already in its prompt.

**What the steer does, and what it never does.** At half the ceiling the child is told where it stands; at 80 % it is told *"Report your findings now, then end your turn."* That is all it does. It is `budgetTurns` on the spawn, so it arms the budget-progress steer only: **it never ends a lens**, sets no `killCause`, and creates no `blocked` or `REVIEW_INCOMPLETE` path. **Wall clock stays the only lens-ending bound** — `PI_ENSEMBLE_LENS_BOUND_MS` (30 min, tightened so a round never runs past the review-loop budget), then ended `PI_ENSEMBLE_CHILD_BOUND_GRACE_MS` later. Only the six lens children get it; the adversarial reviewer's spawn options are unchanged.

**If a lane you expected to be thorough reported almost nothing:** the ceiling is advisory, so a lens that reported early had already decided. Check the lane's dispatch via `/runs` — a lane that was *ended* rather than steered says `killed: child-bound` and belongs to the wall-clock entry above (`PI_ENSEMBLE_LENS_BOUND_MS`), not this one.

### Adversarial review silently reports APPROVED for a reply that objected

**Symptom:** the loop prints `Adversarial APPROVED after round N.` — or `Adversarial PASSED WITH FINDINGS` — and the cycle commits, but the reviewer's own reply in the transcript filed findings and closed with `VERDICT: ISSUES_FOUND`. There is **no** infrastructure failure and no warning: the two entries above and below this one are about a verdict that could not be *read*; this one is about a verdict that was read **wrong**, which is why it prints nothing. The review ledger row for that head says `passed:true`.

**Cause:** the reply quoted a verdict after the real one. A reviewer that files its objections, writes `VERDICT: ISSUES_FOUND`, and then illustrates a point with `` `VERDICT: APPROVED` `` in a bullet, a fenced block, a block quote, a table cell, an indented block, or as one of its own brief's four menu lines, was read as approving — the whole-reply matcher takes the **last** match anywhere in the text, and a quotation is text. It is symmetric: a quoted `CRITICAL_ISSUES_FOUND` after a clean `APPROVED` fails a review that passed. It reproduces intermittently because whether a reviewer quotes a verdict line is model- and prompt-dependent. The same class also covered a quoted line whose only decoration was a small indent or a bullet — both read as signatures until the fix wave that closed this entry.

**What the gate does now:** the verdict is read from the reply's **candidate lines**, not from its last match (`extension/src/adversarial-verdict-read.ts`). A candidate is an inline `VERDICT: <value>` or a `### VERDICT` heading with a bare value on the line under it, and **either form must start at column 0** — up to two asterisks of emphasis may touch the token (`**VERDICT:** APPROVED`), nothing else may precede it. Excluded, and reported as excluded rather than silently dropped: any leading whitespace (one space, a tab, or the 4+ spaces of an indented code block), a list marker (`- `, `* `, `+ `, `1. `, `1) `), a `>` block quote, a `|` table row, and anything inside a ``` or `~~~` fence. The last exclusion is a menu **run**: consecutive token lines, with **no blank line between them**, naming two or more distinct values — the brief's own four-line menu echoed back. A blank line closes the run, so an echoed menu, a gap, and then a closing `VERDICT:` reads as that closing line.

The verdict is the last surviving candidate, so a reviewer that muses about one verdict and closes with another is still read as closing with the second. Two consequences worth knowing before you read a verdict as misread: a verdict **indented 4 or more spaces** (for example nested under a list item) reads as **unparsed**, deliberately — it cannot be told apart from a code block quoting one, and the gate refuses rather than guesses; and a reply whose only verdict lines are quotations — or nothing but the brief's own menu echoed back — has no candidate, reads `verdictParsed:false`, and takes the loop's existing no-verdict path: a fix round mid-loop, `incomplete` at the terminal round. **Silence is never a pass**, and a quotation is never a signature.

**If you believe a pass or a rejection was misread:** read the reviewer's own reply in its transcript (`/runs`), and find its last `VERDICT:` **at column 0** — that line is the verdict, whatever appears after it inside quotes, fences, bullets or indents. If the reviewer signed its verdict indented or as a list item, it is not read (see above); re-run the round, or answer with the plain `VERDICT: <value>` line the prompt asks for. The live post-verdict stop that ends a runaway reviewer child has always refused these shapes; this entry is about the loop's own read of the finished reply, and the two are separate readers with separate suites (`extension/src/review-bounds-verdict.ts` vs `adversarial-verdict-read.ts`).

### Adversarial review fails with no readable VERDICT on a large diff

**Symptom:** `adversarial_loop` (or the `/work` adversarial step) reports an infrastructure failure saying the reviewer *"produced no readable VERDICT marker"*, and the transcript shows the child stopping after one or two output tokens with `stopReason: "length"`. Every retry fails identically, so the loop parks without ever reviewing the diff.

**Cause:** the diff was larger than the reviewer's context. Both halves of the loop — the reviewer prompt and the fix-developer prompt — inlined the whole diff verbatim, so a large branch filled the child's context before it could answer. A child that runs out of context emits no verdict, and a missing verdict is (correctly) treated as a review that never happened, so no retry can recover it.

**What the bound does:** each prompt now inlines at most a fixed budget of diff characters. Over the budget the fenced block carries only the head of the diff (cut on a line boundary), and the prompt then continues **after** the closing fence with prose the reviewed diff cannot impersonate: a per-file inventory of the changed files with added/removed line counts (parsed from the diff text itself, so no extra git call runs), and a notice giving the character counts and, when the caller computed the diff from a ref range, the exact `git diff <base>...<head>` command to read the rest in its working directory. The inventory claims only what it can support: it names every file that carries a `diff --git` header and says how many of those bodies are shown in full in the inlined head, how many are cut mid-file and how many are not shown at all; lines the diff attributes to no file (the `/work` driver's merged diff carries `## workstream: <id>` headers and a truncation marker between sections) are counted wherever they appear and the count is printed; a diff with no file headers at all says an inventory could not be built. The rows are capped (the fullest are kept, the rest counted on one overflow line) so a huge branch cannot trade a bloated diff for a bloated table. The command is printed only when both refs are safe to inline — a ref carrying a control character, a line separator or a backtick would escape the prompt's fenced diff block, so in that case the notice keeps its "not available" wording rather than printing it, and a round whose diff re-read FAILED gets no range either. Under the budget there is no notice at all and the prompt is byte-identical to the unbuilt one — the bound only speaks when it cuts. A diff pasted in by the caller has no range to name, and the notice says the rest is simply not available rather than inventing a command. `PI_ENSEMBLE_ADVERSARIAL_DIFF_CAP=0` restores the unbuilt shape.

**If a reviewer still seems to be judging only part of a change:** the notice in its prompt says how much was inlined; re-run the review against a narrower range, or have it read the named files directly.

### A reviewer's code search says "project not found or not indexed" (#2329)

**Symptom:** a lens or adversarial child's `mcp__codebase_memory__*` call fails with `project not found or not indexed`, and the project it passed looks like `tmp-pi-rukas-review-AjkI4F`.

**Cause:** reviewer children run in a throwaway tree under `$TMPDIR` (`reviewer-tree.ts`). That directory has no index, and no indexed root contains it, so a project name derived from the child's own cwd matches nothing.

**Fix:** the child's prompt names the project to use: the reviewed checkout's, or the main checkout's when the reviewed tree sits inside it under `.worktrees/`. That index follows the checkout, not the pinned commit, so the child reads a file when a result disagrees with it. If the child still fails, that checkout is not indexed: index it once with `index_repository`. A reviewer that runs unisolated gets no note.

### A reviewer says it never saw the acceptance criteria

**Symptom:** a lean review's adversarial verdict or a lens finding argues about behaviour the issue's `pi-spec v1` block specified, and the child's own transcript shows it reasoning from the prose only — or it says the issue "does not state" a criterion that is in the issue.

**Cause and what to check first:** the lean review seats receive the issue in two sections — the prose block, bounded like any other issue block with `…(issue truncated)`, and the criteria section, `## The acceptance criteria (pi-spec v1)`, printed in full up to its own 20 000-character cap, past which it says `…(criteria truncated)` — the two markers are deliberately different, so which half was cut is readable off the brief. So the first thing to read is the child's brief: no criteria section at all means the block did not parse. A `pi-spec v1` block is read only when it is the file's only such block, opens with the info string on its own line, closes with a line of backticks, and carries JSON that matches the schema; a second block, an unterminated fence, or a schema mismatch makes it *unreadable to every seat*, not just the reviewer, and the oracle run refuses such an issue. Fix the issue body (`/plan` re-authors it) rather than the review.

**If the block is fine and the criteria section is still missing:** the seat was reached by a caller that renders none — the split belongs to the lean review step, so classic `/work`'s adversarial reviewer and the `adversarial_loop` tool read one bounded block by design, where a long statement can cut the criteria.

### A lens line says `N malformed report_finding call(s) skipped`

Pi validates `report_finding` arguments against the tool's schema and rejects a call missing `severity`, `path` or `title` with `Validation failed for tool "report_finding"` — that text is Pi's, and it names one missing key per rejection. A rejected call records nothing; the lens normally repeats it, so the count beside the lens's findings usually means wasted turns, not a lost finding. To check, compare the lens's `N findings` with what its closing summary lists: a finding in the prose with no matching entry was rejected and never re-sent. Since #1847 a lens has no `Skill Load Status` line at all — the parent puts the skill body in the prompt, so there is no load for the child to report, and the lens's own row ends with `— skill delivered inline (<skill dir>)` instead (after the finding count, e.g. `0 findings — skill delivered inline (code-review-security)`).

### A finding renders as `[MEDIUM (capped: unproven)]`

The harness lowers a lens HIGH to MEDIUM when the finding's claimed reproduction does not hold up (#2040). A HIGH must carry `reproduction: { command, observed }` — the command the lens child ran to demonstrate the failure and the output it saw — and the harness checks `command` against the `bash` calls recorded for **that same lens child**, after collapsing whitespace on both sides. No match, no `command`, or an empty `observed`, and the row comes down to MEDIUM with the marker beside its severity; the finding is kept and rendered, only its blocking power changes. `observed` is a gate and never content — nothing prints it, because it is untrusted child text. `CRITICAL` is never capped, and neither is a `CLAIM_SCAN` row (a deterministic lookup, not a lens judgement); a row the test-path cap already moved is never re-capped, and that cap runs first, so a reproduction cannot rescue a HIGH that cited a test file. The marker rides on the findings-store row and on every surface that prints a severity — the operator summary, the prior-findings block a later round's lenses read, lean's fixer brief, and the residual disclosure — so a capped row is never re-reported as an open HIGH. **If you believe a capped HIGH was real:** the child did not run the check it claimed, or ran it differently from how it spelled it; re-run the review, or accept the finding (`/review` acceptance) if it is a judgement call the harness should not be second-guessing. The rule is printed in the lens prompt beside the severity rubric, so a lens is told it before it files anything.

### `/work` parks at explore saying the spec is underspecified

Two new checks can park here, both because explore did not produce a decision the driver can act on:

- **No deliverables.** `INTENT-VERDICT: proceed` with an empty `### Deliverables` section now parks rather than planning against nothing. Acceptance criteria are *not* required — `proceed-with-assumptions` is the supported path for a defensible gap.
- **No signal at all.** A reply with neither a `## Spec` block nor a legacy `EXPLORE-VERDICT` token parks instead of advancing. On a single-issue cycle the prompt does not ask for the legacy token, so a missing `## Spec` block means the driver has nothing to read.

Revise the issue body (`/plan`) and re-run with `--restart`.

### An explore reply ends on a status line ("Verified. Writing the spec.")

The driver asks that same session once for the two things its reply contract
requires — the `INTENT-VERDICT:` line and the `## Spec` block — before paying for a
fresh child, because the first child already did the investigation and its context
holds the evidence (#2611). Check the state file or the `/work` status: an
`explore-reasked` row says the ask ran and whether it answered, and
`explore-spec-source` names the path that finally produced the spec (`first-reply`,
`reask`, `redispatch`, `artifact`). No `explore-reasked` row at all means the ask was
never reached — the first reply already satisfied its contract, the reply named no
session to resume, or the spawn threw — and only the fresh re-dispatch ran.

### The develop gate fails on missing dependencies, not on the diff

Development happens in a `git worktree`, which contains tracked files only — no `node_modules`, no virtualenv, no vendor tree. If your verify command needs them, it fails for a reason that has nothing to do with the change.

pi-rukas now provisions the worktree: it runs **`.pi/worktree-setup`** if you provide one (the reliable option — put `bun install`, `uv sync`, whatever your project needs, in it), and otherwise symlinks `node_modules`, `.venv` and `vendor` when they exist and are gitignored. Discovery is not limited to the repo root: any depth-1 subdirectory that contains a manifest or lockfile (`package.json`, `bun.lock`, `Cargo.toml`, `pyproject.toml`, `go.mod`, `Gemfile`, …) is scanned for a nested `node_modules` — so a nested-package monorepo provisions without a hook (#481). An **empty** candidate directory is never linked or reported as a useful link, and a project with a lockfile but no findable tree gets a `problem` the branch step traces rather than a silent bare worktree. Build output (`target/`, `build/`, `dist/`) is never shared: concurrent workstreams writing one directory would serialise the fan-out.

A verify failure that looks dependency-caused now says so in the handoff rather than implying the diff is at fault. If you see that, add `.pi/worktree-setup`.

### The `.pi/worktree-setup` hook — contract

The hook is the escape hatch for the inexpressible: anything the symlink allowlist cannot describe (multi-step installs, generated files, environment-specific paths) goes here. The contract the driver makes when invoking it:

- **No arguments, no environment.** The hook is invoked as `sh <repoRoot>/.pi/worktree-setup` and must locate `repoRoot` itself — e.g. `git rev-parse --path-format=absolute --git-common-dir` (git ≥ 2.31), whose parent directory is the main checkout.
- **`cwd` = the new worktree root.** `git worktree add --detach` has just run, so the hook sees a tree of tracked files only.
- **The hook path skips the symlink loop entirely**, including the `.git/info/exclude` write that loop performs. If your hook creates a symlink (say, `ln -s $repo_root/extension/node_modules extension/node_modules`), it must write its own exclude entry to `$GIT_COMMON_DIR/info/exclude`, or the link surfaces as untracked in `git status --porcelain` and `stagePorcelainPaths` stages it into the PR.
- **A non-zero exit is reported as `ProvisionResult.problem`** and traced at the branch step; the cycle continues (a bare worktree is the status quo, not a regression). A hook that cannot provision should exit 0 with a diagnostic to stderr, not fail the cycle. That guidance is about a hook that *cannot* provision (nothing to link, fresh clone), not about a check that *could not answer*: when `git check-ignore` itself fails (exit ≥ 2 — corrupt index, unsafe-directory rejection, git older than 2.31), the hook dies with git's own text rather than reading a git error as "not ignored" and exiting 0 over an un-provisioned tree (#1394). Provisioning still never fails the branch step — the failure is recorded, the cycle continues.
- **`hook-failed` in a `worktree-provisioned` event means the hook exited non-zero, nothing else.** A hook that exited 0 is recorded `hook-ran`; it carries a `problem` when any non-empty, gitignored dependency location the project expects (`node_modules` / `.venv` at the root or in a depth-1 package dir) does not resolve to a non-empty directory in the worktree. A project with no such location and no manifest/lockfile expects nothing, so it carries none. A project whose toolchain keeps dependencies outside the tree (Cargo, Go, Bundler) expects nothing here, so a `Cargo.toml` alone never raises one.

### A cycle is stopped as stalled while the verify gate is still running

**Symptom:** a host that watches the runner's progress stream stops a healthy `/work` cycle in the middle of the develop gate — often around the 90-minute mark — although files in the work tree keep changing and the project's command is plainly still working. The runner's progress stream (the NDJSON lines on its error stream) and the agents' transcript directory are the two signals such a host can watch, and it has no liveness file or API, so a gate that prints nothing for its whole wall clock is indistinguishable from a dead cycle.

**What to look for:** the gate brackets its run on that stream with `verify-started` (before the command starts) and `verify-completed` (when it ends). Between them, the driver writes one `verify-heartbeat` line per `PI_ENSEMBLE_VERIFY_HEARTBEAT_MS` (default 5 minutes; a positive value below 1000 reads as 1000, because each beat rewrites the whole state file) carrying `step`, `command`, `elapsedSeconds` and its own `at`, across the gate's whole span — the compiler canary, the gate-reuse reads, and the per-worktree, consolidated and baseline legs alike. **Only the develop gate beats.** The commit-pr gate and the ci verify-full tier write their `verify-started` and then nothing until the command returns, so a `verify-started` for one of those with no beats after it is the normal shape, not a switched-off beat. So:

- **heartbeat lines, then an end line** — the gate was healthy and finished. The host's bound is what stopped it, not the cycle: raise the host's stall bound above the beat interval, or read the stream as the liveness signal it is.
- **heartbeat lines, no end line** — the gate was still running when something killed the process. A `verify-started` with no `verify-completed` is the documented discriminator for a gate killed by a signal; the beats say how long it had been going.
- **`verify-started` and nothing after, with no beats** — either the beat is switched off, or that run belongs to a gate that never beats (commit-pr, ci: see above). `PI_ENSEMBLE_VERIFY_HEARTBEAT_MS=0` writes no beat and no timer; unset it to put the beats back on the stream. The first beat whose write fails is named on the runner's WARN line with its step and command, which is how a silent beat is told apart from a switched-off one. A gate that found no verify command writes neither the start nor the end at all, which is a different case — nothing ran.

**What a beat is not:** progress, never a verdict. No result, and no end of the run, can be read from one; the run still ends on exactly one `verify-completed`, whose `status` (`success` / `failure` / `skipped`) is the answer — a run killed at its own bound arrives as `failure` with the `verify-timeout:<step>` cap naming the reason. A beat appends to the state file's event log inside that file's own write slot, so it cannot roll back anything the driver persisted while the gate ran; a beat whose write fails is reported once and costs the live line, never the gate, and its timer is unref'd so a beat cannot keep the process alive. See [headless.md](headless.md) → "The stable subset" and [configuration.md](configuration.md) → `PI_ENSEMBLE_VERIFY_HEARTBEAT_MS`.

### Every `/work` cycle on pi-rukas parks at `verify-failed:develop` with a verify timeout (#1146)

**Symptom:** the branch step records `worktree-provisioned` with `outcome: hook-failed` and *"node_modules in the worktree is absent, stale, or empty (source: <repo>/node_modules)"*, and develop parks with *"exceeded its 10-min timeout"* and no specific assertion.

**Cause (fixed):** pi-rukas has two non-empty gitignored `node_modules` — the real tree at `extension/node_modules` and a jiti compile cache at the root. The hook linked only `extension/node_modules`; the post-hook check verified only the first non-empty `node_modules` it found (the root one), so the two disagreed — and a missing nested tree was never checked at all.

**Now:** this repo's hook links both trees (`node_modules` and `extension/node_modules`), the hookless symlink loop links **every** non-empty gitignored `node_modules` at the root and in depth-1 package dirs, and the post-hook check verifies each of those locations. Before running the verify command in a worktree, the develop gate checks the same locations and, if one is missing, fails at once with `<path> missing in <worktree>` instead of running the command into the timeout. The root `node_modules` linked here is Pi's jiti compile cache. **Accepted risk:** processes running in a worktree can now write into the main checkout's jiti cache, and the main Pi process later loads from that cache. Before this fix a worktree had no path to it. Trust mode (same UID, same filesystem access) means a child could already write there by path, so the link widens the reach of a path that was already open rather than granting new access; a worktree child that writes a bad cache entry can affect the next main-checkout run. A worktree provisioned before this fix: run `sh .pi/worktree-setup` in it.

### The plan step re-dispatches saying two workstreams claim the same file

Each workstream gets its own worktree and its own developer, running in parallel, so a file in two `paths` lists means two developers editing it at once — which used to surface much later as a `git apply` conflict at commit-pr. The plan step now catches it and re-plans once. If it persists, the issue probably needs those workstreams merged.

### A long `outOfScope` entry no longer refuses the whole plan call (#1744)

**Symptom (before the fix):** the plan step reports `Validation failed for tool "report_workstream": outOfScope.0: must not have more than 500 characters`, the planner re-reports without the long entry, and the workstream develops with no out-of-scope fence.

**Grep for:** `outOfScope bounded` (one `WARN` line per bounded call and per fold re-cap; it names the workstream, the clipped / cap-dropped / blank-dropped counts, `kept: N/M`, and any fence a clip widened into a directory: `clipped fence now covers docs/legacy/`).

**Now:** `outOfScope` is free text and is BOUNDED, never a reason to refuse the call — an over-long entry is clipped at its last path separator, comma or space at or before `WORKSTREAM_FENCE_MAX` (500), a path list written as one entry is split, duplicates collapse, and past `WORKSTREAM_LIST_MAX` (50) entries the rest are dropped; every one of those is recorded on the workstream (`outOfScopeClipped`) and rendered where the fence is read. Only an entry past the abuse ceiling (20 000 chars) or an array past 500 entries is still refused, and `paths` over `WORKSTREAM_PATH_MAX` (300) is still refused outright.

### A plan parks at `plan-spec-mismatch` saying paths must not have more than 50 items (#1756 part b)

**Symptom (before the fix):** the plan step reports `Validation failed for tool "report_workstream": paths: must not have more than 50 items`, the planner re-reports with a shorter list (or the cycle parks on the mismatch), and the files the plan stopped naming are no longer authorised — the develop scope gate treats them as undeclared fanout.

**Grep for:** `paths bounded` (a `WARN` line only where entries actually collapsed, naming the workstream or fold pass, `N kept`, the duplicates collapsed, and the schema ceiling; the ceiling fold and the port fold each say one line for the whole pass, not one per fold).

**Now:** a crowded `paths` list is never a reason to refuse the call, and there is **no display truncation**. The schema accepts up to `WORKSTREAM_PATH_INPUT_LIST_MAX` (500) declared paths — past that a reply is a runaway loop, not a plan — and `boundPaths` keeps every path (duplicates collapse on the normalised identity, so `src/a.ts (new)`, `**src/a.ts**` and `src/a.ts` are one entry). The develop, corrective and commit prompts print the WHOLE list: a developer cannot stay inside a list it never saw, and the 500-item ceiling is what bounds the prompt's size. Every gate — the fanout denominator, the path-claims registry, `findPathCollisions`, consolidation verification, the fix-pass anchors and the deferred-protected fence — reads the same whole list. A per-entry path over `WORKSTREAM_PATH_MAX` (300) is still refused, as is a glob or a shell character.

### A parallel plan parks at `verify-failed:develop` with a type error no workstream caused alone

**Symptom:** every developer reports success, yet develop parks with a type error such as *"Property 'x' does not exist"* or *"Module has no exported member 'y'"*, and the consolidated tree fails with the same error.

**Cause:** the plan split one change that threads a new value through several files (a new field on a shared type, a new export, and the code that uses them) into parallel workstreams. Each workstream starts from the same base commit and cannot see its siblings' commits, so the half that uses the new symbol does not compile alone, and the halves guessed different shapes for it. The plan-time coupling merge only sees edges that exist at the base commit (shared files, a declared `depends-on`, a file name referenced in the other's files), so it cannot see a symbol the change itself creates.

**Now:** the plan step defaults to one workstream and asks for the change's contract. Each workstream may declare `introduces:` (symbols it creates) and `consumes:` (not-yet-existing symbols it uses); a consumed symbol that a sibling introduces becomes a `depends-on` edge, and the coupling merge folds the two into one workstream. An issue that names an existing commit or PR as the fix (*"fixed in owner/repo#N"*, *"cherry-pick <sha>"*, *"port PR #N"*) is planned as one workstream that applies that change and resolves the conflicts. A plan that declares no symbols is handled as before. `PI_ENSEMBLE_PLAN_CONTRACT=0` turns the derived edges and the port fold off.

If a coupled split still reaches develop, the develop step recovers once: when one workstream's verify fails on a symbol that a sibling adds (by its `introduces:` line, or by an export or field in its own diff), the driver folds the two workstreams into one, rebuilds the consumer on the producer's commit, and re-runs develop. The event log shows a `fence-recovery-started` line naming both workstreams and the symbol. If the merged workstream still fails, the cycle parks and the handoff says the split was already merged. `PI_ENSEMBLE_SYMBOL_MERGE_RETRY=0` turns this off.

**Recovery:** the work is committed in the detached worktrees the handoff lists. If a known-good single commit exists, cherry-pick it onto a fresh branch from the mainline. Otherwise apply the workstream diffs in dependency order (the one that introduces the symbol first), fix the mismatch in one place, and run the full gate once on the combined tree. To avoid the split on a re-run, set `PI_ENSEMBLE_MAX_WORKSTREAMS=1`.

### `/work` parks my issue as "underspecified" but the resolver said it was fine

The handoff quotes its own resolver saying "the intent is clear, no contradictions" and then says the issue does not say enough to build from. Fixed in v0.12.41 — two causes, both in the gate rather than your issue:

- A **blocking open question** used to park a `proceed`. It no longer does; `proceed-with-assumptions` is the supported path for a spec with a defensible gap.
- A **numbered** deliverables list (`1. …`) was invisible to the parser, which read only `-`/`*` bullets. It emptied four spec fields at once.

**Do not reformat your issues.** The theory that deliverables need a `D{N}:` prefix is wrong — ids are assigned automatically, and 0 of 40 real issue bodies were affected by the numbered-list gap.

### A cycle parked at explore right after a timeout

A timed-out explore produced an empty reply, and the driver read that as "explore found nothing to say" — emitting a needs-clarification cap over the dispatch failure. Fixed: a failed dispatch is now classified as the infrastructure fault it is.

### Cycles run one at a time now

`PI_ENSEMBLE_PARALLEL_GROUPS` defaults to 1. Measured across 69 cycles, every autonomous merge ran alone, and concurrent cycles ran ~2.4× slower per role — enough to trip the watchdogs — as well as corrupting each other through the shared repo root. Set the env var if you want the old behaviour. *Superseded:* the default went back to 3 once every workstream got its own worktree and integration a single lock (see "Parallel groups" below), and a small host now lowers it ([configuration](configuration.md) → `PI_ENSEMBLE_PARALLEL_GROUPS`).

### `/work` reports `data provenance: … does not exist in commit …` on a record whose source really was measured

**Symptom:** a develop round fails with `data provenance: <file>: <key> names <path>, which does not exist in commit <oid>`, or the PR body carries a *Unverifiable host provenance* row, and the child that wrote the record insists the file it cites exists.

**Cause:** the develop gate reads every JSON/NDJSON file the diff **adds** at the workstream's pinned commit and requires each value under a provenance key (`source`, `sourceFile`, `sourcePath`, `sources`, `input`, `inputFile`, `resultsFile`, `provenance`, `inputs`) to name a path present **in that commit**. Since #2295 a value that contains whitespace is no longer excused as "prose": it is split and each path-bearing fragment is judged on its own, so a claim buried in a sentence fails the same way a bare path does. The judgement is made against the commit, never the working copy, so a results file that exists only on disk — written by the child and never `git add`ed — reads absent. That is the defect the gate exists for: a child can hand-write a record and synthesise the file it cites from the record's own rows, and a generator that round-trips byte-identically proves only the renderer.

**Fix:** commit the cited source alongside the record. If the source legitimately lives outside the repo (a host path, a URL, a run directory the project does not track), the gate is not failing you — an absolute path, a drive letter, a URL or prose is *disclosed* on the PR body as host provenance this build cannot see, and an unreadable probe is a named *could-not-tell* note. Check the row's reason before assuming a false positive. A file over its 1 MiB read ceiling, or a workstream over 256 unique tokens, is likewise disclosed rather than failed. Set `PI_ENSEMBLE_VERIFY_PROVENANCE=0` to skip the check; only the literal `0` disables it.

When the failure is specifically a **prose** claim — a file named inside a sentence, e.g. `"elapsed_s of widened-results.ndjson ($S/ops/c5-qual) via scripts/run-c5.sh"` — two hatches apply. If the named file genuinely lives in a run directory the project does not track, point `PI_ENSEMBLE_VERIFY_PROVENANCE_ROOT` at that **absolute** directory: a regular file of that name under it (whose realpath stays inside the root) satisfies the claim, which is the one host file the gate will read. If the record's prose cannot be satisfied from the commit at all and you need the pre-#2295 behaviour, `PI_ENSEMBLE_VERIFY_PROVENANCE_PROSE=0` restores the v0.14.85 whole-value walk byte-for-byte; only the literal `0` disables the arm. A claim that merely *looks* like a path is not judged at all: `v1.2.3`, `3.4.5`, `10:30.5`, an email and a bare `README` are prose, and a slashed all-digit fragment like `3/4` is read as a ratio — so a sentence about a version or a percentage does not redden a round. Rows the gate declined to judge appear under the disclosure section whose heading is `## Data provenance (warning — not blocking)` — paste that heading when reporting a row that looks wrong, so the exact gate is identified.

A **green can also carry a row** worth reading. A claim that names no directory (`"elapsed of run.log during the run"`) is answered by BASENAME — any file of that name anywhere in the pinned commit satisfies it — and the pass is disclosed with the tree path that satisfied it, e.g. *judged present because the commit holds `docs/notes/deep/inner/run.log`*. That is a real git answer, not a warning about a broken record: read the path and check it is the file the record actually read. It is deliberately disclosed rather than kept quiet, because a same-named file committed anywhere in the tree buys that pass.

### A develop round fails with `command criteria: the issue's spec carries verify:"command" criteria but no verify.test runner template is configured — the criteria cannot be run, so they are not met`

**Symptom:** develop parks at `verify-failed:develop` with that failure, on a project whose `verifyCmdFor` discovers no verify command.

**Cause:** the issue's `pi-spec v1` block carries criteria whose `verify` is `"command"` — text the pipeline is meant to *run* — and the classic `/work` develop gate now executes them the way the lean engine always has. Executing them needs the project's per-file runner template, `.pi/work.json`'s `verify.test`. With none configured there is no way to judge those criteria, and criteria nobody ran are criteria that are not met, so the step fails rather than passing over them. This is deliberately a blocking failure and not a note: before #2283 the classic path ran none of them and reported the step green.

**Fix:** add `verify.test` to `.pi/work.json` (an argv template with one whole-word `{file}` placeholder, e.g. `"sh tests/run.sh {file}"`). A criterion the tier *refuses* — its `command` is not a plain repo-relative file, or its test file changed since base — is never red; it is disclosed as `command criteria: criterion <id> not run: <reason>`. A moved head under the runs keeps any red the project's runner already observed and discards only the green verdicts. Set `PI_ENSEMBLE_VERIFY_COMMAND_CRITERIA=0` to skip the tier; only the literal `0` disables it.

### A cycle merged even though the full verification failed

**Symptom:** `.pi/verify-cmd-full` fails (typecheck, lint, or a fixture suite) and the cycle still reports MERGED.

**Cause (fixed):** `runCi` emitted `verify-full-status: failure` without a `ci-status`, and `nextStep` had no branch for it, so the cycle fell through the linear `ci → merged`. `ci-status: failure` was always routed correctly to `develop`; its sibling was not. Since the full-verify check is opt-out (`PI_ENSEMBLE_VERIFY_FULL=0` disables it) and this repo ships the command file, it applied to every cycle here.

**Now:** both failure signals route identically — back to `develop` within the retry budget, then to handoff at the cap.

### A `/work` PR title, `/work-lean` merge subject or `/plan` issue title is longer than expected, or has no `type(scope):` prefix

**Symptom:** a PR or filed issue title runs past 72 characters, or a `/work` PR or `/work-lean` squash-merge subject on a repository with plain commit subjects carries no `fix(work):`-style prefix.

**Cause:** by design. A title is never cut: a cut title stops mid-sentence and says nothing about the change. The `/work` title is the spec's own `### Title` (at most 72 characters, re-asked once on the explore session when longer), else the whole issue title. The `/work-lean` PR title is `work-lean #N: ` and the whole issue title, and its squash-merge subject is the whole issue title. A `/plan` title is the caller's `title` (asked for once when it does not fit), else the descriptor's first sentence, whole. The prefix follows the target repository: it is added only when most of the last 20 non-merge subjects at the base commit (`/work-lean`: the repo's `HEAD`) are conventional.

**Fix:** to force the prefix either way, set `PI_ENSEMBLE_CONVENTIONAL_COMMITS=1` or `0` ([configuration](configuration.md)). For a shorter `/plan` title, pass `title` to `start_plan_driver`.

### `/work` refuses a PR number at commit-pr

The gate now requires the PR to be **open** and to have this cycle's branch as its head. Previously it only checked that `gh pr view <N>` did not error, which proved a PR with that number exists — not that it belongs to this cycle. If you see this, the ops reply's `pr:` marker named a PR from a different branch, or one that is already closed or merged. Check `gh pr list --head <branch>`.

### The PR was merged or closed while `/work` was still reviewing it

The driver reads the cycle's PR before lens-review, lens-fix, ci, and before it pushes a lens fix. **Merged** by a person: the cycle ends `merged`, and the terminal line says *merged by someone else during <step>* — the driver merged nothing and pushes nothing further; unpushed work stays in the cycle's worktree(s). **Closed** without a merge: it parks as `pr-not-open:<step>` with a `[pr-not-open]` failure (`verify-failed:<step>` before #1349). If the PR's state cannot be read, the step runs as before. The review's residual findings are posted to the recorded PR number (a merged PR still takes comments); if that fails they go to the issue, and `/work-status` shows a `lens-residuals-post-failed` event saying where they went.

### `/work` on a GitLab project says a check reads GitHub pull requests only

**Symptom:** a cycle on a self-hosted GitLab project halts at commit-pr with *"forge not determined for this repo — cannot open the PR"*, or the handoff / trace says the open-PR pre-flight was skipped because *"the forge is gitlab; the open-PR body lookup reads GitHub pull requests only"* or *"the forge is gitlab; --continue-pr reads GitHub pull requests only"*. Nothing was refused by a policy — the driver could not tell it was on GitLab at all.

**Cause:** the cycle resolves its forge once, from the repo, and every step honours that answer. `PI_ENSEMBLE_FORGE` wins over everything, so an exported `PI_ENSEMBLE_FORGE=github` (or `=none`) in the environment Pi was launched from decides the answer before the repository is ever asked — and a self-hosted instance is unclassifiable without `.pi/forge`: the known-host table names only `github.com` and `gitlab.com`, and the probe that could classify another host is opt-in and off in CI, so the cycle gets `unknown`, which means no forge and no forge calls.

**Fix:**

1. `env | grep PI_ENSEMBLE_FORGE` — if it prints `github` or `none`, that variable is the answer, not the repo. Clear it for the session (`env -u PI_ENSEMBLE_FORGE pi`) or set it to the forge you mean; set it to `none` to turn the forge off on purpose.
2. Write `<project>/.pi/forge` with `type=gitlab` and `host=<the remote's host>`. The `host` must equal the remote's host or the file is not applied: `git remote get-url origin` is what it has to agree with. For that comparison to happen at all the remote has to **parse** — it must carry a hostname and a path of two to five segments, each a plain name (`group/project`, or a GitLab subgroup `group/sub/project`). "Hostname" means a string in the host position of the URL, not one that resolves to a machine: the parser reads the remote, not DNS. A remote outside that range parses to no host, and a config whose host disagrees with a host that never parsed is applied anyway, which is how a cycle ends up with an adapter for an instance its remote never named — the widening does not close that for a real project that simply sits past the bound, so keep the path within five segments if you want the `host=` cross-check to run. Run it through a scheme URL (`ssh://git@host.example.net/group/project.git`) or an scp-style remote (`git@host.example.net:group/project.git`) — both parse; an ssh *alias* spelled bare in the host position of either does not carry a hostname the comparison can use, and leaves the cycle forge-less.
3. `PI_ENSEMBLE_DEBUG=1` traces the resolution with the source that decided it — `env`, `config`, `known-host` or `unknown` — which is how you tell "no remote was read" from "the config's host disagreed with the remote".

Two refusals stay refusals on a correctly-detected GitLab project, and both are the honest answer rather than a bug: the open-PR pre-flight reads the PR **body** for a closing keyword and GitLab's MR list carries no body field, and `--continue-pr` reads GitHub pull requests only. Each names the forge in its reason instead of running `gh`, and the cycle proceeds past the pre-flight (it fails open) — only `--continue-pr` actually caps, as `continue-pr-not-found`.

### `/work` halts at the branch step naming the mainline

The branch step recorded whatever branch `repoRoot` was on, and that value becomes the branch the cycle force-pushes to. If an ops child creates the branch and then returns `repoRoot` to `main`, the cycle would have adopted `main`. It now halts. Re-run with `--restart` after checking `git -C <repo> branch --show-current`.

### A merged PR reported a failed cycle

**Symptom:** `gh` shows the PR merged, the driver shows `step-failed:merged` and hands off; the worktree is not torn down and the checkout is not restored.

**Cause (fixed):** after a successful mechanized merge the driver dispatched role `driver`, which is not a spawnable role, so `spawn.ts` threw `Unknown role: driver`. Work the driver performs itself is now recorded directly via `work-driver-events.ts` rather than dispatched.

### `/work` hit the adversarial cap and handed off with no PR

**Symptom:** the cycle reaches step 5, the adversarial loop runs its three rounds, and the run parks with *"could not reach APPROVED"* — no commit, no branch pushed, nothing on GitHub. The diff is left unstaged in `.worktrees/issue-<n>-*/`, often with green tests.

**Cause (fixed):** the loop exited only on `APPROVED`, so `ISSUES_FOUND` — which `agents-base/adversarial-developer.md` explicitly defines as *"Should address, **not blocking**"* — halted the cycle exactly as hard as `CRITICAL_ISSUES_FOUND`. Measured across 253 loops, 41 of 49 rejections (83.7%) ended on that non-blocking verdict. `MINOR_OBSERVATIONS` was worse: absent from the code's enum entirely, so a reviewer that used it fell through to the `ISSUES_FOUND` default and was reported as having produced no readable verdict.

**Now:** every unresolved verdict still earns a fix round, but at the last round only `CRITICAL_ISSUES_FOUND` blocks. A pass that left findings behind reports `PASSED WITH FINDINGS` rather than `APPROVED`, and those findings appear in the PR body under *"Adversarial review — non-blocking findings"* and in the six-lens review's context. If your cycle still parks here, the reviewer returned `CRITICAL_ISSUES_FOUND` — read the *"What the reviewer objected to"* section of the handoff comment, which now quotes it.

### The adversarial step aborted with "reviewer unavailable: …"

**Symptom:** the handoff reads *"the adversarial gate produced no verdict — reviewer unavailable: provider/transport error: Request timed out. (×2 in a row — not re-dispatched) [cause=provider-severed]"* (or `provider-model-unavailable`, `rate-limited:quota-window`), and the cycle ends with no PR.

**Cause:** the provider, not the change. Every reviewer child died on the same provider error. The loop now stops after two identical failures in a row, does not retry a 404 model or a quota-window 429 at all, and waits out a burst 429's stated delay. Neither the fan-out nor the step router re-dispatches a fault the taxonomy calls final. Before #79 the same outage spawned up to 16 reviewer children and the handoff only said *"dispatch failed twice (retry exhausted)"*. Fix the endpoint or the model id, then re-run `/work`. The develop work is still in the worktree.

### The handoff says `Rounds: 0 of 3` but the loop clearly ran

`reviewRound` is the **lens-review** counter and is legitimately 0 when a cycle dies at step 5 without reaching step 7. It used to be printed under an adversarial cap too, so a loop that ran three full rounds reported zero. Fixed: an adversarial cap now reports its own round count, and the handoff quotes the blocking finding instead of the generic *"the diff still has issues the adversarial-developer flagged"*. Under every other cap the line now names its counter — `0 of 3 review rounds (six-lens review; the adversarial gate ran 1 round(s), last: ISSUES_FOUND)` — so a cycle parked at develop after an adversarial round and its fix pass no longer reads as unreviewed.

### The handoff shows the branch at the base commit, or `0 file(s) modified`, beside "the branch holds the work"

The handoff used to print the **repo root's** `HEAD` on the branch line. A successful pre-handoff consolidation puts the commits on the feature branch and then restores your checkout, so that `HEAD` was the base commit and the branch looked empty. The line now carries the branch's own tip and its distance from the base (`· tip 37d1118a, 1 commit(s) ahead of base`), the comment labels the other value `repo-root HEAD`, and beside committed work the file count reads `N uncommitted file(s)` — it only ever counted uncommitted files. A handoff snapshot written before the `headSha` → `repoRootHeadSha` rename shows no repo-root HEAD line at all; re-run the cycle to refresh it, or ignore the missing line — the branch state itself is unaffected.

### A restarted cycle erased its own history

`/work <n> --restart` overwrites `.pi/work-state/<n>.json`, including the event log of the run you are trying to diagnose. Copy the state file before restarting. The subagent transcripts under `~/.pi/agent/ensemble-runs/<date>/` survive longer but are pruned to the last 20 batches (`runs.ts`); the durable record is `~/.pi/agent/sessions/`, which is not pruned.

## Permissions

### Host-mode pi-rukas is asking me to approve every command

**Symptom:** Running `pi` (host mode, no sandbox) in an interactive terminal: every novel bash / tool call prompts "Allow once / Allow always / Deny once / Deny always". Within a few minutes, dozens of prompts. Unusable.

**Cause:** You have `PI_ENSEMBLE_STRICT_PERMISSIONS=1` set in your shell rc. Trust-mode (no per-call prompts in interactive host) is the default; strict-mode is opt-in.

**Fix:** Unset the var.

```bash
# Check
env | grep PI_ENSEMBLE_STRICT_PERMISSIONS

# Remove from your shell rc (~/.zshrc, ~/.bashrc, etc.) then:
unset PI_ENSEMBLE_STRICT_PERMISSIONS
exec $SHELL -l   # re-source rc
```

Relaunch `pi` — no more prompts. The agent runs as your UID with your credentials; that's the deal in interactive host mode. Use `pi-rukas` (sandbox) if you want confined execution.

PR: [#215](https://github.com/trail-openers/pi-rukas/pull/215)

### Headless `pi -p` hard-denies all novel commands

**Symptom:** `pi -p "do something"` in a script / CI returns immediately with "Tool 'bash' requires approval (no UI available)" for any command not in the role's allowlist.

**Cause:** Headless mode (no TTY) preserves the legacy strict ask-flow with no human to consent → hard-deny. This is deliberate safety: silent rubber-stamping in automation contexts would be worse than failing closed.

**Fix:** Either (a) widen the allowlist in `.pi/permissions.json` for that project, (b) run inside the sandbox where there's no per-call gating, or (c) if you genuinely need an unrestricted automated run, prepend `PI_ENSEMBLE_SANDBOX_MODE=1 pi -p ...` — but understand this disables ALL guard layers and should ONLY be used in a context already sandboxed by other means (Docker, VM).

PR: [#215](https://github.com/trail-openers/pi-rukas/pull/215)

### `pi-rukas-headless` refuses `--merge` or `--sandboxed`

**Symptom:** `pi-rukas-headless work 42 --merge` (or `--sandboxed`) exits 40 with `unknown argument "--merge"`, and the cycle never starts.

**Cause:** deliberate (#1025). Both flags name an escalation a caller must not be able to request. `--merge` is the one authority source that bypasses the policy judge, so a host that could pass it could grant its own cycle permission to merge; `--sandboxed` would claim the container's trust mode from outside the container. Trust is an environment fact the image bakes (`PI_ENSEMBLE_SANDBOX_MODE=1` in `.devcontainer/Dockerfile`), not a request.

**Fix:** nothing to pass. Merge authority comes from the project's `AGENTS.md` read at the cycle's base commit and needs `gh` merge evidence alongside it, so a cycle with neither parks as `awaiting-human-merge` (exit 10) with the PR open — which is the outcome, not a failure to work around. For sandbox behaviour, run the binary inside the image. See [headless.md](headless.md#what-the-runner-refuses-to-accept).

Related (#1666): a child of a headless `/work` cycle no longer denies `ask`-class tools. It runs with interactive trust, so its boundary is the mode-independent guards (destructive git, merge with the review ledger, issue creation, developer push, destructive vipune writes) and the write fence, not `agents.json`. A child of a bare `pi -p` run with no driver still denies `ask`-class tools with `no broker socket — headless deny`, because no cycle stamp is set and there is no human to consent. If a /work child reports that deny, the runner env has `PI_ENSEMBLE_STRICT_PERMISSIONS=1`; unset it to get trust back. `pi-rukas-headless --capabilities` shows the mode in `permissions.workCycles`.

### A developer's write was refused: outside its worktree (write fence)

**Symptom:** A `/work` developer reports that a write was refused with *"Refused: `<path>` — it is outside your write root (`<worktree>`)"*, or the handoff carries a *"Writes refused by the write fence"* section. Before #1655 the same write landed in the repo root and surfaced only at consolidation as a dirty root (issue #353's cycle parked that way, after the whole develop spend).

**Cause:** The developer child is fenced to its worktree. The driver sets `PI_ENSEMBLE_WRITE_ROOT` (the worktree), `PI_ENSEMBLE_WRITE_REPO` (the main checkout) and `PI_ENSEMBLE_WRITE_SCRATCH` (the cycle's `tmp/issue-<N>/`) on develop and fix-developer dispatches, and the child-guards companion refuses any write whose resolved path leaves those trees. The target is resolved the way the OS does, so `..` after a symlink climbs from the link's real target. Allowed: the worktree, the scratch dir, the OS temp dirs, and the worktree's own provisioned `node_modules` / `.venv` / `vendor` links (`worktree-provision.ts`), but only where each points at the main checkout's own tree at the same location. A symlink other than those is refused, and so is a look-alike `node_modules` that points at a sibling's tree.

**Fix:** The refusal is the child correcting itself; it does not park the cycle. If the developer's brief asked for a path outside the worktree, fix the brief or the plan's `paths:`. If the write is genuinely legitimate, the escape hatch is `PI_ENSEMBLE_WRITE_FENCE=0` in the operator's shell (it disables the fence for every child in the session). It reaches *writes* only: a deletion outside the child's roots stays refused under the hatch (#2200), and an operator who needs one runs it from the parent session.

**The rule, for the bash side:** the fence judges what it can resolve statically, and refuses what it cannot resolve at a write position. A word with an unresolvable expansion (`$VAR` other than `$HOME`, `~user`, `~-`, a substitution inside the path), a glob (`*`, `?`, `[`), or a brace list (`{../..,src}/x`) is refused where it is written, with the reason. A command that does not lex (an unterminated quote, `$'…'`, or heredoc) is refused whole. A body the shell runs as its own command (`eval`, `sh -c`, `bash -c`, `zsh -c`, `dash -c`) is read as a command when its text is literal, and refused when it is built at run time. Everything else is best-effort, and the repo-root residue detection is the backstop. The fence judges the write tools' paths as Pi resolves them (a leading `@`, `~`), and it follows symlinks as the OS does.

**Not checked (categories, not a list to extend):**
- non-shell interpreter one-liners as WRITERS: `python -c`, `node -e`, `perl -e`, `ruby -e` creating or overwriting a file (their *deletions* are read — see the deletion rule below);
- tools other than `write`, `edit`, `multiedit` and `bash` (MCP filesystem servers, custom tools);
- processes a command spawns (a build tool writing its own outputs, a test runner's temp files);
- the time between the judge and the write (a race with another process that swaps a path);
- parallel tool calls in one turn, each judged on its own.

Also outside the rule: a command name that is itself an expansion, `cd -`, `GIT_DIR` / `GIT_WORK_TREE` set in the environment, and symlinks that `git` checks out from tracked content. The residue detection covers what the fence misses.

**Tools and dependency links:** Dependency links are shared by design: a write through `<worktree>/node_modules` lands in `<repo>/node_modules`, so a `bun install` in the worktree changes the main checkout's dependencies. A temp dir (`TMPDIR`, `/tmp`, `/private/tmp`) is writable through the fence only when it neither holds the repo nor sits inside it or the worktree; `TMPDIR=$HOME` falls back to `/tmp`. A `/work` child's `TMPDIR`, `TMP` and `TEMP` are its own per-spawn dir (the one `PI_ENSEMBLE_CHILD_TMP` names), so its `mktemp` output and its runner's scratch land in the tree the fence allows and the spawn removes (#2241); the shared temp root is not what a child writes into by default. Codemode is covered: a script's `tools.write` is a nested call, and Pi runs nested calls through the same `tool_call` hook.

**Where the count lives:** Each refusal is one line in `<scratch>/write-fence-<pid>.jsonl`. The driver recounts them at each step boundary and at the terminal line, and stores the total as `pipelineState.writeFenceRefusals`. Anything the count cannot account for is kept apart: a log the driver cannot read, a refusal the child could not log (it leaves a `write-fence-unaccounted-*` marker), and a log a `--restart` could not remove. The handoff then says *"Count unknown"* and gives the number (`pipelineState.writeFenceUnreadable`); it is never a silent zero. The count is advisory, not a gate: the scratch dir is child-writable, so a child can delete its own log. A write the hook itself cannot judge (an internal fault, or a path or command that is not text) is refused as *"could not be judged"* and counted like any refusal. A `--restart` clears the logs.

### A child's delete was refused: outside its worktree (#2200)

**Symptom:** A `/work` developer or lens-fix child reports a bash call blocked with *"Refused: it deletes outside your worktree, your scratch dir and your own temp dir. A shared temp root is never a delete target…"*, naming `Allowed roots: …`. `git clean` aimed outside the child's roots is refused the same way, and its line in the log carries the token `(git clean)`. A forcing `git clean` that carries a magic pathspec (`:/`, `:(top)…`, `:(literal)…`) is refused wherever the tree lies, each with its own reason.

**Cause:** deliberate. The deletion rule (`write-fence-deletion.ts`) is a second rule beside the write fence with a **different allowance**: the fence lets a build *write* anywhere under the OS temp dirs, the deletion rule lets a child *remove* only inside its worktree, its cycle scratch dir and its own per-spawn temp dir (`PI_ENSEMBLE_CHILD_TMP`, the directory the spawn already makes for its prompt file). **A child's `TMPDIR`, `TMP` and `TEMP` are that same per-spawn dir** (#2241), so the tools that make scratch (`mktemp`, test fixtures, the runner's own temp files) write where the rule already lets the child delete — a child cleaning up what it made is not refused, and nothing it leaks lands in the root every other run shares. It exists because a develop child that hit a disk-quota error in the operator's shared temp root cleared that root itself — about fifty commands, literal `rm -rf`/`rmdir` paths, a `find … -print0 | xargs -0 -r rm -rf` sweep over thirty name prefixes, and an `rm -rf` of a VCS root kept under it. The write fence refused only the glob and unresolvable forms, because a literal path under the temp root is a legal *write*.

**Fix:** report the failure, do not clear it. A quota or `EDQUOT`/`ENOSPC` error is an environment fact the operator sees and the child cannot repair; say so in the report and let the driver park. Deleting inside the worktree, the scratch dir or the child's own temp dir is untouched by this rule, so clean up *there* — with the shapes the rule can read: literal paths (`rm -rf build`, `rm -rf node_modules`), `find <in-tree path> … -delete`, and `find <in-tree path> … -exec rm …` (judged by the `find`'s start paths *and* by every literal the remover itself names, in every `-exec` clause of the line — only a `{}` is a match rather than a path, so `find <in-tree> -exec rm -rf <outside> \;` is refused wherever the in-tree path lies, while `find <in-tree> -exec rm -rf {} +` runs), and `find <in-tree path> … | xargs rm` (judged by the `find`'s own start paths). A `git clean` is judged by the tree it removes in, read from the `-C`/`--git-dir`/`--work-tree` before the verb where git takes it, and by every path operand after the verb; to clean only the worktree, name no magic pathspec — `git clean -fdx <dir>` with a plain relative path runs. What is refused *even inside* the worktree is a target the command does not name: a glob (`rm -f *.log` — name the files, or let `find` select them), an expansion (`rm -rf $DIR`, `rm -rf $(mktemp -d)` — the value exists only when the shell has run it, so clean a path the command itself spells out), and a remover fed by anything other than a `find` (`ls | xargs rm`, `cat list.txt | xargs rm`). Those are refusals to guess, not to delete: rewrite them with literal paths or a `find` over a named directory. A deletion genuinely needed elsewhere runs from the parent session.

**One asymmetry to know:** a delete through the worktree's provisioned dependency link (`rm -rf <worktree>/extension/node_modules`) is refused where the write fence allows the corresponding *write*. Deleting a shared dependency tree is a separate act from writing inside it, and the rule does not allow it: reinstall instead of clearing, or report the need.

**No switch:** neither `PI_ENSEMBLE_WRITE_FENCE=0` (the fence's escape hatch, which stays the answer for *writes*) nor any other variable disarms the deletion rule, and it registers for every child in every mode and role — a reviewer with no `PI_ENSEMBLE_WRITE_ROOT` carries it too. A child with no scratch dir cannot append to the refusal log, so its refusals reach the ungated warn and are declared uncounted: the pinned refusal totals cover fenced children only.

**The one role this rule leaves alone in its own directory:** `ops`. The rule judges the children the driver gave trees to (a fenced develop or lens-fix dispatch) and the ones the driver owns entirely (a reviewer, a lean or a nested child, which have no roots and so may delete nothing). An `ops` dispatch is the remaining role: never fenced, but it works in the operator's checkout and clears build and dependency output there as its job. Its own working directory is a root for this rule and nothing else is — `rm -rf dist`, `rm -rf node_modules` run where it stands, while `rm -rf $TMPDIR/<another run>` is refused by the same hook. The cwd is admitted as a root only while it is a *working* directory: a spawn whose cwd is the temp root (or any directory inside it), `$HOME`, or `/` is refused the cwd outright, because `rm -rf .` in one of those is the damage the rule exists to stop, and the driver sends `ops` to the checkout, so nothing it needs is lost. The role and the temp/home roots are read from the spawn and the OS, not from anything the child controls.

**A shared temp root is refused for its whole subtree, its parent only for the machine's own.** A child standing *in* a temp root reaches the root itself with `rm -rf ..`, so the rule refuses the tree, not just the directory. The ancestor above it is refused the same way for one tree only: the temp root the *process* was started with (`os.tmpdir()`, which is where the spawn layer makes each child's per-spawn dir — the child's own `TMPDIR` names that per-spawn dir, not this root, so a child standing in its own temp root still cannot reach the shared one through the parent), because that parent holds nothing but per-run scratch. A `TMPDIR` pointing at some other tree — a container volume, an operator's `~/scratch/machinetmp` — is refused for its own subtree and its parent is *not*: that parent is an ordinary directory that legitimately holds checkouts, and closing it would silently take the `ops` carve-out above off every checkout under it (the failure this rule had before, on exactly those hosts). `$HOME` and `/` are refused where they stand, never for everything beneath them, for the same reason.

**Not checked (categories, not a list to extend):**
- a script file run by path (`bash sweep.sh`, `bun sweep.ts`) — the rule reads the command line, not the file's contents;
- interpreter call forms the scanner does not name: only `bun -e`, `node -e`/`--eval`/`--print`, `python -c`, `python3 -c`, `perl -e` and `ruby -e` are read;
- a shell body the deletion rule does not read: `eval "…"` and `sh -c`/`bash -c`/`zsh -c`/`dash -c` (with or without a `sudo` in front) are outside it whatever their text. The write fence does read a *literal* one, so a `bash -c` that writes outside the root is refused; a `bash -c` that only deletes is not. A child that needs the delete runs it as its own command, which is also what makes it judgeable;
- an interpreter that shells out (`python -c 'import os; os.system("rm -rf …")'`, `node -e 'require("child_process").execSync("rm -rf …")'`) is read as an interpreter call, not as the shell command it runs, and no removal verb of the inner language is in that call's vocabulary;
- `rsync --delete` and `mv` of an outside tree into the worktree: neither is a remover this rule reads (`rsync` is not in its command set, and a `mv` source is the write fence's business, not the deletion rule's);
- a command name that is itself an expansion. A wrapper in front of a remover does not hide it: the rule reads a wrapper segment from its raw words and judges the first word after the wrapper that names a command it owns (`rm`, `rmdir`, `unlink`, `shred`, `find`, `git`, or a tabled interpreter), whatever options stand in front of that word, so `sudo rm -rf …`, `watch -q rm -rf …`, `env -S rm -rf …` and `strace -p 1 rm -rf …` are each judged as the `rm` they exec. Nothing is reasoned about what an option takes, so a wrapper that runs only an ordinary program is not a deletion (`nice -n 5 make`, `nohup ./scripts/build.sh`, `strace -p 1 ls`, `watch -q git status`) and an owned name that is merely an argument to one stays unjudged (`env VAR=1 echo rm file`). The conservative cost is accepted: an owned name that sits where a wrapper's option swallowed something is judged wherever it points, so `env VAR=1 echo rm <outside>` is refused as the `rm` of that path;
- an interpreter body whose delete target is assembled at run time is *refused*, not judged; so is a `find` whose victims live in a tree the command never named (`find -exec rm {} +` with no start path). A `find <paths> … -exec rm …`, a `find <paths> … -name 'p*' -delete`, and `find <paths> … | xargs rm` are judged by those start paths — and **every** `-exec` clause's remover operands are judged as well (`find` runs each action it is given, so a clause chained behind a silent one is judged too, not skipped) — refused when they lie outside the roots, allowed inside. The `xargs` replacement placeholder is read as a match and not a path in every spelling (`-I{}`, `-I {}`, `-i%`, the bare BSD `-i`, and no `-I`/`-i` at all, where xargs substitutes its own `{}`), so those lines fall through to the `find`'s start paths too; and because a pipe carries *every* match, a `find` that feeds one is judged by its start paths even when the remover also names a literal of its own — an in-tree literal does not launder a sweep of a tree the `find` walks.
- a deletion performed by a process the command spawned.

### A child's `kill -1`, `killpg(1)` or `pkill -u` was refused (#2381)

**Symptom:** A child (any role, any mode) or the parent reports a bash call blocked with *"Refused: this command signals every process of your uid …"*. The command carried a `kill` whose target is `-1` (`kill -TERM -1`, `kill -- -1`, `kill -9 -1`), a `pkill`/`killall` scoped by user (`-u`, `-U`, `--uid`, `--euid`, `--user`), a `killall5`, or an interpreter call such as `os.killpg(1, 15)`, `os.kill(-1, …)`, `process.kill(-1)` or perl's `kill TERM => -1` — in a `-c` body, a heredoc, a `bash -c`/`eval`/`env -S` body or a `find -exec` action. A negative `kill` target the guard cannot read (`kill -TERM -$PGID`) is refused too.

**Cause:** deliberate. On Linux `killpg(1, sig)` is `kill(-1, sig)`: the signal goes to every process of the uid, not to init's group. A child runs as the operator's own uid with an unfenced bash, so before this guard a reviewer probing a target project's process-group kill with `1` as a stand-in pid terminated the operator's terminal server, the user manager, every sibling agent on the host and the `/work` driver that dispatched it — three times in two days. No agent task needs a uid-wide signal. The guard (`broadcast-kill-guard.ts`, predicate in `bash-broadcast-kill.ts`) sits in the shared mode-independent block, so it is registered in trust, strict, headless and sandbox mode alike, in every child and in the parent.

**Fix:** signal the pid or the process group you started yourself, by literal number (`kill -TERM 1234`, `kill -TERM -- -1234`, `os.killpg(os.getpgid(p.pid), 15)`). A probe that needs "a pid that is not mine" uses a pid it spawned for the purpose, never `0`, `1` or `-1`. `kill -1 1234` (SIGHUP to one pid), `pkill -P $$`, `killall <name>` and `pgrep -u` stay allowed.

**No switch:** nothing disarms this rule. It is a guardrail against a child's own bad judgement, not a security boundary — a script run by path, or a kill assembled at run time inside an interpreter, is outside it; the complete fence is a PID namespace or the sandbox.

### A child's `pi-rukas-headless work …` was refused (#2797)

**Symptom:** A child (any role, any mode) reports a bash call blocked with *"Refused: `<program> <verb>` runs the headless <verb> driver from a child's own shell …"*, naming the project manager's tool for that verb (`start_work_driver`, `start_plan_driver`, `start_research_driver`, `start_lean_driver`, `agents_md_run`, `dispatch_lens_review`; `wiki` names none, because there is no project-manager tool for it). The command ran `pi-rukas-headless <verb> …` (any path spelling), a runner (`bun` / `node` / `nodejs` / `tsx` / `ts-node` / `deno`, or `npx` / `bunx` / `pnpm dlx` / `yarn dlx` with their `run` / `x` / `exec` / `dlx` subcommands and loader flags such as `--import`, `-r`, `--loader`, `--preload`, `--tsconfig`) on the `headless/cli.ts` entry, or `pi-rukas run <verb> …` — directly, or behind `env` / `env -S` / `timeout` / `gtimeout` / `nohup` / `sudo` / `doas` / `xargs` / `nice` / `ionice` / `stdbuf` / `time` / `setsid` / `watch` / `command` / `builtin` / `exec`, an `oo` prefix, a `VAR=` assignment, a `cd … &&` chain, or a payload another program runs: a `bash -c` / `sh -c` / `zsh -c` / `dash -c` / `ksh -c` / `bash -lc` / `eval` / `script -c` / `su -c` body, a `find … -exec CMD … ;` body, or a `parallel 'CMD' ::: …` template. Bin names are matched case-sensitively, so an upper-case spelling that names no program on these Linux hosts is not a call.

**Cause:** deliberate. A child has no cycle context and its writes are fenced to its own worktree, so a cycle it starts runs in whatever tree its shell sits in and posts to the real forge. That is not hypothetical: on 2026-12-03 a developer child ran the work driver for an issue number from its shell as a "probe", believing an environment variable would make the run safe (no such variable exists); the cycle completed in the MAIN worktree and posted thirteen false comments, including a handoff, on public issues. The headless-driver guard (`headless-driver-guard.ts`, predicate in the Pi-free `headless-driver-command.ts`) sits in the shared mode-independent block, so it is registered in trust, strict, headless and sandbox children alike, and it is role agnostic — `ops` is judged exactly as a developer is. Shell bodies are followed 12 levels deep; a body nest past that bound is refused on its words (the matcher no longer reads text that deep, so a body still carrying a shell head, a driver front word and a verb word is refused and traced as a nesting-bound refusal), while a call behind a program the guard does not strip is not caught at any depth (`ssh host`, `podman exec`, `docker exec`, `kubectl exec` — the residual list below, at every nesting depth, not just past the bound). A driver flag before the verb does not hide the call (`pi-rukas-headless --json work 5`), and neither does a process wrapper inside a `find -exec` body (`find . -exec sudo pi-rukas-headless work 5 \;`). A `command` the guard cannot read is refused too — a guard whose evaluation throws does not clear the command.

**Fix:** do not run the driver from a child. Report in your final message what you needed a driver to do, and let the project manager start it with its own tool (`start_work_driver` / `start_plan_driver` / `start_research_driver` / `start_lean_driver` / `agents_md_run` / `dispatch_lens_review`). Reads of the build stay open — `pi-rukas-headless --capabilities` and `--help` answer without starting anything — and so does anything that merely names the driver (`echo`, a `grep` pattern, a commit message).

**Operator switch:** `PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER=1` in the operator's own shell registers no hook for the session. The driver's own spawns and its supervisor's re-spawn are exec calls, not tool calls, so they never reach the hook, and the parent session (the operator's terminal, the PM) is unaffected: the parent registration path does not carry this guard. Like its siblings it is a guardrail, not a security boundary. The predicate reads command strings and nothing else, so these pass by design: a call hidden in a script FILE the child wrote; variable indirection or command substitution that builds the program word at run time (`X=pi-rukas-headless; $X work 5`, `eval $X`); `trap` and `coproc` bodies; a single-word payload handed to `watch` or `xargs` (`watch 'pi-rukas-headless work 5'`), the same residual the sibling memory-write guard records for its single-word `watch` body; and a call reached through `ssh`, `docker exec`, a container, or another interpreter's subprocess API (`python`, `node -e`), whose words the child's shell never holds as a command to match.

## Public repository hygiene (#1788)

### An agent's `gh` / `git commit` / `git push` was refused for "private text"

**Symptom:** A tool call is blocked with:

```
Refused: this publish would put private text in a public repository.
A private-denylist entry matched the body (denylist line 4).
```

or, for a push, `the ADDED diff lines of commit 1a2b3c4d (path/to/file.rs) …`. The command
never ran — a `tool_call` hook refuses it before anything is published.

**Cause:** The public hygiene guard (`public-hygiene-guard.ts`) refuses a command whose **public
text** carries a term from the operator's private denylist, or an address/path from its built-in
generic set. It is registered in the mode-independent guard block, so it fires in trust, sandbox,
strict and headless modes alike — the modes where the permission layer is off and would otherwise
check nothing. What it inspects:

| Command | Surfaces |
|---|---|
| `gh issue\|pr\|release create\|edit\|comment\|review` | `--title`, `--body`, `--body-file`/`-F`, `--notes`/`--notes-file` (also inside `bash -c`) |
| `gh api` writing to an `/issues`, `/pulls`, `/releases` or `/comments` path | `-f`/`-F` values, `@file` and `file=` operands, `--input` files |
| `git commit` | `-m`/`--message`/`-F`/`--file` |
| `git push` to a **github.com** remote | the outgoing commits' messages **and** their added diff lines |

The driver's own forge posts bypass the hook (they are in-process execs) and are checked at the
`createForge` seam in `forge.ts` instead; a human `git push` in their own terminal is covered by
`bin/pre-push-hygiene.sh`.

A `git push` whose remote is given as a URL rather than a remote name is judged by the host that URL
names, so a URL-shaped remote does not put the push outside the scan.

**Driver-composed paths are folded before they are checked, and what it judged is what it posted.**
A handoff comment, a PR body or a residual-findings disclosure quotes transcript, worktree and
verify-log paths, and a personal home path is on the guard's own generic list — so without a
rewrite the driver would refuse its own handoff, which is the artifact an operator needs most.
The seam (`public-hygiene-normalise.ts`) therefore collapses the current user's home to `~` and
the repository root to `<repo>` in the text it is about to publish, and then checks the REWRITTEN
bytes, so the text that passed is byte-for-byte the text that goes out. It is applied once, at the
place the body is rendered, and that one string is threaded to every consumer of it — the body
file, the in-process fallback's post, the idempotency comparison against the target's existing
comments, and the recorded event. Applying it at a reader instead would leave those disagreeing,
and the disagreement that bites is the comparison: a comment carrying the folded text compared
against the raw render does not match, and the driver posts a duplicate handoff.

Three rules keep the fold from becoming a hole. Only the CURRENT user's home folds to `~` — a path
under another account is untouched and still refused. The repository and home spellings fold only
when followed by a path separator or the end of the text, so a sibling directory whose name starts
with the repository's (`/srv/myrepo-backup`) is not rewritten into something else. And the
`<!-- pi-rukas: … -->` marker spans a host parses to find and extend a comment are masked out
before any rewrite and restored verbatim, so a marker is never rewritten even when it names a
path; if a body ever carried the mask character, the rewrite is skipped for the whole text rather
than applied inside a marker. `~` and `<repo>` are conventions, not secrets: the fold is applied
to a PUBLIC or unresolvable target only, a positively private repository keeps its real paths (an
operator reading that handoff wants the path it names), and `PI_ENSEMBLE_PUBLIC_HYGIENE=0` turns
the rewrite off together with the check — a fold applied with no check would be a silent content
change. Where the text is not published at all — the chat message, the local `/work-status`
recovery block — nothing is folded.

**Fix (the normal case):** the refusal is correct — the publish really does name something private.
Rewrite the text to describe the thing instead of naming it (`the staging host`, an RFC 5737 address
such as `192.0.2.10`, `/home/dev/` rather than a personal home path). The refusal names a
**denylist line number, a path, or a category** and never the matched term, so open the denylist at
the line it cites to see what matched.

**Setting the list up (the one-time step the installer only points at).** Nothing creates the file
for you, and nothing should — an installer writing into a personal config tree would be doing the
thing the guard exists to prevent, and a cycle that could edit the list could delete its own entry.
So `install.sh` prints one informational line naming the path when the file is absent and moves on;
absent is a supported state. To create it:

```bash
mkdir -p ~/.config/pi-rukas && umask 077 && : > ~/.config/pi-rukas/public-denylist
# edit it: internal hostnames, project code names, addresses, personal paths
chmod 600 ~/.config/pi-rukas/public-denylist
```

Mode `600` because it is a list of the things you are keeping private. **Never commit it**, and keep
each host's copy in sync: the file is per-machine, so a laptop that never received the new line lets
that term through on that machine. `bin/pre-push-hygiene.sh` is the human-side counterpart for a
`git push` you type yourself; install it in your clones if you want the same check outside the agent.

**Where the denylist lives:** `~/.config/pi-rukas/public-denylist`, or `$PI_ENSEMBLE_PUBLIC_DENYLIST`
when set. One term per line, `#` comments, blank lines ignored, literal matches are case-insensitive.
A line beginning `regex:` is treated as a regular expression. The file lives **outside every repository
and outside every worktree** on purpose: a cycle that could edit the list could delete its own entry,
and a list inside the repo would be pushed to the public remote by the very commits it polices. It is
never read at a write position, and its path is never printed.

**The generic set needs no file.** Private IPv4 in `10/8`, `172.16/12`, `192.168/16` and `100.64/10`,
and personal home paths, are refused whether or not the denylist exists — so a fresh install with no
denylist file is not an unguarded install. `192.0.2.0/24`, `127.0.0.1`, `::1` and `/home/dev/` are
exempt, because docs and tests name those.

**Two tiers, on purpose.** A publish (a title, a body, a comment, an inline commit
message) is checked against **both** the private denylist and the generic set. What a
`git push` reads **out of git** — its outgoing commit messages and its **added diff
lines** — is checked against the **private denylist only**: diff bodies legitimately
contain IPs and home paths in test fixtures, and so does a commit message that
describes one ("point the build at 10.1.2.3"), and a guard that refused those gets
switched off, which is the worse failure. The distinction is where the text came from,
not whether it is a message: a `git commit -m` you typed is a publish surface, the
messages an outgoing range already carries are git content.

**Public repositories only.** The guard exists to keep private text out of *public* repositories, so
before it reads a single word of your text it asks which repository the publish writes to, and skips
the whole command when that repository is private. The target is resolved per surface: the remote a
`git push` names (in the directory that push actually runs in), the `origin` remote of the clone a
`git commit -m` runs in, gh's `-R`/`--repo` flag, the `repos/OWNER/REPO` path of a `gh api` endpoint,
or the cwd repository's `origin` — and the driver's own forge posts ask the forge's own slug. The
question is `gh api repos/OWNER/REPO --jq .private`, in argv form, bounded at 10 s and **cached per
repository for the life of the process**, so a thirty-publish fan-out costs one lookup. Only a
positive `true` skips. `false` checks. Anything else — no remote, an unparseable URL, a non-GitHub
host (a GitLab or self-hosted project's visibility is not something `gh` can speak to), no `gh` on
PATH, a network failure, an unknown repository, a lookup that never answered — **checks**, because
for this guard "could not tell" has always meant "not clean". If a private repository is being
refused, that is what the answer was: the lookup could not be made, and `gh api repos/OWNER/REPO
--jq .private` run by hand is how you see why.

**A surface the guard cannot read is refused, never assumed clean.** An unreadable denylist, a
`--body-file` outside the working-directory tree, the OS temp dir and the repository, a body file
over 1 MiB, a git range that fails or hangs: each is a refusal naming what it could not read. The
out-of-root check runs **before** the file is opened, so a file outside the roots is refused on its
path alone and its content is neither read nor quoted. The repository is a root because the /work
driver and its agents write PR and handoff bodies under `<repo>/tmp/issue-<N>/`.

**A wrapper prefix does not put a publish out of reach.** The scan strips the process wrappers
before it looks for a publish verb — `sudo`, `env` (including `env -S`), `timeout`, `nohup`,
`watch`, `xargs`, `exec`, `nice`, `command`, `doas` — together with their option operands (`sudo -u
user`, `nice -n 5`, `watch -n 1`, `xargs -I@`) and any `NAME=value`/`oo` prefix, so `sudo gh pr
comment 3 --body …` is checked exactly as `gh pr comment 3 --body …` is, and the same stripping runs
for the `--body-file` and substitution refusals and for resolving which repository the publish
targets. A publish the stripped view still cannot see — `python3 -c "gh pr comment 3 --body …"`, an
interpreter, or a wrapper the table does not list — is not passed: when the raw command text matches
a publish shape (`gh pr|issue|release create|comment|edit|review`, a `gh api` carrying a field flag,
or a `git` … `commit` with a message flag) and the scan found no surface, the command is refused as a
publish the guard could not see, and the remedy is to run `gh` or `git` directly. A bundled short
cluster is read as getopt parses it — `git commit -am…`, `-qm…` and `-aF…` carry their message in the
rest of the cluster (so `-amq SECRET` commits `q SECRET`), and a `-c`/`-C`/`--reuse-message` commit
whose message comes from another commit is refused as unreadable rather than passed. A `gh`/`git`
invoked by path (`/usr/local/bin/gh`, `./gh`) is normalised to the bare program and scanned; a
symlink installed under a different name is a known residual the guard does not resolve. A glued
FILE flag is read as a file and not as prose — `gh pr comment 3 -Fnotes.md`, `--body-file=notes.md`,
`gh api … -Fbody=@notes.md`, `gh api … --input=@f.json` / `-i@f.json` and `git commit -Fnotes.md`
all go through the same roots test, 1 MiB bound and fail-closed unreadable refusal as their
separate forms, so no glued shape publishes a file's contents unchecked. Finally, a command the
scan recognises as a publish but from which it read neither a text nor a problem is refused
(recognition without evidence), while a publish that names no text flag at all — a bare `git
commit`, `git commit --amend --no-edit` — is left alone, because the guard was never given a text.

**The guard scans GitHub, not every forge.** The publish shapes and the verb tables name `gh` and
`git`; a `glab` publish is not scanned, and non-github.com remotes are not push-scanned (issue
decision 3 puts the forge boundary at github.com). `merge-guard.ts` is the guard that refuses a
`glab mr merge`; nothing else in this area knows glab.

**Escape hatch:** `PI_ENSEMBLE_PUBLIC_HYGIENE=0` disables the guard (only `0`; `false` and `off` are
not off switches) — and with it the host-path rewrite described above, so a disabled guard changes
nobody's text rather than applying a fold no check judged. Set it for one command
(`PI_ENSEMBLE_PUBLIC_HYGIENE=0 gh pr create …`) rather than
in the shell rc — the guard's value is that it runs on every publish, and an rc-level disable is
permanent and silent. The hook logs one `WARN public-hygiene: BLOCKED …` line per refusal; that line
carries a category, a line number and a length, never content.

### A `--body` was refused for "built by the shell" when it contained no substitution

**Symptom:** `gh pr comment 3 --body 'the design mentions $(foo) from the RFC'` is refused with
`this publish could not be checked`, even though single quotes never expand and the guard could
have read every character of it.

**Cause:** deliberate, and the cheaper of two failures. The rule (`public-hygiene-substitution.ts`)
is two independent observations over the WHOLE command — it carries a publish surface, and its raw
text contains an expansion (`$(`, a backtick, `<(`, `>(`, `${`, `$NAME`) — and it looks at no
quotes. An earlier shape modelled quoting instead: tracking quotes, substitution depth, backticks
and where to cut a segment. Review returned nine defects, all of one class — an unquoted backslash,
a `$` or a backtick honoured inside single quotes, a stray `)` driving the depth negative, only the
head of a `&&` chain checked, newlines cut inside quotes. Every one was a publish walking out
unchecked, and every fix was one more character bash treats specially.

**Fix:** pass the text as a file — `--body-file notes.md` (or, for `gh api`, `-F field=@notes.md`),
which the guard reads, bounds and checks properly. Single-quoted literals that merely *mention* a
substitution are the accepted false positive: they are rare, the remedy is one file write, and the
alternative is a quote model with the holes above. Refusing them also keeps the guard consistent
with the shape it has always refused, a single-quoted `$(…)`.

### A `git commit-tree -m` / `-F` was refused as a publish the guard could not see

**Symptom:** A plumbing commit — `git commit-tree <tree> -p <parent> -m "…"`, or the same with
`-F <message-file>` — is blocked with a sentence saying the command looks like a publish but the
public hygiene guard could not see the publish in it, and advising `--body-file`. The message is
plain prose and nothing about it is private.

**Cause:** no longer a cause, and worth knowing because the refusal you used to get was the guard
failing closed on its own blind spot. The commit reader recognised only the plain verb word, and
git's answer for the plumbing form is `commit-tree`; the raw-text backstop matched the same command
anyway, so the reader saw no message while the backstop saw a publish. That pair is a refusal by
design — an unchecked publish is not a clean one — but the command it refused was the one a
developer actually runs. The plumbing verb is now registered positively in `public-hygiene-plumbing.ts`
and its message is read through the same flag grammar `git commit` uses (`-m`/`--message`,
`-F`/`--file`, the glued and the bundled spellings), so a clean message passes and a denylisted one
is refused on its content.

**Fix:** none needed for a clean message. When the refusal instead names a **denylist line** or
says the message could not be read, it is this module's own sentence, and it names the verb, the
cause and the denylist line number — never the term, and never a body file, which the plumbing verb
has no use for. For the unreadable case the shapes are a message on standard input (`-F -`) or a
message lifted from another commit (`-c`/`-C`/`--reuse-message`): pass the message with `-m` on the
command line, or with `-F <message-file>` inside the working directory, and run it again. The tree
and parent operands are object ids and are never read as the message.

### A push was refused but the commits look fine

**Cause:** The scan reads the **outgoing range**, and the range comes from the
command's own REFSPECS, not from what this clone has checked out. `pushRefspecs`
reads the words after the remote (dropping flags, and swallowing the operand of
an option that takes a value as a separate word — `-o`, `--push-option`,
`--repo`, `--receive-pack`, `--exec`), each source is resolved with `git
rev-parse --verify --quiet <src>^{commit}`, and the scan reads those commits'
history minus everything already on a remote-tracking ref: `git log <srcs> --not
--remotes`. So `git push origin some-branch` with HEAD elsewhere scans
`some-branch`, and a commit already on any remote is not re-scanned (it is
already public). `--all`/`--branches`/`--mirror` and `--tags` are listed by
category. A `-d`/`--delete` push, or a refspec with an empty source, publishes no
commits and is scanned clean. A source that does not resolve is a refusal, never
a clean range, and the refusal names the read that failed: `git rev-parse --verify
--quiet <src>^{commit}`, the source it was asked about, the directory it ran in, and
git's exit — with git's own verdict stated plainly on each side of the divide
(`git says the ref is absent` for an exit git reserves for a missing ref, `git could
not be asked` for any other non-zero exit, for a read a harness killed, and for the
exit-0-with-no-object-id case a shim or a wrapper produces, where the refusal also
says in words that there was no non-zero exit and prints what git printed instead).
Before that sentence existed every failed read collapsed into one shared clause, so
the agent had no subcommand, source, directory or exit to act on. Four things it
never does: it never repeats the shared sentence's subject (the read is the subject of
its own clause), it never names a source or a directory the operator's denylist
matches (it prints `a name withheld by the private denylist` instead of the term), it
never uses the body-file remedy that belongs to a publish text, and it never decides
what git meant by reading git's prose — under `--quiet` an absent ref exits 1 with an
empty stderr, the same stderr a probe outside any repository leaves, so the divide
above is drawn from the EXIT SHAPE and nothing here greps for `Needed a single
revision`. Non-github.com remotes are not push-scanned (a private remote is
not the public forge).

**The remote may be a URL, and then the URL is the target.** `git push
https://github.com/owner/repo.git main` names its destination in the command, and no
remote in the clone has anything to say about where those commits go. Both readers of
that slot read the URL, not the clone's `origin`: the scan triggers on the host the URL
names (so a clone whose only remotes are a company forge still has its push to the public
forge scanned), and the visibility question is asked of the repository the URL parses to
— `ssh://`, `git@host:` and `https://` spellings resolve identically. The reverse also
holds: a URL to a host outside the forge boundary is not scanned just because `origin`
happens to point at github.com. A word that looks like a URL and does not parse as one
is a refusal, not an excuse. A bare `owner/repo` in the remote slot is **not** read as a
URL — a refspec may legitimately look like that — and the range still comes from the
refspecs after it, never from HEAD.

The scan runs git in the push's own directory: the tool call's cwd, adjusted for
the shapes that move the git (`git -C <dir>` — wherever it sits, including behind
an `env`/`NAME=value` prefix or an earlier global such as `-c k=v` — and a
`cd <dir> &&` prefix), so a detached-worktree push is not judged against the repo
root's commits. That matters for more than the range: a branch that exists only in
the worktree resolved in neither tree and the push was refused for a source that
could not be resolved, while a scan of the wrong clone could report a clean range
nobody was publishing. `--git-dir`/`--work-tree` are the exception and are refused
by name rather than resolved: `--git-dir` names the git admin directory (or a bare
repository), not a checkout, so the worktree the scan should read cannot be
inferred from it, and guessing the session directory instead would read commits
this push does not publish. Run the push from the repository itself or with `git
-C <dir>`. A `-C` target that is not inside a repository is likewise refused, with
a sentence naming that directory's basename (never its path, and not the basename
at all when the operator's denylist matches it) — never as the timed-out remote
read it used to look like.

**Fix:** `git log --format=%B <srcs> --not --remotes` and read the messages; the
refusal names the short sha and the path, so `git show <sha>` finds the line.
Amend or rebase the offending commit and push again. If the refusal instead says
the range *could not be read*, the cause is the read it names, and the sentence
carries the fact to act on: for a push source, `git says the ref is absent` means
the refspec names a ref this clone does not have (`git <verb> --dry-run` and
`git log -1 <source>` confirm it, and the directory printed is the one git was
asked in — check it against your `-C`); `git could not be asked` means git itself
failed (a non-repository directory, a dubious ownership, a killed or hung git) and
the fix is to make that read work. A range nobody read is not a clean range.

### `bin/pre-push-hygiene.sh` does nothing on a human push

**Cause:** it is not installed. It is a git `pre-push` hook, and git runs hooks from
`.git/hooks/` (or `core.hooksPath`) — placing the file in the repo does not activate it.

**Fix:**

```bash
ln -s "$PWD/bin/pre-push-hygiene.sh" .git/hooks/pre-push
```

It honours the same denylist path and the same `PI_ENSEMBLE_PUBLIC_HYGIENE=0` escape hatch, so a
human and an agent are judged against one list. It reads the pushed range from stdin the way git
hands it to a `pre-push` hook, and it prints locations, never terms.

## Image acquisition

### `./install.sh` takes 10+ minutes (cold local build)

**Symptom:** Running `./install.sh` on a fresh host (or after `docker system prune`) takes 10-30 minutes. Output shows `cargo install vipune`, `cargo install double-o`, `npm install -g ...`, the Rust toolchain compiling.

**Cause:** You're on an `install.sh` from before #219 — pre-#219 the script always built the image locally. Post-#219 it pulls a pre-built multi-arch image from `ghcr.io/trail-openers/pi-rukas:latest`, which publish-image rebuilds on every merge to main — but a build that fails leaves `latest` on its previous image rather than publishing anything, so `latest` can be older than the merge you expect (see the next entry).

**Fix:** Pull the latest pi-rukas repo + rerun install.

```bash
cd ~/.config/opencode/pi-rukas && git pull && ./install.sh
```

The pull should finish in ~10-20s on broadband. If it falls back to a local build, see the next entry.

PR: [#219](https://github.com/trail-openers/pi-rukas/pull/219)

### `ghcr.io/trail-openers/pi-rukas:latest` is stale — installs pull an old image

**Symptom:** A fresh `./install.sh` pulls an image that lacks something recent — `docker run --rm ghcr.io/trail-openers/pi-rukas:latest vipune --version`, or `pip3 show huggingface_hub`, or any file you expect, says it predates the merge you installed from. On GitHub, the `publish-image` runs for those merges are red, while the `gate` job beside them is green.

**Cause:** publish-image pushes only when its build succeeds, and the image build is one step of that job. Any step before the push failing — the vipune build smoke among them — leaves `latest` on the last good image, and every install keeps pulling that one. A green `gate` says nothing about this: the gate never builds the image.

**Fix:** Read the failing job, not the gate: Actions → `publish-image` → the latest red run → `Build and push`. Buildx prints the failing `RUN` and the container's own stderr under it, which names the step. A local `docker build -f .devcontainer/Dockerfile .devcontainer` on the same commit reproduces a build-side failure without waiting for CI, and is the check to run before merging a Dockerfile change. Fix the step, merge, and confirm the next publish-image run is green on **both** architectures before treating `latest` as current — an amd64-only success still leaves `latest` unchanged.

### `docker pull ghcr.io/trail-openers/pi-rukas:latest` returns `denied`

**Symptom:** `./install.sh` reports `Pull failed; building locally from this checkout instead.` Inside that pull attempt: `Error response from daemon: denied` — or `unauthorized`, the daemon's other error string for the same private-package cause.

**Cause:** The GHCR package is private. GHCR container packages default to private regardless of repo visibility — a public GitHub repo does **not** make its package public.

**Fix (if you own the repo):** GitHub → Profile → Packages → `pi-rukas` (owner `trail-openers`) → Package settings → Change visibility → Public.

**Fix (if you don't own the repo, but have a GitHub account):** Authenticate to GHCR with a personal access token that has `read:packages`.

```bash
gh auth token | docker login ghcr.io -u USERNAME --password-stdin
./install.sh
```

PR: [#219](https://github.com/trail-openers/pi-rukas/pull/219)

### Forcing a local build (Dockerfile development)

**When:** You're iterating on `.devcontainer/Dockerfile` and want to test changes before they're merged + republished.

**How:** Pass `--build` to install.sh.

```bash
./install.sh --build
```

Skips the registry pull, builds directly from your checkout. Takes 10-30 minutes cold; uses Docker layer cache on subsequent runs.

## Sandbox launch

### `pi-rukas --help` (or any subcommand) fails: `line N: <dir>/lib-pi-rukas-shell.sh: No such file or directory`

**Symptom:** Invoking `pi-rukas` through a symlink — e.g. the `~/.local/bin/pi-rukas` link that `install.sh` creates, or any other link to `bin/pi-rukas` — fails immediately for **every** subcommand including `--help`:

```
line 36: /Users/you/.local/bin/lib-pi-rukas-shell.sh: No such file or directory
```

**Cause:** `install.sh` symlinks only `bin/pi-rukas` into `~/.local/bin` — the helper `bin/lib-pi-rukas-shell.sh` (a real file in this repo's `bin/` directory, sourced by `bin/pi-rukas`) is not linked. The pre-fix source line (`source "${BASH_SOURCE[0]%/*}/lib-pi-rukas-shell.sh"`) resolved the helper relative to the **unresolved** `BASH_SOURCE[0]`, so via a symlink it looked for the helper next to the link (e.g. `~/.local/bin/`) instead of next to the real script. Under `set -euo pipefail` the failed `source` aborts the script on line 36 before any command runs.

**Fix:** Pull the latest pi-rukas and re-run `./install.sh`. The script now resolves its own real directory once near the top — following any chain of symlinks (absolute or relative targets, builtins + `readlink` + `cd -P`, macOS-portable) — and sources the helper from that resolved directory; `ensure_image` / `rebuild` reuse the same resolution instead of ad-hoc `readlink -f` blocks. Covered by the offline smoke test `extension/smoke-tests/test-pi-rukas-symlink.ts` — absolute symlink, two-level relative chain, direct invocation, and a canary proving the pre-fix line still fails.

```bash
cd ~/projects/pi-rukas && git pull && ./install.sh
pi-rukas --help   # exits 0, no "No such file or directory"
```

**Stopgap note:** if you added a workaround symlink in your home directory at `~/.local/bin/lib-pi-rukas-shell.sh` (a link to the repo's `bin/lib-pi-rukas-shell.sh`) to mask this failure, it can be deleted once the fix is installed — the script no longer needs the helper next to the link:

```bash
rm ~/.local/bin/lib-pi-rukas-shell.sh
```

Issue: [#978](https://github.com/trail-openers/pi-rukas/issues/978)

### `MCP: 0/N servers` — codebase_memory not connected

**Symptom:** Inside `pi-rukas`, the bottom status line shows `MCP: 0/1 servers` (or 0/N). `/mcp` reports no servers connected. Subagents fail any `mcp__codebase_memory__*` tool call.

**Cause:** Pi 1.0.0's built-in MCP reads `~/.pi/agent/mcp.json` (user-level) and `.pi/mcp.json` (project-level, after trust). `install.sh` writes the `codebase_memory` entry into `~/.pi/agent/mcp.json` with `exposure: "direct"` (the seven read-side tools are declared to the model) and `autoEnableCodemode: false` (so the MCP extension does not auto-activate the codemode built-in when a server with codemode exposure connects). If you never ran `./install.sh` (or ran it before pi-rukas shipped the native-MCP wiring in issue #959), the file is missing or empty.

**Fix:** `cd ~/projects/pi-rukas && ./install.sh`. Validate with `jq '.mcpServers | keys' ~/.pi/agent/mcp.json` — should list `codebase_memory`. Also confirm no installed extension registers the `/mcp` command (a lingering pi-mcp-adapter would replace the built-in MCP and silently disable it — `install.sh` now removes the adapter from both `~/.pi/agent/npm/node_modules/` and `~/.pi/agent/extensions/` on re-run). Restart Pi.

PR: [#196](https://github.com/trail-openers/pi-rukas/pull/196)

### `gh issue list` returns "HTTP 401: Requires authentication" inside container

**Symptom:** Inside `pi-rukas`, `gh` commands that hit the GitHub API return 401. Outside the container on the host, the same commands work fine.

**Cause:** macOS `gh auth login` stores the token in Keychain, not in `~/.config/gh/hosts.yml`. The container's bind-mount of `~/.config/gh/` brings the config dir but not the keychain-stored token.

**Fix:** The wrapper extracts the token via `gh auth token` on the host and forwards it as `GH_TOKEN` env into the container. If you're seeing 401, check the host: `gh auth status` should report you authenticated. If you're using a personal access token directly, export it as `GH_TOKEN` in your shell so the wrapper forwards it explicitly.

PR: [#203](https://github.com/trail-openers/pi-rukas/pull/203)

### `glab` commands return 401 "Unauthorized" inside the container

**Symptom:** Inside `pi-rukas`, `glab mr list` / `glab issue list` fails with 401 (or "unauthenticated"), while the same commands work on the host. `gh` in the same container is fine.

**Cause:** GitLab auth in the sandbox is the **host-provided `GITLAB_TOKEN`**, forwarded by the wrapper's ordinary host-env passthrough (with `GITLAB_HOST` for a self-hosted instance such as `gitlab.example.com`). `glab` — unlike `gh` — has no command that prints its stored token, so the wrapper can extract nothing: a `glab auth login` that keeps its token in the host OS keychain never crosses into the container. The glab config dir *is* mounted read-only for continuity, but a config directory is not a credential.

**Fix:** Export the token on the host before launching, so the passthrough forwards it:

```bash
export GITLAB_TOKEN=glpat-…                     # and for self-hosted:
export GITLAB_HOST=gitlab.example.com
pi-rukas
```

Do **not** run `glab auth login` inside the container to repair this — the config mount is read-only, so the write cannot land. Check the host first: `env | grep GITLAB_` should show the token. `GITLAB_CI` is on the wrapper's env blocklist deliberately: a host export of it (a real one, when `pi-rukas` is launched from inside a CI job) would otherwise switch the container's glab to job-token auth. `GITLAB_CI_*` job variables still pass. For **pushing** from the sandbox, use the SSH agent (mounted and forwarded by default) or an HTTPS remote that carries a token — the container has no writable credential store.

Covered by the offline gate `extension/smoke-tests/test-sandbox-glab-config-mount.ts`.

### Custom LLM endpoint on a private hostname returns "connection refused" or "no such host"

**Symptom:** A custom provider (configured in `~/.pi/agent/models.json` with `baseUrl: "http://gateway:8080/v1"`) works from host-mode `pi` but fails inside `pi-rukas`.

**Cause:** The container's resolver doesn't see your `/etc/hosts`, your VPN's DNS, or your home network. The private hostname doesn't resolve.

**Fix:** Set `PI_ENSEMBLE_HOST_ALIASES` before launching — the wrapper ships no default address, so this is the operator's own configuration:

```bash
PI_ENSEMBLE_HOST_ALIASES="gateway:192.0.2.10,db:198.51.100.20" pi-rukas
```

The addresses above are RFC 5737 documentation addresses — use your host's real address.

Comma-separated `name:ip` pairs. The IP must be reachable from the host (the container's network rides the host's stack via Docker bridge). With the variable unset, no `--add-host` is passed and no private hostname resolves inside the container.

PR: [#204](https://github.com/trail-openers/pi-rukas/pull/204)

### Custom provider missing from `/ensemble-model` picker

**Symptom:** `/ensemble-model` inside sandbox shows fewer providers than `/ensemble-model` outside. Your local GPU provider, a private gateway provider, or another custom provider is missing.

**Cause:** Wrapper bind-mounts `~/.pi/agent/models.json:ro` (post-#205). If you're on an older wrapper version, custom providers aren't visible inside the container.

**Fix:** `./install.sh` from pi-rukas repo to refresh the wrapper. If after that the provider's API requests fail with `401`, check that the api key env var is exported in your shell rc — post-#228 the wrapper forwards the full host shell env, so any exported var (regardless of name) reaches the container.

PR: [#205](https://github.com/trail-openers/pi-rukas/pull/205), [#228](https://github.com/trail-openers/pi-rukas/pull/228)

### `MCP error -32000: Connection closed` for env-driven docker MCPs

**Symptom:** `.pi/mcp.json` defines an MCP server like `docker run -i --rm -e DATABASE_URI crystaldba/postgres-mcp` with `"env": { "DATABASE_URI": "${SOME_DB_URI}" }`. Works on host-mode `pi`; fails in `pi-rukas` with `MCP error -32000: Connection closed`. The MCP server process exits within milliseconds.

**Diagnose (inside the sandbox):**

```bash
env | grep SOME_DB_URI   # is the var even visible inside?
```

If empty: the var isn't reaching the sandbox.

**Cause:** Pre-#228 the wrapper only forwarded a curated env subset (`*_API_KEY` / `*_LLM_KEY` patterns + explicit list). Vars referenced in `.pi/mcp.json` env-refs (`${VAR}` / `{env:VAR}`) had to be explicitly listed in `PI_ENSEMBLE_EXTRA_ENV`. Pi's native MCP (or the pi-mcp-adapter on pre-1.0 hosts) interpolated them against the sandbox's env, got empty strings, spawned `docker run -e DATABASE_URI=""`, and the postgres-mcp container exited on invalid URI.

**Fix:** Refresh.

```bash
cd ~/.config/opencode/pi-rukas && git pull && ./install.sh
```

Post-#228 the wrapper forwards the entire host shell env (less a small conflict-blocklist — see [docs/configuration.md](configuration.md), env-vars table). Any var you `export` in your shell rc reaches the sandbox. Verify post-refresh: `pi-rukas shell` → `echo "$SOME_DB_URI"` prints the URI.

PR: [#228](https://github.com/trail-openers/pi-rukas/pull/228)

### `vipune search` returns "Failed to download embedding model … 404"

**Symptom:** Inside `pi-rukas`, `vipune search` errors with `Configuration error: Failed to download embedding model 'BAAI/bge-small-en-v1.5': request error: http status: 404`. Suggests `huggingface-cli download …`.

**Cause:** vipune downloads the embedding model on first semantic-search call. Its HTTP client 404s on the pinned revision (URLs work via `curl` — likely a redirect/User-Agent quirk), so the image pre-fetches it at build time and the entrypoint copies that seed into the cache volume. Both halves of that can go missing: a pre-fetch that fails silently ships an image with no seed, and a named volume mounted over `~/.cache` masks whatever the image did have.

**Fix:** The image pre-fetches the model with `hf download` into `/opt/hf-cache-seed/` and asserts, in the same build step, the files vipune actually opens: `snapshots/<revision>/onnx/model.onnx` and `snapshots/<revision>/tokenizer.json` (each as `test -f` and `test -s`, so a dangling symlink fails) and the `refs/<revision>` file vipune's resolver reads to resolve the pinned revision. A pre-fetch that cannot fetch — or that downloads through the xet transport, whose blobs are symlinks living outside `hub/` — fails the image build rather than shipping an image without a usable model. The entrypoint then copies the seed with `cp -a` into the named cache volume on first start and asserts the same files, each naming the path it could not find, so a seed that will not satisfy an offline search fails the container's boot with a reason instead of surfacing later as this 404. If you're seeing it, your image predates that: `./install.sh` to refresh. Verify the seed is present:

```bash
docker run --rm ghcr.io/trail-openers/pi-rukas:latest ls /opt/hf-cache-seed/hub/models--BAAI--bge-small-en-v1.5/snapshots
```

Should list the pinned revision SHA. If it lists nothing, the seed is missing from your image — the build that produced it predates the assertion, so refresh rather than rebuild the same layer.

PR: [#205](https://github.com/trail-openers/pi-rukas/pull/205)

### Every `vipune` call prints `pthread_setaffinity_np failed … error code: 22`

**Symptom:** `vipune add` and `vipune search` succeed, but first print one `[E:onnxruntime:default, env.cc:374 ThreadMain] pthread_setaffinity_np failed …` line per thread to stderr.

**Cause:** vipune sets no thread count, so onnxruntime sizes its pool to the host's physical cores and pins each thread to one. In a container limited by a cgroup cpuset most of those CPUs are not the container's, and each pin fails. A CPU quota alone (`docker run --cpus`) does not trigger it.

**Fix:** The image sets `ORT_INTRA_OP_NUM_THREADS=1`, which onnxruntime reads itself; an explicit count sets no affinity. Its build smoke step judges vipune by exit status and treats stderr as an error except for onnxruntime's `cpuid_info warning: Unknown CPU vendor. cpuinfo_vendor value: <n>` line, which QEMU emulation makes unavoidable — the tolerance is the whole line, so an error that merely quotes that warning is still an error, and an affinity line reaching that step still fails the build, as does a vipune that exits non-zero whatever it printed. It applies to every onnxruntime program in the container, so product code that needs more threads sets its own count. Outside the image, including images that build vipune from their own recipe, export the same variable. If you see it inside `pi-rukas`, your image predates this: `./install.sh` to refresh.

### "fd not found. Downloading..." / "ripgrep not found. Downloading..." at startup

**Symptom:** First few lines after `pi-rukas` boot show Pi auto-downloading `fd` and `rg` into `~/.pi/agent/bin/`. Adds ~10s of boot time + requires network.

**Cause:** Image is stale (pre-#203). Modern image bakes both binaries in via apt.

**Fix:** `./install.sh` to rebuild. Verify: `docker run --rm trail-openers/pi-rukas:latest which fd rg` → `/usr/local/bin/fd` + `/usr/bin/rg`.

PR: [#203](https://github.com/trail-openers/pi-rukas/pull/203)

## Docker-based MCP servers

### `MCP: Failed to connect to <name>: spawn docker ENOENT` or `MCP error -32000: Connection closed`

**Symptom:** Project-level MCP servers configured in `.pi/mcp.json` with `command: "docker"` fail to connect inside the sandbox. Host-mode `pi` works fine. Pre-#216 the error was `spawn docker ENOENT` (docker CLI missing); pre-#220 it was `MCP error -32000: Connection closed` (CLI present, no socket mounted by default).

**Cause:** Stale wrapper / image. Post-#220 the docker socket is bind-mounted by default — no env-var flag needed.

**Fix:** Refresh.

```bash
cd ~/.config/opencode/pi-rukas && git pull && ./install.sh
```

Then relaunch `pi-rukas` (no env vars) and `/mcp` should show the docker-based MCP servers connected. Spawned MCP containers are siblings on the host's daemon — visible in the host's `docker ps`.

PR: [#220](https://github.com/trail-openers/pi-rukas/pull/220)

### `docker: permission denied while trying to connect to the Docker daemon socket`

**Symptom:** Docker socket is mounted but `docker ps` inside the sandbox returns "permission denied".

**Cause:** The entrypoint's `chmod 666 /var/run/docker.sock` didn't fire — likely an outdated image (pre-#216 entrypoint runs as `vscode`, can't chmod a root-owned socket).

**Fix:** Rebuild the image.

```bash
cd ~/.config/opencode/pi-rukas && ./install.sh
```

Verify post-rebuild: `pi-rukas shell` → `ls -la /var/run/docker.sock` shows `srw-rw-rw-`.

PR: [#216](https://github.com/trail-openers/pi-rukas/pull/216)

### I want a tighter sandbox — disable docker socket access

**Symptom:** You want the pre-#220 isolation where the sandbox can't talk to the host docker daemon.

**Cause:** Docker socket grants root-equivalent host access from inside the sandbox (any process can mount host paths, launch privileged containers, etc.). The default-on behavior accepts this trade-off; the opt-out is for users who don't.

**Fix:**

```bash
export PI_ENSEMBLE_NO_DOCKER_SOCKET=1
```

Note: docker-based MCPs in `.pi/mcp.json` will stop working under this opt-out.

PR: [#220](https://github.com/trail-openers/pi-rukas/pull/220)

## SSH from inside the sandbox

### `ssh remote-host` fails with "Permission denied (publickey)" or "Error connecting to agent"

**Symptom:** Agents inside the sandbox can't `ssh` to remote hosts that work on the host. `ssh-add -l` returns one of:
- *"Could not open a connection to your authentication agent"* — no agent at all
- *"Error connecting to agent: Permission denied"* — the forwarded agent socket exists but isn't usable

Outbound `ssh` then fails with `Permission denied (publickey,...)` even though you have working keys on the host.

**Cause:** Two sub-cases:

1. **Stale wrapper (pre-#220).** The wrapper didn't bind-mount `~/.ssh/` or forward `$SSH_AUTH_SOCK`. Fix: `cd ~/.config/opencode/pi-rukas && git pull && ./install.sh`.
2. **Broken agent forward (pre-#227).** Wrapper attempted the forward but Docker created an empty **directory** at `/run/host-ssh-auth.sock` instead of a usable socket — common on macOS Docker Desktop where the host's `$SSH_AUTH_SOCK` is a launchd-managed path Docker can't bind-mount cleanly. SSH then loops on "Error connecting to agent" even though on-disk keys at `~/.ssh/` would work. **Post-#227 the entrypoint detects this and unsets `SSH_AUTH_SOCK`** so SSH falls back to your on-disk keys cleanly. Refresh with `./install.sh`.

**Diagnose your case (inside the sandbox):**

```bash
echo "SSH_AUTH_SOCK=${SSH_AUTH_SOCK:-<unset>}"
ls -la "${SSH_AUTH_SOCK:-/dev/null}" 2>&1   # should show `srw-` (socket); `drwx` = broken bind-mount
ls -la ~/.ssh/                              # on-disk keys + known_hosts + config
```

**Fix:**

```bash
cd ~/.config/opencode/pi-rukas && git pull && ./install.sh
```

Then relaunch `pi-rukas`. Inside, `ssh-add -l` either lists your forwarded identities (working forward) or reports "Could not open a connection to your authentication agent" CLEANLY (broken forward → fell back to disk keys). `ssh remote-host` should succeed via one path or the other.

**If you have no SSH agent running on the host:** start one before launching pi-rukas so a forwardable agent socket exists:

```bash
eval "$(ssh-agent -s)"
ssh-add ~/.ssh/id_ed25519   # or whichever key
pi-rukas
```

**On-disk keys + UID mismatch (macOS edge case):** the wrapper mounts `~/.ssh/` RO so keys are visible inside, BUT SSH's `StrictModes` may refuse keys whose host UID (501 on macOS) doesn't match the container's vscode UID (1000). Workaround: use ssh-agent (above) — the agent socket bypasses file-perm checks.

**Last-resort manual recipe (pre-refresh or weird host env):** explicit key, bypass any broken agent.

```bash
ssh -o IdentityAgent=none -i ~/.ssh/<your-key> user@host
```

PRs: [#220](https://github.com/trail-openers/pi-rukas/pull/220), [#227](https://github.com/trail-openers/pi-rukas/pull/227)

### I want a tighter sandbox — disable SSH credentials access

**Symptom:** You want the sandbox to have no SSH identities — neither `~/.ssh/` keys nor agent forwarding.

**Cause:** SSH agent forwarding lets the sandboxed agent impersonate any identity loaded in your host agent (push to remotes, ssh into prod boxes, etc.). The default-on behavior accepts this trade-off; opt out if you don't.

**Fix:**

```bash
export PI_ENSEMBLE_NO_SSH=1
```

Note: outbound SSH from inside the sandbox will stop working — including agent operations that ssh to remotes (e.g. `git push` over ssh, deploy scripts).

PR: [#220](https://github.com/trail-openers/pi-rukas/pull/220)

## Web research

### @explore agents are `curl`-scraping web pages instead of using `parallel-cli`

**Symptom:** `dispatch_peek` on a running @explore agent shows it `curl`-ing random pricing/blog pages. Long turn counts (30+) burning hundreds of thousands of tokens. Often returns hallucinated or stale data because pages dynamically render.

**Cause:** The image is stale — pre-#218 the sandbox didn't install `parallel-cli`. Without it, @explore's `parallel-cli search` returns `command not found` and the agent falls back to bare `curl` page-scraping (slow, bot-blocked, often wrong).

**Fix:** Rebuild the image.

```bash
cd ~/.config/opencode/pi-rukas && ./install.sh
```

Verify post-rebuild: `pi-rukas shell` → `which parallel-cli` returns a path; `parallel-cli --version` prints; `parallel-cli search "test"` returns structured results (requires `PARALLEL_API_KEY` exported on host — auto-forwarded by the wrapper).

If you don't have a parallel.ai account, @explore degrades to telling you to set up one. There's no other web-search path baked into the role — webfetch / Context7 are documented as unreliable for real-time data. The `/research` wigolo fallback is no web fallback either: the image does not ship `wigolo`, so a fallback angle reports "wigolo not installed" and the angle is recorded as failed. On a host that installed the `wigolo` CLI itself, the fallback works and `WIGOLO_LLM_API_KEY` chooses a synthesized over a raw brief.

PR: [#218](https://github.com/trail-openers/pi-rukas/pull/218)

## Vision / images

> **Reminder:** Pi attaches a file as multimodal input only when its path is prefixed with `@` (e.g. `@/Users/you/Downloads/foo.png describe this`). Dragging an image into the terminal pastes the path but does NOT add the `@` — you have to type it yourself. Without it, Pi treats the path as plain text and never sends image bytes.

### Image dropped but model never mentions it / treats it as text

**Symptom:** Pasted path appears in the prompt, no error, model's reply ignores the image entirely or describes the path string instead of the image.

**Cause:** Missing `@` prefix. Pi only triggers multimodal attachment for `@<path>` tokens; a bare absolute path is just a string.

**Fix:** Re-send with `@` prefixed. Use `Home` / `Ctrl-A` after the drop to jump to the start of the pasted path, type `@`, submit.

### Dropped image rejected by sandbox-fs-guard

**Symptom:** After dragging an image into the `pi-rukas` session and prefixing `@`, Pi's `read` tool errors with `"Path '/Users/.../Downloads/foo.png' resolves outside the sandbox workspace"`.

**Cause:** The image lives outside the project workspace and outside the wrapper's default image-dir list (`$HOME/Downloads`, `$HOME/Desktop`, `$HOME/Pictures`).

**Fix:** Add the dir to `PI_ENSEMBLE_EXTRA_IMAGE_DIRS` before launching, OR move/copy the image into your project workspace.

```bash
PI_ENSEMBLE_EXTRA_IMAGE_DIRS="$HOME/Documents/screenshots" pi-rukas
```

The wrapper bind-mounts each listed dir RO and tells `sandbox-fs-guard` to permit reads under those roots.

PR: [#213](https://github.com/trail-openers/pi-rukas/pull/213)

### Image attached but model says "I can't see images"

**Symptom:** `@image.png` is included in the prompt, the file exists, but the model response says it can't see / process images.

**Cause:** Pi only routes image bytes to providers whose model entry declares `"input": ["text", "image"]` in `~/.pi/agent/models.json`. Custom OpenAI-compatible providers default to text-only.

**Fix:** Edit `~/.pi/agent/models.json` — add `"input": ["text", "image"]` to the model entry. Built-in providers (Anthropic Claude, OpenAI GPT-4o, Google Gemini) know vision capabilities natively; custom providers need the hint.

```jsonc
{
  "id": "qwen3.6-35b",
  "input": ["text", "image"],   // ← add this
  // ... rest of entry
}
```

PR: [#213](https://github.com/trail-openers/pi-rukas/pull/213)

## Session start

### The brief is missing at session start, or shows `noni: could not read the brief (…)`

**Symptom:** at session start the project brief is missing — the session opens with no direction to work in — or it opens with the single line `noni: could not read the brief (<reason>)` in place of the brief. The session itself runs normally either way.

**Cause:** the project hook `.pi/extensions/noni.ts` runs `noni brief --repo <state root>` once at session start and after each compaction, and prints what it gets. It comes back empty or as that line when:

- `noni` is not on `PATH` (it is an optional prerequisite — see the README table), so the command cannot run at all;
- the project is not trusted in Pi — a project extension in `.pi/extensions/` loads only after you trust the project, so an untrusted clone never runs the hook and never shows a brief;
- the state root has no `noni/` directory in this clone. `.noni-state` is a per-clone private repository, ignored through the clone's own exclude file (`.git/info/exclude`) and never tracked, so a fresh clone simply does not have it;
- `NONI_STATE_ROOT` is exported and points somewhere else — the hook uses it verbatim and does not fall back to the candidates beside the working directory.

**Fix:** install `noni` from the tagged release (README → Prerequisites); trust the project in Pi so the project extension loads; create or clone the state root at `.noni-state` in the project root; unset a stale `NONI_STATE_ROOT`. Hand check from the project root:

```bash
noni brief --repo .noni-state
```

That prints the brief the session should have shown. A clone with no state root is a normal state, not a fault: the hook costs it one line and the session continues.

## Session resume

### `pi-rukas -r` opens the picker but selecting a session does nothing

**Symptom:** `pi-rukas -r` shows the resume picker with sessions listed. Selecting one returns "No session selected" or fails silently. Or: the picker shows sessions from many projects and your specific one is hard to find.

**Cause (pre-#207):** Pi keys sessions by absolute `cwd`. The old wrapper mounted projects at `/workspace`, so sandbox sessions for ALL projects co-mingled in a single `~/.pi/agent/sessions/--workspace--/` bucket. Selecting a session whose original `cwd` was a host path (`/Users/…/projects/foo`) failed to load because that path didn't exist inside the container.

**Fix:** `./install.sh` to refresh the wrapper. Post-#207, the wrapper mounts your project at its host absolute path inside the container — same `cwd` as host mode, so session buckets align. `pi-rukas -r` from any project shows sessions for that project only, and host-mode `pi -r` sessions are visible too (and vice versa).

**Pre-fix sessions:** anything written to `~/.pi/agent/sessions/--workspace--/` before #207 is orphaned in that bucket. To resume one you specifically need, `pi --session <uuid>` from inside the container (it will search across scopes).

PR: [#207](https://github.com/trail-openers/pi-rukas/pull/207)

### Container hostnames change between sandbox runs

**Symptom:** Container names like `pi-rukas-0123abcd-1` appear in `docker ps`. New name each launch.

**Cause:** Wrapper composes the container name as `pi-rukas-<project>-<project-hash>-<run-suffix>`, where the project-hash is a 12-hex `sha256` prefix of the project's absolute path and the 8-hex run-suffix is random per invocation. The project-hash disambiguates DIFFERENT projects (avoiding collisions in `docker ps`). The 8-hex run-suffix disambiguates concurrent sessions in the SAME project. Not a bug.

**Not a fix:** The name doesn't affect functionality — only how containers show up in `docker ps`. `pi-rukas stop` enumerates all containers matching the project's `<base>-*` prefix and stops them. `pi-rukas status` lists all of them.

### `docker: Error response from daemon: Conflict. The container name "/pi-rukas-..." is already in use`

**Symptom:** Trying to start a second `pi-rukas` in the same project errors with a name-conflict from docker.

**Cause:** Pre-#217 the container name was deterministic per project, so two concurrent sessions in the same project collided on `docker run --name`.

**Fix:** Pull + rebuild — `cd ~/.config/opencode/pi-rukas && git pull && ./install.sh`. Post-#217 each `pi-rukas` invocation gets a unique 8-hex run-suffix; concurrent sessions in the same project Just Work.

PR: [#217](https://github.com/trail-openers/pi-rukas/pull/217)

## State + caches

### `pi-rukas prune` warning about volumes "in use"

**Symptom:** Running `pi-rukas prune` errors with `volume is in use` for `pi-ensemble-cache` etc. (volume names keep the historical `pi-ensemble-` prefix for backwards compatibility).

**Cause:** Another `pi-rukas` session is currently running and holding the named `pi-ensemble-*` volume.

**Fix:** Exit running `pi-rukas` sessions (the wrapper uses `docker run --rm` so they're gone on exit) then re-run `prune`. Use `docker ps` to find still-running containers.

### Bind-mounted host state showing up in container as `root`-owned

**Symptom:** Files written by `pi-rukas` end up on the host owned by `root` instead of your user.

**Cause:** This shouldn't happen — the image's `vscode` user has UID 1000, the wrapper does NOT use `--user root`. If you see this, you're likely running an old image (pre-#200) or a custom Dockerfile derivative that switched users.

**Fix:** `./install.sh` to rebuild the official image. Verify: `docker run --rm trail-openers/pi-rukas:latest id` → `uid=1000(vscode)`.

### First sandbox run crashes with `EACCES: permission denied, mkdir '.../.pi/agent/sessions/...'`

**Symptom:** On a fresh host (no `~/.pi/agent/sessions`, `~/.pi/agent/ensemble-runs` or `~/.vipune`), `pi-rukas` crashes at startup with `EACCES: permission denied, mkdir '<mount>/sessions/--<project>--'` (issue #933).

**Cause:** When a host directory is missing, the launcher (`bin/pi-rukas` `build_mounts()`) falls back to a named volume (`pi-ensemble-sessions`, `pi-ensemble-runs`, `pi-ensemble-vipune`). If the image doesn't contain the mount point, Docker creates the new volume owned by `root:root` (mode 755); the entrypoint then drops privileges to `vscode` (UID 1000), which can't write into it. Same class hits the always-on cache volumes (`~/.cache`, `~/.bun`, `~/.cargo`, `/commandhistory`) when the mount point is absent.

**Fix:** `./install.sh` to pull the rebuilt image (v0.12.68+). The image now bakes the mount points in as `vscode`-owned, and the entrypoint repairs an existing root-owned named volume (`chown vscode:vscode`) at boot — but only for targets the launcher passes via `PI_ENSEMBLE_VOLUME_MOUNTS`, so a bind-mounted host directory is never touched. One-time manual repair if you can't upgrade: `docker volume rm pi-ensemble-sessions pi-ensemble-runs pi-ensemble-vipune` (destroys only container-scoped state) and/or `mkdir -p ~/.pi/agent/sessions ~/.pi/agent/ensemble-runs ~/.vipune` on the host so the launcher uses bind mounts instead.

## The operator's git or gh config was changed by a child (#2019)

### `git push` fails with "could not read Username for 'https://github.com'", and `~/.gitconfig` holds an unfamiliar identity

**Symptom:** Pushes from the host start failing with `could not read Username for 'https://github.com': terminal prompts disabled` (or an `invalid username or password` from a credential helper that is no longer configured), and `git config user.name` / `user.email` report an identity you never set. `~/.gitconfig`, `~/.config/git/config`, or the two files under gh's config dir (`config.yml`, `hosts.yml`) were rewritten or deleted, and the gh token is gone.

**Cause:** A spawned child's bash is not read-only, and a redirect to an **absolute** path is invisible to the bash write fence (`write-fence-deps.ts`): a reviewer child can write `printf '[user]\n…' > <home>/.gitconfig` in one command, replacing the operator's identity and removing the gh credential helper. The child env sets `GIT_TERMINAL_PROMPT=0`, so a missing helper fails immediately with exactly that message rather than hanging. Relocating the child's `HOME`/`XDG_CONFIG_HOME` would not prevent it — an absolute path defeats it, and moving `HOME` breaks gh auth, Pi's agent dir, skills, transcripts and the vipune cache.

**Fix:** Nothing to do — the guard in `spawn-operator-config.ts` snapshots those files (gh's two, glab's `config.yml`, and the two git files) before each child spawns (inside both spawn-slot holds, so a queued child cannot snapshot a file another child has in flight) and restores any change in its `finally`, whatever ended the child. The PM-facing async report prints one `VIOLATION: operator-config: <path> modified during the <role> run — restored` line per file, which is the record that a child attempted it; `docs/troubleshooting.md` has no knob to turn it off, and there is no opt-out. Two caveats the design accepts and states: **attribution** — with overlapping children, whichever ends first restores the other's bytes, which is why the line names the file and the role; and **a legitimate operator edit made while a child runs is reverted too** — the warn names the file, so make config edits between dispatches, not during one. A line reading `— NOT restored (<code>)` is the case that needs you: the snapshot could not be put back, so restore that path yourself from a backup or the child's transcript — the create that writes it needs the containing directory writable, which an operator `chmod` or a read-only mount takes away. A restored file comes back as a regular file owned by you with mode `0600`, never through a symlink a child left in its place and never through a directory the child planted, so a `— restored` line means the path is the guard's own file rather than one the child still controls. A file the child made unreadable at the end of the run (a `chmod 000`, or a `rm` followed by `mkdir`) counts as changed, not as untouched: the guard had a baseline for it, so it is restored and reported like any other write. `cannot snapshot <path> (<code>)` means the guard could not read the file to begin with, so it neither protects it nor blames a child for it. Two paths the guard cannot record in the report: a child that makes a path unreadable before the run even starts (the `cannot snapshot` line above), and a child whose run threw — its bytes are still restored, but with no result object to annotate the only record is the `traceWarn` line.

### A review round leaves hundreds of megabytes under the temp directory (#2051)

**Symptom:** A review round ends and the host's temp directory has grown by hundreds of megabytes, or a later child fails mid-run writing into `$TMPDIR` (`EDQUOT`, `ENOSPC`, or a `mkdtemp` that cannot allocate an inode). The PM's async report for that review carries a line for it: `VIOLATION: temp-bytes: 734003200 (allocated) during the code-review-specialist run`.

**Cause:** A reviewer child that probes a claim builds its own fixtures, and nothing removed them. The field case was a PERFORMANCE lens that generated eight synthetic transcript files of a hundred-odd megabytes each under the temp root to measure its own claim about unbounded transcript reads; across a day of reviews that filled a 10 GB temp quota and the next child died with `EDQUOT`. The harness's own temp trees (`pi-rukas-review-*`, the per-spawn role prompt dir, the permission socket, the spawn-slot dir, the type-checker probe dir) are created `0700` and released in a `finally`, so a leak under the temp root is the child's, not the harness's.

**Fix:** Nothing to do for the review itself — the disclosure is the record, and `temp-watch.ts` never deletes another process's files. Act on the line: the total is allocated bytes (`st_blocks * 512`) summed over the temp root the child ran with — every entry the walk reached, which on a quiet root is the whole of it and is what the quota charged, and on a busy shared root is whatever the walk reached before its ceilings — a line ending `— partial walk (<bound>)` says it stopped at its entry or duration ceiling and the real total is **larger** than the number shown. The tail names whichever walk was truncated (the after-walk when both were, the baseline when only it was), and a baseline that stopped early makes the printed delta an over-estimate as easily as an under-estimate — the tail is the reason to go look, not a bound you can subtract. Remove the residue under `$TMPDIR` yourself. Three things the line does not promise, stated rather than left to be discovered: **attribution** — overlapping children share one measurement window, so a concurrent writer's bytes can be counted on the child whose line it is; that is why it reads "during the <role> run" and not "by" it, exactly as the operator-config restore lines above do. A lens or adversarial **retry** is its own window, so bytes left by attempt 1 are inside attempt 2's baseline and can only ever be reported by the attempt that leaves them standing. And **scope** — the walk skips the harness's own trees (matched by owner and mode `0700`, never by name alone, so a child that merely names its own scratch directory `pi-rukas-*` is measured like any other leak — the one shape it can still mimic is a harness-prefixed directory it also owns and leaves at `0700`, which is deliberate mimicry rather than an accident, and is why the prompts' delete-your-directory rule is the other half of this), never follows a symlink, and reports nothing below a 64 MB allocated delta, so a line means the leak is worth acting on; a child that grew a file under a name that already existed is counted here, because this is a byte difference rather than the name-set difference the `$HOME` listing makes. `operator-config: could not measure the temp directory (<code>)` means a walk of that root could not run at all — the baseline's or the after-walk's, which includes the child removing or locking the root as its last act: no figure is trustworthy for that run, not zero and not "clean". The reviewer prompts carry the hygiene rule that keeps this from recurring: one directory made for the run, under 50 MB in total, deleted before reporting.

## A helper child read the operator's forge token (#2638)

### A helper's transcript contains `oauth_token` from `~/.config/gh/hosts.yml`, or its report says it fixed a `gh auth login` failure

**Symptom:** a non-ops child's transcript holds the contents of the operator's `gh` or `glab` config file — `hosts.yml`, or glab's `config.yml` — including its token. The run that produced it often shows the child trying to repair its own forge access first: `gh auth status` answering `HTTP 401: Requires authentication … Try authenticating with: gh auth login`, or `glab auth status` answering `you are not logged into …`, followed by `unset GLAB_CONFIG_DIR`, `echo $GLAB_CONFIG_DIR`, `cat <config file>`.

**Cause:** a helper child never gets a forge login — `child-forge-env.ts` deletes the five token variables and re-points `GH_CONFIG_DIR`/`GLAB_CONFIG_DIR` at a per-child empty directory — but the CLI's *fallback* roots were still readable from its unfenced bash. `gh` and `glab` fall back to `<XDG_CONFIG_HOME>/gh`, `<XDG_CONFIG_HOME>/glab-cli`, then `<home>/.config/…`, and the last arm comes from the passwd entry, not from the child's `HOME`. So deleting the tokens only made the state look broken, and a broken-looking tool invites an agent to go find the file itself. Because the fallback resolves through the passwd home, an implementation that protected only what the child's `HOME` named protected the wrong tree.

**Fix:** nothing to do for a run that predates this — rotate the token (`gh auth refresh-token`, or re-login for glab) and check whether the transcript is shared. The rule is `child-forge-read-guard.ts`, registered with the other mode-independent guards so it runs in trust, sandbox, strict and headless alike:

- The **parent** resolves the protected set once, at dispatch, from its own env and its own passwd entry, and hands the child two harness-owned strings (`PI_ENSEMBLE_FORGE_PROTECTED_PATHS`, `PI_ENSEMBLE_FORGE_PROTECTED_HOMES`). The child resolves nothing: its `HOME` is its own to change, and the field report's move was exactly to change what a variable named. Both travel with the forge strip itself (`child-forge-env.ts`), which is where every child env is built — the dispatch path, the resume-reattach path and each re-ask — so a site cannot hand out an env with no set in it, and the enumeration the tests assert is a source scan (`test-forge-read-env-sites.ts`) rather than a list someone keeps by hand.
- The guard refuses `bash` and `read` calls that name a protected directory in any position — argument, both redirect directions (a `<` input redirect included), `key=VALUE` operand (`dd if=…`), an option value (`git config --file=.config/gh/hosts.yml`, `jq --file=…`, `sort -f…`), a path as the command word, an interpreter's inline program wherever it sits (`python3 -c 'open("…/hosts.yml")'`, `awk 'BEGIN{while((getline l < "…")>0)}'`, `tclsh <<< 'puts [exec cat …]'`), a **heredoc body** (the way a child hands a program to an interpreter), a `file://` URL, the **case-shifted** spelling of a protected root (`.config/GH/…`), the **resolved** spelling so a symlink into the tree is followed rather than trusted, and the **ancestor** directory of a protected root handed to `tar` / `cp -r` / `rsync` — the archive names no protected path and still carries the token out. Because the child's own `HOME` is a scratch tree the harness may have redirected, a leading `~` is expanded against the homes the parent published, not against the child's. A child that re-points `GH_CONFIG_DIR` or unsets `GLAB_CONFIG_DIR` changes nothing the guard sees, because the guard never reads those variables.
- `gh` and `glab` on the child's `PATH` are harness stubs that print the refusal and exit non-zero, so isolation reads as an end rather than an obstacle to repair. Ops is handed neither the stubs nor the rule.
- The operator's glab credential file joins the config snapshot that the spawn takes before a child runs and restores after it (`protectedPaths`, `spawn-operator-config.ts`): a child that overwrote, deleted, or swapped `<glab config dir>/config.yml` for a symlink onto its own tree leaves the operator's file as it was, with one line naming the path and the role on the trace. Like gh's two files, it is one file under the root the resolver names (absolute `GLAB_CONFIG_DIR`, else `<XDG_CONFIG_HOME>/glab-cli`).
- The refusal text never prints the path it refused, and the log line says `(forge config read)`.

Two edges worth knowing. **A child whose spawn carried no protected set** is refused only on calls that could name a config directory (`…/.config/gh/…`, not `gh pr view 5`): a rule that blocked everything would be switched off the first time it broke a dispatch, and a rule that passed everything would be the silent pass it exists to close. **The guard is a guardrail against a child's own bad judgement, not a security boundary** — and the boundary it draws is drawn at the tool call. What it cannot see is what never reaches a hook: a read issued inside a `codemode` script through `node:fs`, a read by a detached grandchild that outlives the child, a path the child assembles at run time out of pieces no word spells, or a credential reached through a descriptor the child already holds. Four classes reach a hook and are still not refused, and are named rather than left to be discovered: a **relative** read whose directory was set by `cd` in an **earlier tool call** (the judge tracks a `cd`, `git -C` or `env -C` inside the command it is judging, not a directory the child moved to in a previous one); a **listing** of a protected root or its parent — `ls`, `find`, `du`, `stat`, `tree`, or a recursive `grep` — which shows names and structure but no file contents, and where only the copy verbs `tar`, `cp`, `rsync`, `scp`, `ditto` and `pax` given an ancestor are refused; a path rooted at **`$PWD`** or built from any other run-time variable, since only `~` and `$HOME` are expanded against the homes the parent published; and a **`~user`** form, which is not expanded at all. A child that names a real binary's absolute path also bypasses the `PATH` stub, exactly as it would bypass any `PATH` trick. None of those is a reason to skip the guard — they are reasons an exposed token is **rotated by the operator** (`gh auth refresh-token`; re-login for glab) as the remedy, not the last resort, and a reason to reach a credential through `ops` when a task truly needs one.

To run one dispatch that must reach the real CLI from a helper (diagnosing an install, mostly): `PI_ENSEMBLE_FORGE_CLI_GUARD=0` hands that child the real CLIs. It does not lift the read guard — for that, dispatch `ops`, which is the role that keeps the login and the only role exempt from the rule.

Detected by `extension/smoke-tests/test-child-forge-read-guard.ts` (the read matrix, the re-pointed env, symlinks in both directions, the passwd-home canary reached by its typed and its resolved spellings, and the mutant that stands the judge down), `extension/smoke-tests/test-forge-cli-guard-wrapper.ts` (the stubs answer, exec nothing, and are absent for ops), `extension/smoke-tests/test-operator-config-guard.ts` (glab's credential file: overwritten, deleted, and symlink-swapped, each restored and reported) and `extension/smoke-tests/test-forge-read-env-sites.ts` (the protected set travels with the strip, and the env-building sites are enumerated by scanning the source).

## Host-wide spawn slots and path claims (#1871)

Owner identity is four space-separated fields — `<host> <pidns> <pid> <starttime>` —
where `pidns` is the decimal inode of `/proc/self/ns/pid` and `starttime` is field
22 of `/proc/self/stat`, each `"-"` where unavailable (macOS has no `/proc`). The
boot id is gone: `/proc/sys/kernel/random/boot_id` is identical on the host and in
every container on it, because they share one kernel, so it separated nothing in
the deployment the identity exists for. A pid probe is consulted **only** when the
hostname and the pid namespace both match the judging process; if they do and both
start times are known, the recorded one is compared against `/proc/<pid>/stat` and
a mismatch is a reused pid. Every other holder — another host, another namespace, a
half-written identity, or a body written before #1871 — is *foreign*, and foreign is
answered as **alive**. That single rule covers spawn slots (`host-spawn-slots.ts`),
`WorkState.owner` (resume, the queue's park reason, the worktree sweep) and path
claims (`work-driver-path-claims-*`). Foreign is never reaped on liveness, never
deleted and never swept, so clearing one after its container is gone is largely a
manual action — with two bounded exceptions: a foreign **slot** silent past the
10-minute lease is reaped, and a foreign **claim** past 24 × the stale bound is
deleted by the next writer. See [headless.md](headless.md) → "Who owns a slot".

### The host spawn cap is silently off

**Symptom:** `PI_ENSEMBLE_HOST_SPAWN_CAP` is set (or left at its default 64),
yet more than that many Pi children run at once on the host. Before #1871 the
only trace line was one `WARN host-spawn-slots: <dir> is unusable …` printed
once, at whichever spawn first touched the directory, and every later spawn
ran without the host bound in silence. The resource report still showed
`hostSpawnCap: { value: 64, source: "default", scope: "host" }` — a cap that
was never being enforced.

**Cause:** the slot directory exists but this process cannot write it. The
shape reported from a container: a `0755` directory created by a root step
while the workers run as uid 1500 — `mkdir` succeeds, then `lstat` uid check or
`accessSync(W_OK)` fails with `EACCES`. `slotDir()` returns `undefined` and the
host bound fails **open** by design: the per-process `spawnCap` still applies,
and an unavailable shared directory is not allowed to stop a cycle.

**Fix:** make the directory writable by the uid that runs the workers, and have
one owner create it rather than letting a root step do it at `0755`:

```
install -d -m 0700 -o <runtime-uid> "$PI_ENSEMBLE_HOST_SPAWN_DIR"
```

Set `PI_ENSEMBLE_HOST_SPAWN_DIR` to the same path in every worker that is meant
to share one ceiling (containers: the same bind-mounted path). Nothing is
inferred — processes share a bound exactly when they share the directory.

**How to tell it is fixed, without waiting for a spawn:** the degradation is
now data, not just a log line.

```
pi-rukas --capabilities | jq '.resources.limits.hostSpawnCap'
```

While the directory is unusable the entry carries
`degraded: { "reason": "<dir> is unusable (EACCES: …) — host-wide bound off, per-process cap still applies" }`;
the cycle-start `traceResourceBudget` line ends
`… 64 host-wide [DEGRADED: …]`; and the `WARN` line prints when the directory's
usability **changes** — once when it becomes unusable and once when it becomes
writable again — not once per process (silence) and not once per acquisition
either, since the wait loop polls every 250 ms and a wedged host would print
thousands of identical lines. The field clears by itself as soon as the directory
is writable again, so a transient fault cannot disable the cap for the life of the
process.
`degraded` is an additive optional field: no `CAPABILITIES_VERSION` bump, so a
host that parses `resources.limits.hostSpawnCap` sees it appear mid-release.

### A slot or a path claim is held by another container

**Symptom:** a spawn fails with `host-wide spawn bound: no slot freed within
<ms>ms (PI_ENSEMBLE_HOST_SPAWN_CAP=<cap>; held by <host> <pidns> <pid> <starttime>)`, or
a cycle parks at `plan` with a `cross-group-conflict` whose evidence reads
`holder: <host> <pidns> <pid> <starttime>; claim file: <repo>/.pi/work-state/path-claims.json`.
The named pid no longer exists anywhere — it belonged to a container that was
killed.

**Cause:** the holder's identity is not this process's, so this process is not
allowed to judge whether it is alive. Four shapes reach that answer: a **different**
hostname, the same hostname with a **different pid-namespace inode** (a sibling
container that shares `--hostname`), a record carrying **some but not all** of
host/pidns/startTime (a half identity is never probed), and a body in the pre-#1871
two-field `<host> <pid>` form — which is judged by pid, not probed for a namespace.
All of them are foreign, and #1871 made foreign mean *alive* on purpose: answering
the other way would let one container reap a live sibling's slot, or let a writer
prune a live sibling's claim and put two workstreams into one file — the failure the
claim registry exists to prevent.

**What clears by itself:** a foreign **slot** whose mtime has been silent for the
10-minute lease (a live holder touches its slots every 60 s, so ten beats of
silence means the holder stopped). A foreign **claim** is ignored by the plan-time
gate once it is older than the claim stale bound `PI_ENSEMBLE_CLAIM_STALE_MS` (1 h
by default) — past that it reserves nothing and parks nobody — and the next reader
may prune it; as a backstop the next writer **deletes** any foreign claim older
than **24 ×** that bound, with reason `foreign-expired`. What does **not** clear on
a clock: a same-namespace holder (judged by pid, however silent), a pre-#1871
two-field body (its writer never heartbeated), and a claim whose full identity
this process has **verified alive** — the pid-namespace/start-time probe outranks
the age rules, so a live holder keeps its reservation whatever the timestamp says.

**Fix — a slot:** read the bodies, then remove only the one you have decided is
orphaned.

```
ls -l "${PI_ENSEMBLE_HOST_SPAWN_DIR:?}/"
cat "${PI_ENSEMBLE_HOST_SPAWN_DIR:?}/slot-3"
rm "${PI_ENSEMBLE_HOST_SPAWN_DIR:?}/slot-3"
```

Check the body before deleting: if its host and pid namespace are a container that
is still running, the slot is legitimately held and deleting it double-admits that
child. A `<slot>.reap` entry is a per-slot recovery lock, not a slot. It does
**not** age out on its own — nothing polls the directory when nobody is claiming —
so it is cleared by the next reap attempt on that slot once it is older than 10 s
(`REAP_LOCK_STALE_MS`), and that attempt then proceeds.

**Fix — a path claim:** the park evidence names the file. Remove the entry whose
`pid`/`host`/`pidns`/`startTime` match the holder it named, keeping every other entry
(`releaseClaim`/`pruneClaims` are deliberately conservative and will not do it
for a foreign holder before the 24 × bound). When that evidence shows a **full**
identity (`<host> <pidns> <pid> <starttime>`), the holder lives in another pid
namespace or on another host: checking its pid **here** proves nothing, so do not
go looking in this machine's pid table. The claim stops counting for a cycle on
this host past the stale bound and is deleted by the next writer past 24 × it —
or remove this one entry by hand, now, which is what this section is for. An entry
carrying `identity unknown` predates #1871 and is judged by pid alone, so it ages
out without help and its pid **is** on this host.

**Both:** the durable fix is not to share a slot or claim directory across
containers that can outlive each other. Give each container its own
`PI_ENSEMBLE_HOST_SPAWN_DIR`, and keep `.pi/work-state/` inside the clone rather
than a shared volume. See [headless.md](headless.md) → "Who owns a slot".

**macOS / no `/proc`:** the pid namespace and the start time both read as `"-"`, and
two `"-"` values on one hostname count as matching, so the pid probe still answers
there — a dead pid on your own machine is still reaped and still swept, exactly as
before #1871.

## Diagnostics

### Confirm a bind-mount is reaching the container

```bash
docker run --rm \
  -v "$HOME/.pi/agent/models.json:/home/vscode/.pi/agent/models.json:ro" \
  trail-openers/pi-rukas:latest \
  jq '.providers | keys' /home/vscode/.pi/agent/models.json
```

Should print your provider keys. If it prints `null` or the file is missing, the bind-mount didn't take.

### Confirm an env var was forwarded

```bash
docker run --rm \
  -e "TRAIL_OPENERS_LLM_KEY=$TRAIL_OPENERS_LLM_KEY" \
  trail-openers/pi-rukas:latest \
  bash -c 'env | grep -E "(API|LLM)_KEY" | head -5'
```

Inside the wrapper-spawned container, the same env vars are auto-forwarded by pattern match (`*_API_KEY` / `*_LLM_KEY`).

### See what the wrapper actually does

`pi-rukas shell` drops you into bash inside the container with all the same mounts + env. From there:

```bash
env | sort                       # what env was forwarded
mount | grep -v 'cgroup\|proc'   # what was bind-mounted
ls ~/.pi/agent/                   # what state is visible
cat ~/.pi/agent/mcp.json          # native MCP server config
```

## When in doubt

`./install.sh` is the right first move for almost everything. It:

- Rebuilds the image (cache-fast unless prereqs changed)
- Refreshes the `~/.local/bin/pi-rukas` symlink
- Re-writes `~/.pi/agent/mcp.json` with the current codebase-memory-mcp native-MCP wiring (issue #959: key-level replace of `.mcpServers.codebase_memory`, `exposure: "direct"` for the seven read-side tools, `autoEnableCodemode: false`); also removes any lingering `codebase_memory` key from `~/.config/mcp/mcp.json` and removes any lingering pi-mcp-adapter install
- Validates that codebase-memory-mcp is reachable on PATH

If after `./install.sh` something still doesn't work, capture:

1. `pi-rukas --version` (or the wrapper file path: `which pi-rukas`)
2. `docker images trail-openers/pi-rukas --format '{{.Repository}}:{{.Tag}} {{.CreatedSince}} {{.Size}}'`
3. The exact failing command + error message
4. Open an issue at <https://github.com/trail-openers/pi-rukas/issues>.

## `/work` driver state recovery

### Symptom

`/work N` says it can't start, or halts immediately with a message like:

```
pi-rukas /work driver halted on issue #N: state-file inconsistencies detected.
  - pipelineState.inFlightJobIds includes <jobId> but log has no record of it
Inspect <project>/.pi/work-state/N.json or rm to start fresh (your git work is unaffected; only the workflow tracker state is removed).
```

Or you get a loud schema-version error when re-invoking `/work` after upgrading pi-rukas:

```
work-state: <path> has schemaVersion=2 but this build expects 1. This /work cycle was started under a different driver version. …
```

### Cause

Since this PR, `/work` runs through a compiled state-machine driver (`extension/src/work-driver.ts`). Workflow state persists at `<project>/.pi/work-state/<issue>.json` so the user can intervene surgically when subagent providers degrade and the driver can resume cleanly after restart.

The state file is the durable contract that lets the driver know which step is current, what dispatches have completed, and which caps have already fired. Two situations can leave it in a state the driver refuses to run against:

1. **Mid-flight crash**: Pi got killed (process exit, machine reboot, OOM) while a dispatch was in flight. The eventLog has a `dispatch-started` without a matching `dispatch-completed`. The driver detects the orphan jobId on resume and halts rather than fabricating a result.
2. **Schema version mismatch**: you upgraded pi-rukas between `/work` invocations, and the saved state-file's `schemaVersion` no longer matches what the new driver expects. We never auto-migrate state silently.

### Fix

Pick the option that matches your context:

**A. Resume manually (preferred for valuable in-flight work).** Open `<project>/.pi/work-state/<issue>.json` in your editor. The `eventLog` array shows every step the driver completed and every dispatch's outcome. Worktree path, branch name, PR number (if any), and last review round are all in `pipelineState`. Use that to decide what to do next yourself: finish the work in the worktree manually, or push the PR if the branch is ready, or rm the state file and start fresh.

**B. Start fresh.** `rm <project>/.pi/work-state/<issue>.json` — only the workflow-tracker state goes; your git work (worktree, branch, commits, PR) is unaffected. Then re-run `/work N` to begin a new cycle. The driver will detect that no PR / branch / worktree exists yet for this issue and run Steps 1-3 from scratch — for issues where the developer already pushed a PR, you may want to skip that path and resume manually instead.

**C. Work the issue outside the driver.** There is no longer a prose `/work` fallback — #393 deleted it, because a flow with no state file and none of the verification gates is the failure class the driver exists to remove. If the driver itself is the problem, use `/do "<what you want done>"`: same subagent toolkit, no compiled cycle, no GitHub issue required. The driver's state file is left untouched.

### Inspecting the state file directly

The state file shape (schema v1) is:

```jsonc
{
  "schemaVersion": 1,
  "resumable": false,          // v1 is observational; user intervenes, no auto-replay
  "issue": 547,                    // primary issue (state-file path + branch anchor)
  "issues": [547, 548, 549],       // PR10 — all issues passed to /work; absent for single-issue cycles
  "startedAt": <epoch-ms>,
  "updatedAt": <epoch-ms>,
  "pipelineState": {
    "currentStep": "lens-review",   // explore | plan | branch | develop | adversarial | commit-pr | lens-review | lens-fix | step-back | handoff | ci | merged
    "lastCompletedStep": "commit-pr",
    "inFlightJobIds": [],
    "branchName": "feature/issue-547-fix-thing",
    "worktrees": { "task-a": "/abs/path/.worktrees/task-a", ... },  // populated for N>1 fanout
    "workstreams": { "task-a": { id, scope, paths, outOfScope }, ... },  // PR3 decomposition
    "reviewRound": 2,
    "reviewCapStartedAt": <epoch-ms>,
    "ciRetryCount": 0,        // PR2 — outer ci → develop retry counter, capped at MAX_CI_RETRIES
    "retryAttempts": { "adversarial": 1 },  // PR5 — per-step RETRY_ONCE budget tracking
    "exploreVerdict": "NEEDS_WORK",  // PR6 — explore's parsed verdict (NEEDS_WORK | ALREADY_COMPLETE | NEEDS_CLARIFICATION)
    "activeIssues": [561, 563],      // PR10 — NEEDS_WORK subset for multi-issue cycles; fallback [issue] when absent
    "droppedIssues": [               // PR10 — ALREADY_COMPLETE / NEEDS_CLARIFICATION issues filtered out
      { "issue": 562, "verdict": "ALREADY_COMPLETE", "reason": "satisfied by PR #534" }
    ],
    "handoffSnapshot": {       // PR5 — captured by runHandoff for renderer surfaces
      "modifiedFiles": ["src/foo.ts"], "unstagedCount": 1, "stagedCount": 0,
      "branchExists": true, "branchPushed": true, "headSha": "abc1234",
      "capturedAt": <epoch-ms>
    },
    "plumbReports": [],
    "status": "running"             // running | merged | handoff | aborted
  },
  "eventLog": [
    { "kind": "step-started", "step": "explore", "at": <epoch-ms> },
    { "kind": "dispatch-completed", "step": "explore", "role": "explore", "ok": true, ... },
    { "kind": "branches-fanned-out", "step": "develop", "workstreams": ["task-a", "task-b"], "at": ... },  // PR3
    { "kind": "branch-completed", "step": "develop", "workstreamId": "task-a", "ok": true, ... },         // PR3
    { "kind": "branches-converged", "step": "develop", "verdicts": [{ "id": "task-a", "ok": true }, ...] },// PR3
    { "kind": "lens-skipped-empty-diff", "round": 1, "at": ... },  // PR6 — guard fired (no diff to review)
    { "kind": "adversarial-skipped-empty-diff", "workstreamId": "default", "at": ... },  // #286 — guard fired (empty diff, no adversarial spawn)
    { "kind": "cap-hit", "cap": "spawn-backstop", "nextStep": "handoff", ... },  // PR5 cap shapes (below)
    ...
  ]
}
```

The `eventLog` is append-only and authoritative; `pipelineState` is a derived snapshot for O(1) "where are we" reads. Large subagent outputs go to claim-check artifacts under `.pi/work-state/<issue>/<jobId>.txt` and are referenced from the corresponding `dispatch-completed` event's `artifactPath`.

### Cap-hit shapes and what to do about each

When the driver halts intentionally on a load-bearing failure (rather than crashing), it appends a `cap-hit` event with a named `cap` shape, sets `currentStep="handoff"`, and runs `runHandoff` which posts a rich operator comment to the GitHub issue / PR (or surfaces it in chat if the GitHub post fails). The cap shape determines the operator-readable explanation and the recovery commands the renderer suggests.

Every cap id the driver can record has exactly one row in this table (`extension/smoke-tests/test-troubleshooting-cap-entries.ts` fails the gate when a cap is missing or listed twice). Each time bound has its own id — `lens-review-timeout`, `plan-timeout`, `spawn-backstop`, `child-timeout:<step>`, `verify-timeout:<step>`, `deadline`, `deadline:no-fit` — so a cap never points at the wrong clock.

| `cap` value | What it means | Most-common operator action |
|---|---|---|
| `child-timeout:<step>` | A develop or explore child outlived its per-child run bound (`PI_ENSEMBLE_DEVELOP_BOUND_MS`, 90 min; `PI_ENSEMBLE_EXPLORE_BOUND_MS`, 30 min; never past the cycle deadline). It was steered to wrap up at the bound and ended `PI_ENSEMBLE_CHILD_BOUND_GRACE_MS` (10 min) later. A child that had committed or finished its reply by then is treated as done instead ([#1560](https://github.com/trail-openers/pi-rukas/issues/1560)). | Inspect the worktree (`git status`, `git log`): the child's work is left there. Split the issue, or raise the bound. |
| `spawn-backstop` | (Was `developer-timeout` before result schema v5.) A developer child hit the spawn backstop (`PI_ENSEMBLE_SPAWN_TIMEOUT_MS`; no default since #2759), which only catches runaway loops. A child that had already committed or finished its reply when the backstop fired is ended as done instead, with no cap ([#1521](https://github.com/trail-openers/pi-rukas/issues/1521)). Files-modified-but-uncommitted count appears in the message. Also recorded when the develop step went on to a verdict of its own (a fence or verify park) on the tree the killed child left: the backstop kill is then the cycle's cap, and `evidence` quotes the verdict it replaces ([#1593](https://github.com/trail-openers/pi-rukas/issues/1593)). | Inspect with `git status` in the worktree; split the issue into smaller workstreams, or take over. |
| `step-failed:<step>` | A HALT-class step's dispatch failed (network / provider error / non-zero exit). For multi-workstream steps (`develop`, `lens-review`), explainCap surfaces an `(N/M workstream branches failed)` parenthetical. Retry exhausted on RETRY_ONCE-class steps (`adversarial`, `lens-review`) also lands here. PR10: `step-failed:merged` fires when ops can't actually merge (auth / branch protection / conflicts / missing required review) — the merge ATTEMPT itself failed (authority and the evidence gate already passed, so this is not `awaiting-human-merge`); recovery is to remove the blocking cause and run `gh pr merge <PR-N> --squash --delete-branch` once by hand (the driver does not retry the merge step). | Read the failing dispatch's transcript via `/runs` (path in the handoff comment); retry, or take over manually. |
| `provider-unavailable` | A dispatch the model ENDPOINT caused ended a HALT-class step after its transient retries were spent, or a RETRY_ONCE step's single retry was exhausted: a severed stream (`Request timed out.` / `terminated`) or a 429 whose stated delay was short enough to wait out. Chosen from the dispatch that ENDED the step, not from anything provider-shaped earlier in the window — a step that met a blip, recovered, then died of a crash parks as `step-failed:<step>` with `failure.kind` `process`. A quota window or a spend cap does NOT get this cap (waiting does not clear it). Quota windows are systemic (see `runWorkQueue`) and halt the queue. | Nothing in the cycle's code was judged, so there is no defect to inspect. Re-run `/work N` once the endpoint answers — the step resumes where it stopped; do NOT `--restart` (it wipes the state file and rebuilds finished steps). A headless caller may re-queue on `failure.kind === "provider"` itself. To lengthen the ladder: `PI_ENSEMBLE_PROVIDER_RETRY_FLOOR_MS` / `PI_ENSEMBLE_PROVIDER_RETRY_MAX_WAIT_MS`. |
| `explore-already-complete` | Explore concluded the issue is already done (e.g., satisfied by a prior PR). Driver halts before any branch/develop. No code was written. | `gh issue close N --comment "Verified complete by /work — see prior PR"` if you agree; or `gh issue comment N --body "Additional context: …"` + `rm .pi/work-state/N.json && pi` if you disagree. |
| `explore-needs-clarification` | Explore couldn't determine concrete work (issue ambiguous / missing acceptance criteria). PR13 fixed a false-positive variant where multi-issue cycles produced NEEDS_CLARIFICATION even when bodies existed (the agent's verdict raced the parallel `gh issue view` fetch — pre-PR13 the body was never inlined in the prompt). Re-running on v0.12.13+ resolves recurrences if you saw this before. | Edit issue body via `gh issue edit N`, then `/work N --restart`. |
| `explore-bodies-empty` | PR11 — `gh issue view <N>` returned empty or errored for one or more issues. Pre-condition failure; the driver cannot reliably classify work it can't read. Common causes: gh version with projectCards GraphQL deprecation, gh extension hijacking stdout, expired auth, network. | `gh auth status && gh --version` to confirm gh setup. `gh api repos/<owner>/<repo>/issues/<N> --jq .body` works when `gh issue view` is broken — use it to verify the issue body fetches via REST. `gh extension list` if a misbehaving extension is suspected. Once fixed, `rm .pi/work-state/N.json && pi`. |
| `step-back-revise-spec` | PR12 — `runStepBack` fired (lens-review fix loop kept flagging the same shape across rounds — spec-level problem fingerprint). The @explore SDD analysis identified which of the six SDD elements (outcomes / scope / constraints / prior decisions / task breakdown / verification) is underspecified, and produced a proposed revision. | Read the proposed revision (surfaced in the handoff body): `cat tmp/issue-N/handoff-comment.md`. Apply the revision via `/plan N` (or `gh issue edit N`). Restart the cycle: `/work N --restart`. The `--restart` flag wipes the prior state file so the fresh cycle reads the revised spec. |
| `commit-pr-incomplete-consolidation` | PR14 — multi-workstream cycles run N developers in N worktrees with uncommitted changes; ops's commit-pr step is supposed to consolidate ALL of them onto the integration branch. The post-dispatch gate found files from one or more workstreams missing from the committed diff — ops drifted and committed a partial slice. Pre-PR14 the partial diff shipped silently (v0.12.13 /work 577 closed an issue with 1 of 3 workstreams' changes — root fix lost from main). | Each missing workstream's work is still uncommitted in its worktree: `git -C .worktrees/issue-N-<id> status --porcelain`. Apply each missing diff to the integration tree: `git -C .worktrees/issue-N-<id> diff HEAD \| git apply --index`. Verify (`git diff --name-only --cached`), commit, push. Or restart: `rm .pi/work-state/N.json && /work N --restart`. The handoff comment quotes paste-and-run-ready commands for each missing workstream. |
| `adversarial-loop` | `adversarial_loop` ran its 3-round internal fix loop and could not reach APPROVED. For N>1 multi-workstream cycles, the aggregate-rejected case (any per-workstream adversarial REJECTED) also fires this cap, with per-workstream findings tagged `[workstream <id>]`. Only `CRITICAL_ISSUES_FOUND` blocks at the last round, so this is a CRITICAL verdict; when the cycle had no PR yet, the handoff pushes the consolidated branch and opens a **draft** PR carrying the findings (#1402; `PI_ENSEMBLE_HANDOFF_DRAFT_PR=0` keeps it local). | Read the rejection findings; if phantom, re-run with `--merge` (the driver performs the merge once its gate passes — it is not a human step); if real, take over the worktree to fix or split the work. |
| `round-cap` | The lens review reached the **end of its budget** — one full review, one fix wave, one scoped re-review ([#1537](https://github.com/trail-openers/pi-rukas/issues/1537)) — with findings still open. It is the loop finishing the way it is designed to, not a loop that failed to converge: a second fix wave does not exist. Reaching handoff means the verdict was `CRITICAL_ISSUES_FOUND`, a row carried from the first review was still open at HIGH or above, the adversarial gate had not approved, or the findings could not be posted to the PR; otherwise the cap routes to `ci` instead (see "A `round-cap` cycle reached CI instead of parking"). | Inspect the latest `lens-issues-found` event in `eventLog`; if findings cluster around a theme, that's a spec-level problem (consider revising the issue body before re-running). |
| `lens-review-timeout` | The lens-review fix loop (lens-review → lens-fix → adversarial → re-review) outlived its **own** budget, `PI_ENSEMBLE_REVIEW_WALL_CLOCK_MS` (90 min by default). It is not the cycle's time limit and not a host's kill — a cycle stopped by its caller's clock carries `deadline` (pi-rukas parked first) or the host's own cap. Named `wall-clock` before result schema v4 ([#1384](https://github.com/trail-openers/pi-rukas/issues/1384)): a host that ends cycles on its own limit read that id as its own clock, and its operator raised the wrong number. The cap-hit's `evidence` (and so the headless `failure.message`) names the elapsed time, the round and the budget. Since [#1416](https://github.com/trail-openers/pi-rukas/issues/1416) the budget is enforced at the fix dispatch, not only at the next verdict: a fixer started while budget remains is bound to what remains and killed at the bound; a fixer the budget has already outlived is never dispatched. Since [#1242](https://github.com/trail-openers/pi-rukas/issues/1242) a lens-fix is not dispatched with less than 15 min of the budget left, nor a lens round started with less than 10 min: a round started at 84 of 90 min ran 27 min and its findings were never fixed. Since [#1742](https://github.com/trail-openers/pi-rukas/issues/1742) a fixer's bound is what remains **minus the owed lens round's 10-minute reserve** (a committed fix owes its re-review, and fixers that spent the whole budget starved that round), one `lens-fix` is additionally capped by `PI_ENSEMBLE_LENS_FIX_BOUND_MS` (45 min), and a refused owed round takes the round cap's own route: adversarial approved + non-critical residuals disclosed to the PR ⇒ the cycle carries on to `ci`, anything else ⇒ `handoff`. Since [#1644](https://github.com/trail-openers/pi-rukas/issues/1644) the adversarial fix pass on develop is refused the same way with under 15 min left — zero dispatches, and the `evidence` names the refused step and `PI_ENSEMBLE_REVIEW_WALL_CLOCK_MS` ([#1695](https://github.com/trail-openers/pi-rukas/issues/1695)). Since [#1779](https://github.com/trail-openers/pi-rukas/issues/1779) a fixer killed AT that bound that had already committed is no longer a `step-failed:lens-fix` park — see "A lens-fix was killed at its bound" — and every fixer dispatch traces the bound it was armed with, so a kill is attributable to the clock that produced it. Since [#1798](https://github.com/trail-openers/pi-rukas/issues/1798) that attribution reaches the handoff: a fixer killed by pi-rukas's own bound reports `pi-rukas` with the one knob to raise (`PI_ENSEMBLE_LENS_FIX_BOUND_MS`, `PI_ENSEMBLE_REVIEW_WALL_CLOCK_MS` or `PI_ENSEMBLE_CYCLE_DEADLINE`, per the source that armed it) instead of the generic `environment` verdict and its advice to clear a provider or host that was never failing. | Same as `round-cap` — inspect findings, decide whether to retry or take over. If the review genuinely needs longer, raise `PI_ENSEMBLE_REVIEW_WALL_CLOCK_MS`; raising a host's cycle limit does nothing for this cap. If the fixer never started, `evidence` says so. Escape hatch: `PI_ENSEMBLE_REVIEW_ENFORCE=0`. A state file from an older build that recorded `wall-clock` is refused on re-entry as an unknown cap — `/work N --restart`. |
| `ci-retry` | CI failed `MAX_CI_RETRIES` times in a row (default 2 → 3 attempts total). Either CI is permanently broken for this branch, or develop keeps producing the same failure. | Read CI logs (URL in the handoff `ci-status` event); fix manually, or `rm .pi/work-state/N.json && pi` to re-run from scratch. |
| `adversarial-infra-failure` | A workstream's adversarial loop failed on infrastructure every attempt. No verdict exists for it; this is not a rejection. | Re-run `/work N`: it re-enters adversarial and re-runs only the workstreams that never produced a verdict. |
| `adversarial-diff-unreadable` | The driver could not read the worktree's diff for the adversarial gate — no worktree path, a directory that is not a git worktree, or a `git diff` that threw or overflowed its buffer. The gate halted rather than reading "could not tell" as "nothing changed" (the #1634 defect: `fetchDiff` returned `""` for every failure and the empty-diff guard approved with zero rounds). The cap's `evidence` is the git error verbatim. See "Why a cycle halted at `adversarial-diff-unreadable`". | Fix the git error in `evidence` — usually the worktree no longer exists (`git -C <path> rev-parse --show-toplevel`), then re-run `/work N`. |
| `awaiting-human-merge` | The PR is open and green, but nothing granted the driver merge authority, the `gh` evidence refused, (#1533) the head at merge time was not the head the review covered — read `mergeHold.headCheckReason`, `reviewedHead` and `headAtMerge` — or the PR's own commits change a protected path (`.github/`, `.pi/`, `CODEOWNERS`, `agents.json`). See "Merge authority", "A green PR parks with a head the review did not cover", and "`--allow-protected` does not make the driver merge the PR". | Merge by hand, or grant authority in `AGENTS.md` / `/work N --merge`. A protected-path park has no flag: you merge that PR yourself. |
| `branch-ahead:<count>` | The branch step found a local branch of the cycle's name `<count>` commits ahead of `origin/<mainline>`. Nothing was reset. | `git log origin/<mainline>..<branch>`; push the commits if live, delete the branch if stale, re-run. |
| `consolidated-verify-conflict` | Develop-time consolidation hit a file-level conflict: two workstreams edited the same lines. The decomposition is incoherent. | Re-split the work into disjoint file sets (or resolve the overlap by hand), then `/work N --restart`. |
| `consolidated-verify-consolidation-created` | The consolidated tree fails an assertion neither workstream trips alone: the combination created the defect. | Fix the interaction named in the evidence, then re-run. |
| `consolidation-incomplete` | Consolidation dropped files: the branch is missing paths that a workstream's committed diff contains. The dropped paths are in `evidence`. | Apply the missing workstream diffs to the integration tree by hand, or `/work N --restart`. |
| `continue-pr-ambiguous` | `--continue-pr` found two or more open PRs for the issue; `evidence` lists them. It stopped before the branch step and wrote nothing. | Close all but one, then re-run with `--continue-pr`. |
| `continue-pr-fork` | `--continue-pr` found the issue's PR, but its head is in a fork, which the driver cannot push to. Stopped before the branch step. | Continue that PR by hand. |
| `continue-pr-head-moved` | During a `--continue-pr` run the PR head changed: someone else pushed to it, deleted it or rewound it. The driver never force-pushes, so it stopped. | Wait for the other push to settle, then re-run with `--continue-pr`. |
| `continue-pr-not-found` | `--continue-pr` could not prove exactly one open PR for the issue: none matched, `gh` failed, its output was unreadable, the 500-row page was full, or the forge is not GitHub. `evidence` says which. Stopped before the branch step. | Check that the PR is open and `gh pr list` works, then re-run with `--continue-pr`. |
| `continue-pr-unresolved` | At commit-pr the merge of the mainline into the PR head was not finished: a conflict, a leftover conflict marker, or a history without the PR head as first parent. Nothing was pushed. The handoff removes the worktree; its files, conflict markers included, are on the stop-salvage ref it names, but the merge state is not. | `--restart --continue-pr` redoes the merge. A bare `--restart` stops on `existing-pr-detected`. |
| `continue-pr-unsafe-head` | The PR's head is not safe to continue: an unsafe branch name, the mainline itself, a base other than the mainline, a local branch ahead of or diverged from the PR head, or another worktree holding it at another commit. Stopped before the branch step. | Fix the branch by hand, then re-run with `--continue-pr`. |
| `claims-lock-unavailable` | At plan, the path-claim registry could not be written: either the lockfile `.pi/work-state/path-claims.lock` could not be created, or another cycle held it past the wait window. No claim was registered; the driver refuses rather than write a claim outside the lock ([#1454](https://github.com/trail-openers/pi-rukas/issues/1454)). | If the evidence says the lockfile cannot be created, make `.pi/work-state` exist and be writable by the driver's user. Otherwise check the lockfile's holder pid; if it has exited, remove the stale lock. Then re-run `/work N`. |
| `cross-group-conflict` | Another cycle holds a claim on paths this plan declares; two cycles cannot edit the same files at once. Also the cap of a queue claim wait that timed out. | Let the other cycle finish, or re-plan with disjoint files. |
| `deadline` | The caller's whole-cycle deadline (`PI_ENSEMBLE_CYCLE_DEADLINE` / `PI_ENSEMBLE_CYCLE_BUDGET_MS`) ended the cycle. Either it was within the handoff grace at a step boundary, so pi-rukas started no new step and parked; or a step was running when it arrived — that step's children were stopped at the deadline less the handoff grace (`PI_ENSEMBLE_HANDOFF_TIMEOUT_MS`, [#1567](https://github.com/trail-openers/pi-rukas/issues/1567) item 6), and the cap is recorded after the step's own verdict, which `evidence` quotes ("passed while step … ran") ([#1593](https://github.com/trail-openers/pi-rukas/issues/1593)). The headless `failedStep` is the step in flight. | Re-run with the deadline raised or cleared; the handoff names the branch, the PR and the round reached. The quoted verdict judged unfinished work — do not act on it as if the step had completed. |
| `deadline:no-fit` | Time was left before the caller's deadline (less the handoff grace), but less than the next step needs to do useful work — 15 min for develop and lens-fix, 10 min for a lens round — so pi-rukas did not start it and parked ([#1447](https://github.com/trail-openers/pi-rukas/issues/1447), [#1547](https://github.com/trail-openers/pi-rukas/issues/1547)). A step that does fit is clamped to the time left instead of being refused for not fitting its own longer bound. `evidence` names the step, the useful time left and the time it needed. | Re-run with the deadline raised or cleared; the handoff names the branch, the PR and the round reached. A host that sees this often is giving the cycle too little time past its last long step. |
| `deferred-creation:develop` | A dependent workstream's deferred worktree creation was refused (a dirty same-issue leftover at the path) or failed. | Inspect and salvage the leftover worktree, then re-run. |
| `dependency-cycle` | Queue-level: the group sits inside an ordering loop (`Depends-on:` edges that form a cycle). It never dispatched. | Break the loop in the issue bodies, then re-run the queue. |
| `dependency-parked` | Queue-level: a group this one depends on settled on something other than `merged`. It never dispatched. | Resolve the dependency's handoff first, then re-run this issue. |
| `dependency-timeout` | Queue-level: the group waited on a sibling past its bound and never dispatched. | Re-run once the dependency has merged. |
| `develop-child-crash` | A develop child's engine died mid-pass and left uncommitted work in its worktree. | `git -C <worktree> status` before re-running: the dead pass's work is uncommitted and the driver never commits it for you. |
| `develop-incomplete-deliverables` | The converge gate found plan deliverables absent from the end-of-develop diff, even after the corrective re-dispatch. The code builds. | Implement the missing deliverables on the branch, or re-run `/work N` for a fresh corrective budget. |
| `draft-rearm-failed` | The review had to run again after the PR was marked ready, and the driver could not make the PR a draft again. | Make the PR a draft (`gh pr ready <N> --undo`) and re-run, or merge it deliberately. |
| `push-refused:<step>` | #1439 — the FORGE refused the push: GitHub push protection / repository rules (`GH013`, `GITHUB PUSH PROTECTION`) or, since #2393 with its own cause, a moved branch (non-fast-forward, `fetch first`, a failed lease). The commit is consolidated and committed locally; on GH013 the remote rejected it on **content**, so no ops dispatch was made (before #1439 this fell back to ops, which spent ~40 min re-deriving the same refusal, then parked as `verify-failed:commit-pr` blaming the change). `evidence` quotes the remote's own `remote:` lines, including the allow-the-secret URLs. A repository rule or branch protection with no secret flagged (`GH013` naming other rules, `GH006`, `(protected branch hook declined)`, `(pre-receive hook declined)`) has its own cause too. Push protection and rules are classified `issue`, a moved branch `environment`, never `change`. | Push protection: two real paths, both named in the handoff: open each `unblock-secret/…` URL the remote printed and push again (when the flagged strings are not secrets — a fixture, a documented token shape); or rewrite the fixture so the content clears the rules (assemble flagged strings from fragments at runtime) and re-run `/work N --restart`. A rule: a repository admin changes the rule or exempts the branch, or the work changes to meet it, then re-run `/work N`. A moved branch (`environment`): save what you want from the remote branch, delete the remote branch and `tmp/issue-N/pushed.json`, then re-run `/work N` (see the #2393 section). A transport failure (`could not read from remote repository`) is NOT this cap and still falls back to ops. |
| `driver-crash:<step>` | A driver step handler threw: the driver crashed, not a subagent. The message and stack are the last event in the state file. | Fix the underlying error, then re-run `/work N`. |
| `existing-pr-detected` | An open PR already closes this issue. The driver halted at the branch step before any dispatch. | Resume, close or retarget that PR; `--restart` does not clear it. A headless host can pass `--continue-pr` to continue the PR instead (see [headless.md](headless.md#--continue-pr-for-hosts)). |
| `fence-violation:develop` | The develop scope fence's recovery round did not converge (a second violation, a violator↔owner cycle, or a git failure). | Split the plan so each file is declared by one workstream, then re-run. |
| `fix-pass-park` | The adversarial fix pass parked on its own checks (scope fence, no-op pass, comment retention, a read that failed closed). See "What `verify-failed:<step>` means, and the caps that split from it". | Read the evidence; fix or take over. |
| `integration-verify-failed` | The consolidated tree does not build. See "`integration-verify-failed` — the consolidated tree does not build". | As that section says. |
| `integration-worktree-violation` | The commit-pr fallback left the integration branch held by the wrong worktree. See "A second `commit-pr` after `lens-fix`, then `integration-worktree-violation` …". | As that section says. |
| `intent-park` | The intent resolver would not build: `parkReason` says why (`underspecified`, `already-implemented`, …). Exit code 11 headless. See "Why a cycle parked as `intent-park:underspecified`". | Revise the issue, then `/work N --restart`. |
| `issue-closed:<step>` | A person closed the issue (or one issue of the group) while the cycle was running, so the `<step>` step was not run and no further child was dispatched. Nothing was merged; the branch and worktrees are left as they are. The `needs-human-attention` label is deliberately SKIPPED, not failed — the cycle was not asking for anyone's attention. | Reopen it (`gh issue reopen N`) before starting another cycle, or accept the close and delete the branch/worktree. |
| `lens-diff-unreadable` | Lens review could not read the diff it is meant to review. See "Why a cycle halted at `lens-diff-unreadable`". | Fix the git error in `evidence`, then re-run. |
| `lens-fix-not-integrated` | The lens-fix developer's change never reached the branch. See "`lens-fix-not-integrated` — the fix never reached the branch". | As that section says. |
| `lens-fix-scope` | #1852 — the lens-fix round changed files OUTSIDE its fence and the driver refused to commit or push them. The lens-fix step had no scope fence before #1852: its prompt printed no declared paths and no `outOfScope` list, and every landing arm committed and pushed whatever the fixer wrote. The refusal text is the fix pass's own (`postPassFault`'s ladder, one renderer for both passes), and `evidence` names the file. A revertible stray set was already reverted once this round (`fix-pass-strays-reverted` with `source: lens-fix` names the preserved ref and the patch) — a SECOND set, an `outOfScope`/protected stray, or a lens tree that IS the repo root is what parks. Nothing was pushed. | Open the tree in `lensWorktreePath` (`git -C <tree> status`). Either the fence is wrong (the findings genuinely need that file — then name it in the issue's scope and re-run `/work N --restart`) or the fixer wandered (revert the files in that tree and re-run). Compare the park reason against the fence block printed verbatim in the fixer's prompt before deciding the fence is wrong. |
| `lens-fix-reposition` | The round-2 lens-fix guard could not establish the right base: the fix worktree is dirty, round-1 work never landed, or it diverged from the branch tip. A tree that is strictly AHEAD of the branch (the fixer committed, then was killed before its own push) is LANDED rather than parked since [#1779](https://github.com/trail-openers/pi-rukas/issues/1779), so that case is no longer a park at all — see "A lens-fix was killed at its bound". The guard also reads the fetched remote tip (#1882), not just the local branch ref, so a local ref the driver left behind after its own push no longer parks: what the remote already holds counts as landed. A park now means a commit NEITHER ref holds — genuinely un-landed work, not a stale local ref. | Commit or clean the worktree, land the missing commit or restore from the backup ref in `evidence`, then re-run. |
| `loop-detected` | A subagent repeated the same tool call and the harness killed it. The killed role is in `role`. | Change the approach or tighten the prompt; a plain retry loops again. |
| `no-review-outcome` | The lens review returned no review (nothing changed since the last lens run). A no-review is not an approval. | Re-run the review after a new commit lands. |
| `ops-merge-base-mismatch` | The ops-fallback branch does not sit on the freshly fetched base (built from a stale local ref). | Reset the branch to the right base, then re-run. |
| `plan-spec-mismatch` | The plan-to-spec gate refused the plan before the branch step. See "The plan-to-spec gate halted the cycle". | As that section says. |
| `plan-timeout` | The plan step's own bound (`PI_ENSEMBLE_PLAN_TIMEOUT_MS`, 30 min) expired and the corrective re-plan did not recover. | `/work N --restart`, or raise `PI_ENSEMBLE_PLAN_TIMEOUT_MS` if planning genuinely needs longer. |
| `pr-not-open:<step>` | The cycle's PR was merged or closed when the step started. See "What `verify-failed:<step>` means, and the caps that split from it". | Check the PR's state; re-run with `--restart` for a new PR. |
| `queue-stranded` | Queue-level: the group was still in the wait list when a halt released every worker. It never dispatched. | Re-run the issue once the halt's cause is fixed. |
| `repeat-finding-seam` | Round 1 of the lens review found the same finding shape across several files: a missing seam, so the driver ran a step-back analysis. | Read the analysis, revise the issue, then `/work N --restart`. |
| `repeat-park` | #1743 — the start was refused before any step ran: two cycles already parked this issue for the same reason, against the same issue text, AND reported it. Nothing was dispatched — no worktree touched, no state file written; headless exit 40 with `issues[].status: "not-started"` and no `handoff` field, and a group sibling of the refusing issue is reported `not evaluated: …`, naming the issue that armed the guard. The full rule (what is remembered, what may refuse, what fails open) is written once in [headless.md → Parks for hosts](headless.md#parks-for-hosts); see also "`/work N --restart` parked again and posted no new comment" below. | Revise the issue body — any substantive edit clears the guard and the next park reports in full — or run once with `PI_ENSEMBLE_REPEAT_PARK=0` to report it regardless. For an open-PR park you can also close or merge that PR, or run `/work N --continue-pr` (the guard stands down for that park, and only that park). `--restart` does NOT bypass it. |
| `repo-root-residue` | The branch step found uncommitted work at the repo root before any develop dispatch. Nothing was deleted. | `git status` at the root; commit, move or ignore the paths, then re-run. |
| `stale-remote-branch` | The branch step found a remote branch of this issue (the cycle's own name, `feature/issue-<n>` or `feature/issue-<n>-*`) that this cycle did not push. Nothing was built, pushed or deleted. See "`stale-remote-branch`: an earlier cycle's branch is on the remote". | Look at the branch; delete it on the remote if abandoned and re-run `/work N`, or open or update its PR by hand. |
| `review-incomplete` | At least one lens gave no verdict, so the six-pass review is incomplete: the diff was not fully reviewed, which is not a rejection. The cap's evidence names each such lane and why — failed its retries, stopped by a cap, returned silence, or `not reviewed` because it gave no verdict within its run bound (`PI_ENSEMBLE_LENS_BOUND_MS`, 30 min, shortened so a round never runs past the review-loop budget, then ended `PI_ENSEMBLE_CHILD_BOUND_GRACE_MS` later and not retried, [#1564](https://github.com/trail-openers/pi-rukas/issues/1564)). The cycle hands off: a draft PR is not marked ready, and nothing is merged. `work-lean` raises the same cap (not `awaiting-human-merge`) for a `ready` PR whose newest `review` step left a lane unjudged or died without recording one — there `issues[].reviewComplete` is `false` and `gates.review.kind` says which of the two happened. | Re-run `/work N` (or `/work-lean N`); read the lane's lens dispatch via `/runs` if it recurs. |
| `token-budget` | A subagent crossed the cumulative token budget you armed for its role (`PI_ENSEMBLE_TOKEN_BUDGET_<ROLE>`) — a cost cap, not a provider fault, and no role has a built-in budget. See "Lens lanes report findings then get killed after a few minutes", which owns the why and the sizing. | Unset the variable (the default). Only size a ceiling deliberately — that section says what the number counts and where it has to sit. |
| `verify-baseline-red:<step>` | The verify command already fails at the cycle's base commit, in the same way. See "`verify-baseline-red:<step>`: the gate was already red at the base commit". | Fix the base first. |
| `verify-env:<step>` | The verify gate reached no verdict on the change. Three shapes raise it: the system refused to start a process, so the command never ran (`[host-resource-exhaustion]`); the command ran and imported nothing — every collected module died on the same import error and no test row failed (`[verify-env-fault]`); or the command ran and printed past the output bound, so what it reported was never quoted in full (`[verify-output-overflow]`). In all three, nothing about the change was judged. See "What `verify-failed:<step>` means, and the caps that split from it". | For the fork shape: free the host's resources, then re-run. For the import-fault shape: sync the environment the project's lockfile pins in the worktree (provisioning owns that; the gate never installs), then re-run — do not read the diff first, it was never judged. For the output-overflow shape: see "`[verify-output-overflow]`: the gate was too chatty to judge". |
| `verify-failed:<step>` | The verify gate ran and judged the change red. See "Outcome-verification gates — `verify-failed:<step>` cap-hits". | Read the per-check evidence in the handoff and fix the code. |
| `verify-timeout:<step>` | The verify command hit its time bound and reached no verdict. See "`verify-timeout:<step>`: the gate did not finish". | As that section says. |
| `toolchain-unsound` | #1879 — the pinned type-checker accepted a file with a known type error (`TS2322` never printed), so every green typecheck this cycle reported means nothing. NOT a verdict on the code: the compiler was the failure. See "A green typecheck meant nothing: `toolchain-unsound`". | Reinstall dependencies (`bun install --frozen-lockfile --force` in the package directory), then re-run `/work N --restart`. `PI_ENSEMBLE_TOOLCHAIN_CANARY=0` skips the check and the notes then say so. |
| `workstream-results-unreadable` | The plan child made `report_workstream` calls but their tool results could not be read from its event stream, so the driver cannot tell which calls Pi accepted. This is a Pi event-shape problem, not a bad plan, so no corrective is spent and no plan-spec verdict is given (#1652). | Check the Pi version against `docs/pi-compatibility.md`, run `test-pi-shape-live.ts`, then re-run. |
| `worktree-listing-unreadable` | The branch step could not read `git worktree list` (bounded; git hung or failed), so it could not tell whether a same-issue worktree holds work. | Clear what blocks git (a stale `.git/worktrees` lock), then re-run. |

The handoff comment quotes 4 concrete recovery shell commands keyed to the cap shape — paste-and-run-ready. The `/work-status` command renders the same postmortem layout from the state file if you'd rather inspect locally.

### Restarting a /work cycle after revising the issue (PR12)

When `/work N` terminates (handoff / aborted / merged) and you've since revised the issue body — typically via `/plan N` after a `step-back-revise-spec` handoff — re-running `/work N` would silently no-op pre-PR12 (the existing state file still showed `status=handoff`, and the loop never re-entered).

Fix: pass `--restart` to wipe the prior state file and start a fresh cycle.

```bash
/work N --restart            # restart the cycle against the (now-revised) spec
/work --restart N             # order-independent — flag can lead or trail
/work N M --restart           # multi-issue + restart also works
```

Without `--restart`, re-invoking `/work N` on a terminal-state file now emits a clear notify pointing at the recovery: *"`/work` for issue #N already terminated as <status>. To start a fresh cycle (e.g., after revising the issue via /plan), re-run with `--restart`..."*.

`--restart` also clears `needs-human-attention` from every issue in the cycle (the restart is the answer to the question the label asks; the next handoff applies it again), so you never have to remove it by hand before restarting.

`--restart` only wipes the driver's state file (`.pi/work-state/N.json`) and that label. Worktrees and feature branches from the prior cycle are NOT removed — the branch step reuses them at runtime: a leftover at the same path with no uncommitted work and no unpushed commits is removed and recreated (the common path, unchanged), but a leftover that HOLDS work is refused instead (see `worktree-dirty-preremove` below). If you want a fully clean slate, salvage any work first, then `git worktree remove --force -- .worktrees/issue-N-*` and `git branch -D feature/issue-N-*` before re-running.

### `/work N --restart` parked again and posted no new comment

**Symptom:** a restarted cycle ends as `intent-park` again, explore ran, but the issue has no second "Cap hit" comment. The handoff reads *"REPEAT of the park reported N min ago (<comment link>) …"*.

**Why:** `--restart` re-resolves the issue from scratch every time. When that fresh resolution parks for the same reason, against the same issue text as the park already reported, a second comment would say nothing new — so the handoff links the earlier one instead (the `needs-human-attention` label is still verified and re-applied). The park is remembered per (issue, cap) in `.pi/work-state/N/park-<cap>.json`, which `--restart` does not wipe, and it covers the three parks a cycle can reach twice: `intent-park`, `plan-spec-mismatch` and `existing-pr-detected`. Any difference — another reason, an edited issue body, a different plan verdict or open PR, a missing or unreadable record — posts a new comment as before. The fingerprint is the ISSUE text: a moved `HEAD` no longer makes a park look fresh (#1743).

**Fix:** none needed; act on the linked comment. Delete the record file if you want the next park reported in full regardless.

**A third identical start is refused (#1743).** Once two cycles have parked the identical park AND actually reported it, the third `/work N --restart` stops at the pre-loop guard with cap `repeat-park` (headless exit 40) before explore or plan is dispatched: no worktree is touched, no state file is written, and the handoff's `REPEAT #N` line names both ways out.

The rule that decides what that stop means — which parks can refuse, that the threshold counts parks actually REPORTED, the forge re-check behind an open-PR refusal, the group scope, the expiry clock a record shares with the artifact sweep, the merge that clears an issue's records, and what `--restart` / `--continue-pr` / `PI_ENSEMBLE_REPEAT_PARK=0` each do — is written once in [headless.md → Parks for hosts](headless.md#parks-for-hosts). What is specific to reading it here: `--restart` does not bypass it (an unchanged issue re-run by a factory is exactly the shape this stops), and the record file itself is the evidence, so deleting it is how you ask for the next park reported in full regardless.

### An adversarial fix pass parked on "removed N origin/main comment line(s)"

**Symptom:** the handoff reads *"adversarial fix pass (<workstream> round N) parked: the fix pass removed N origin/main comment line(s) in <workstream> and wrote no comment in their place (<file>: <line> | …)"*.

**Why:** a fix pass is told to answer review findings, so it parks when it deletes a comment outright while the code stays. It does not park for a reworded or replaced comment (the same diff hunk adds a comment) or for a comment an earlier develop pass already removed: those are listed for the reviewers under "Comments removed by this change", who judge them. Before this, any comment line the whole workstream diff did not keep verbatim parked the pass, and the cap text read *"(evidence detail missing from state)"*.

The park has its own cap, `fix-pass-park` (it reused `verify-failed:develop` before #1349). It is not a rejection by the outcome-verification gate, so do not set `PI_ENSEMBLE_VERIFY=0` for it; the cap text opens *"the adversarial fix pass did not clear"*.

**Fix:** restore the named lines in the workstream's worktree, or reword them in place, and re-run. `PI_ENSEMBLE_COMMENT_RETENTION=0` disables the check.

### An adversarial fix pass parked on "changed <file> — outside its declared paths"

**Symptom:** the `fix-pass-park` reason reads *"<workstream> changed <file> — outside its declared paths and the files the findings name (declared paths: …; finding-named files it admits: …). No finding names <file>. …"* (or *"A finding names <file>, but it does not widen the fence"*).

**Why:** a fix pass may change only the workstream's declared paths (or, undeclared, the files it already changed) plus finding-named files that widen the fence — **tracked at base or already changed by this cycle** (a develop round's own commit counts: the committed base→pass-head diff is a widening candidate too, #1698), unprotected, and in the directory of a declared or already-changed non-root path. A file a driver-dispatched corrective round edited is also admitted when that round's own evidence named it — the driver cannot order an edit and then cap the cycle for making it (#1698). The check runs after the pass, so the edit is not refused up front (#1522); the park names both sets it checked and the worktree that holds the change. Before #1522 it was the bare clause, with neither set nor a recovery.

**Fix:** if a finding's fix genuinely needs the file, the declared scope is wrong: name the file in the issue's scope and re-run `/work <issue> --restart`. Otherwise the pass overreached: revert the file in the named worktree and land the rest by hand, or re-run `/work <issue> --restart`. That by-hand reading is the LENS-fix wording, and the only fix-pass reading left when the driver declined to rewind (the kill switch off, or a stray the fence forbids it to touch) — a fix pass the driver DID rewind is the next entry, where there is no "rest" left to land. The findings the pass answered are in the handoff's plumb report.

### A fix pass reverted files in its own worktree (#1849)

**Symptom:** after an adversarial fix pass, the workstream's worktree has a driver commit titled *"revert out-of-fence fix-pass files"*, some files the fixer wrote are gone, and the handoff or PR carries a *fix pass stray revert* note naming paths, a `refs/pi-rukas/fix-pass-strays/...` ref and a patch file.

**Why:** the pass changed files outside its fence that no admission route could justify — a scratch note, a helper nobody asked for. The driver preserves them (`update-ref` of the pre-revert HEAD into the ref, plus `git diff --binary` of the pre-pass HEAD against the working tree into a patch for uncommitted content, plus a byte-verified copy for anything untracked) and reverts ONLY those paths to the pass's own recorded pre-pass HEAD, then re-runs the pass's checks. This is the LENS-fix shape, which still reverts file-by-file and gets one stray set per round; a second set parks, because a fixer that will not stay inside its fence is not a revert problem. A file the plan fenced in `outOfScope` or that the protected-path gate owns is **never** reverted — those refusals are the gates' decisions, not the driver's. (The adversarial FIX pass no longer reverts file-by-file at all — see the next entry.)

The revert target is `plan.headBefore`, never a corrective round's `headAtRound`: a round's HEAD is recorded after the pass's own commits landed, so restoring a stray to it restores the stray (#1849 review).

**Fix:** none needed for the first set — read the note, which names every reverted path and where its bytes still live. Recover a path with `git show <preservedRef> -- <path>` or `git apply <patchPath>`; the ref also survives the worktree's own history. If the pass then parked on a SECOND set, the fixer is writing files nobody asked for: read its findings, and re-run `/work <issue> --restart` with the scope corrected. `PI_ENSEMBLE_FIX_PASS_STRAY_REVERT=0` turns the driver revert off and returns to parking on the first set.

### The adversarial fix round failed because the fix pass would have reverted a path

**Symptom:** an adversarial fix round fails on `fix-pass-park` and the reason reads *"<workstream> changed <file> — outside its declared paths and the files the findings name (…); the driver rewound this pass's whole delta — N file(s) back to the head the pass started at — preserved at the `refs/pi-rukas/fix-pass-strays/...` ref and patch the `fix-pass-strays-reverted` record names, so nothing is kept of a fix that cannot stand on its own"*. The workstream's worktree is back at the commit the pass started on; none of the pass's edits survive on the branch.

**Cause:** the pass touched a path outside its admitted set — outside its declared paths (or, undeclared, the files it already changed), not named by any finding, not a coupled test or an anchored helper, and not in the cycle's own set of files (what it committed since the cycle base, plus the files it added to its working tree). A partial revert is never shipped: reverting one file of a multi-file fix and keeping the edits that depend on it hands the next reviewer an incoherent tree — a kept file importing what the reverted file no longer defines. So the round fails as a whole: every file the pass changed relative to `plan.headBefore` is rewound together, and one stray the driver may NOT rewind (this workstream's `outOfScope` fence entry, or a protected path) withholds the rewind for the whole pass, including its sibling workstreams' files — the same all-or-nothing rule one level up. The rewind is a driver commit restoring those paths to their `plan.headBefore` content (a file the pass created is removed), never a reset of the branch, so the cycle's own develop work is untouched. The pass's checks are not re-judged after the rewind: the rewound tree is byte-identical to what the pass found, and judging it would report "nothing was fixed" about a tree the driver took back deliberately.

**The other reading of the same cap — nothing was rewound.** The reason can instead read *"… — nothing is reverted here: N file(s) of this pass would have been rewound to the head it started at, and a partial rewind is the half-applied tree this fence exists to refuse"*, or carry the revert step's own refusal (*none of the named files exists in the tree*, an untracked copy that did not verify, a failed revert or commit). In every one of those the tree is EXACTLY as the fixer left it — no driver commit, no preserved ref, nothing to recover — and no part of the pass is kept either, because the round still fails. The `fix-pass-strays-reverted` record is absent, and that absence is the signal: it is stamped only by a rewind the driver actually performed. Read the stray list in the reason, decide whether the fence or the fixer was wrong, and re-run `/work <issue> --restart`.

**Fix:** the pass is not lost — the rewind names where its bytes live. The `fix-pass-strays-reverted` record in the state file (and the note on the handoff and PR body) gives `preservedRef`, `patchPath` and every rewound path. Read the whole pass back with `git -C <worktree> show <preservedRef>:<path>` (the ref points at the pass's final HEAD, so it holds what the pass committed) or apply it with `git apply <patchPath>`; the patch is `headBefore` against the working tree and holds the uncommitted content, and anything untracked is copied (byte-verified) beside it, because a ref cannot reach an untracked file. Then decide which way the fence was wrong: if a finding's fix genuinely needs the stray, the declared scope is what is wrong — name the file in the issue's scope and re-run `/work <issue> --restart`; if the fixer wandered, re-run `/work <issue> --restart` and let the pass work inside the fence. `PI_ENSEMBLE_FIX_PASS_STRAY_REVERT=0` stops the driver rewinding at all, in which case the round parks on the refusal with the tree left as the fixer left it.

### A lens-fix round parked on "changed <file> — outside its declared paths" (#1852)

**Symptom:** a cycle whose adversarial approval followed a lens-fix round parks with cap `lens-fix-scope` and a reason that opens *"<workstream> changed <file> — outside its declared paths and the files the findings name"* (or, for the stricter arm, *"… the revert was NOT attempted because the lens-fix tree is the repo root"*), with `lensWorktreePath` naming the tree and nothing pushed.

**Why:** until #1852 the lens-fix step was the only place in the cycle where a developer wrote code with no scope fence. `inlineLensFixPrompt` printed no declared paths, no `outOfScope` list and no fan-out ceiling; the child write fence covered the whole tree, so anything inside it was permitted; and each landing arm (`integrateLensFix`, the no-committed-fix re-land, `commitLensFixChanges`) committed and pushed whatever it found. On one field cycle that cost ~287M tokens of lens-fix work the next round rejected for widening past the issue's fence. The gate now runs ONCE at the adversarial step, before any landing arm, because every lens-fix push in the driver is reached from there — the worktree arm, the repoRoot arm, the re-land and the bound-kill conversion, which routes back through the same step. It judges the round's own delta (`committedChanges(roundTip, head)` plus the tree's uncommitted and untracked residue) through `postPassFault`, the fix pass's own ladder, so declared paths, finding-named widening, coupled tests, anchored helpers, spec-pattern slots and the one fan-out ceiling are admitted exactly as they are in a fix pass.

The fence the fixer was TOLD about is the fence the gate reads: both render the same plan-time `FixPassFence`, printed verbatim in the fixer's prompt (and in the RE-DISPATCH branch, the second literal that dropped the #1156 rule once). The delta is measured from the round tip recorded beside the fence at dispatch time, never from a fresh HEAD — a fence built from one tip and a delta measured from another is two fences. `test-lens-fix-prompt-fence.ts` pins prompt==fence; `test-lens-fix-fence-landing.ts` is the real-git proof that on base the widening reaches the branch and with the gate it does not.

A stray set the ladder could not justify is reverted ONCE per round through the fix pass's `revertStraysOnce` (the `fix-pass-strays-reverted` record with `source: lens-fix` and `round` names the preserved ref and the patch; those two fields are what make the round's one-shot answerable from the log, since a lens fix has no `adversarial-fix-requested` event to window on). A SECOND set in the same round parks. An `outOfScope` or protected stray is never reverted — those are the gates' decisions. And when the lens tree IS the repo root, ANY stray parks without a revert attempt, because the driver never reverts outside `.worktrees/`.

**Fix:** open the tree in `lensWorktreePath` and `git -C <tree> status`. If a finding's fix genuinely needs the file, the DECLARED SCOPE is wrong — name the file in the issue's scope and re-run `/work <issue> --restart`. If the fixer wandered, revert those paths in that tree and re-run. Before deciding the fence is wrong, compare the park reason with the fence block printed verbatim in the fixer's prompt: the two are the same object by construction, so a mismatch is a bug, not a judgement call. `PI_ENSEMBLE_FIX_PASS_STRAY_REVERT=0` turns the one-shot revert off (the first set then parks on its refusal), and `PI_ENSEMBLE_VERIFY=0` does nothing here — this is not the outcome-verification gate.

### "repoRoot was NOT restored: the discarded state could not be saved"

**Symptom:** a failed consolidation, integration, lens-fix integration or handoff consolidation ends with *"repoRoot was NOT restored: the discarded state could not be saved (`git diff` failed: …), so nothing was reset or checked out — the tree at <path> is left exactly as it was"*. The next `/work` then stops at the branch step with `repo-root-residue`.

**Why:** before a restore resets the repo root it saves what it would discard to `restored-state-*.diff` in the cycle's scratch dir. When that save fails, the root is the only copy of the change, so the restore no longer resets it. Previously a failed save was treated like "nothing to save" and the tree was reset anyway.

**Fix:** the error in the message names the git command that failed and its stderr; fix that first. Then recover the change at the named path by hand (`git status`, `git diff`, `git diff --cached`, and `git cherry-pick --abort` if one is in progress), and clear the root before re-running.

### Build output in the repo root declined the gate (`[build-residue]`, #1421)

**Symptom:** a complete, reviewed, committed change parks as `verify-env:develop` (`verify-failed:develop` before #1421) and the first evidence line starts with `[build-residue]`, naming paths like `target/.rustc_info.json`, `target/CACHEDIR.TAG`, `target/debug/.cargo-lock`, or a `dist/` the bundler wrote. The handoff says the change was never judged. An older build reported the same condition as `verify-failed:develop` with "consolidated verify was refused — repoRoot is dirty (…)", plus a handoff line claiming "consolidation infeasible (work remains on its worktree detached HEADs)" while the commits sat intact in a worktree.

**Why:** every dirty-root gate reads `git status` at the repo root and refuses to mutate a root carrying anything it cannot identify. Build output is untracked and unignored whenever the project's `.gitignore` does not cover where the build actually lands — a cargo workspace whose root is the checkout ignores `console/target/` but not `target/`, so a gate that builds at the root produces the residue that blocks the next gate. Before #1421 that environment refusal carried the code-failure cap, so a finished change was filed alongside diffs the gate had actually rejected.

**Fix:** the named paths are git-ignored, so they are a tool's output — do not inspect the diff first. Keep build output out of the checkout the gate runs in:

- point the build at a directory outside the tree (`CARGO_TARGET_DIR=/tmp/<project>-target`, a persistent target volume, `--out-dir` outside the root);
- or gitignore the output where it lands (`/target/`, `dist/`) so the classifier's `git status --ignored` read can see it is not source.

Clear what is already there, then re-run. The gate does **not** delete anything — build output is preserved like any other file, because a driver that cleans a tree it does not own is the failure class the dirty-root gate exists to prevent.

**What the classifier exempts, and what it never does:** only untracked paths, and only ones git itself declares ignored (`git status --ignored=matching`, so `.gitignore`, `core.excludesFile` and `.git/info/exclude` all count), plus the driver's own scratch (`tmp/issue-<N>/`, `.worktrees/`, `.pi/work-state/`). A **tracked** modification, staged entry, deletion or rename is dirt whatever `.gitignore` says about the path — a file that became ignored after it was tracked still holds uncommitted source. An ignored read that fails classifies every path as dirt, which is the pre-#1421 behaviour: the narrowing can only ever loosen a refusal it has proven wrong, never weaken a gate that could not answer.

### `/work` refuses on a dirty repo root caused by a tool's own local files (#1362)

**Symptom:** `/work N` halts at step 3 (branch) with cap `repo-root-residue` and a plumb report naming a file you never wrote — `.claude/settings.local.json`, an editor's workspace file, an agent's local config. The same file also trips the consolidated-verify and integrate dirty-root gates, so clearing it once by hand only moves the refusal to the next cycle.

**Why:** a repo-root read of `git status --porcelain` cannot tell "the operator's in-progress work, which is a correctness hazard for integration" from "some tool's local settings". Both are dirt, and the branch step hard-blocks on any of it before paying for a develop dispatch. The built-in exemptions are the driver's own scaffolding (`.worktrees/`, `.pi/`, `tmp/`) and no more; nothing about a third-party tool's files is assumed.

**Fix:** opt in, per project, by committing a list of repo-relative prefixes the dirty-root checks and repo-root staging should ignore:

```
# .pi/dirty-root-exempt — one repo-relative prefix per line
.claude/
.vscode/
```

Rules, and **who enforces each** — the exemption has two different answers depending on the question, and reading one where the other belongs is the trap:

| Question | Who answers | Decided by |
| --- | --- | --- |
| Is this dirt? | The four dirty-root gates: the branch step, the preflight, consolidated verify, integrate | **Prefix** — an untracked path under a listed prefix is not dirt, whatever wrote it |
| Is this the cycle's work? | The restore **claim** | **Provenance** — was the path already untracked at cycle start? |
| Should it be stashed? | The abort path's stash pathspec | Nothing — it is unfiltered, because an unstashed path is one the checkout can lose |

- **Untracked paths only.** A modified, staged or deleted *tracked* file under an exempt prefix is still dirt, and a rename always is — so the list cannot hide real uncommitted source.
- **Prefix + `/` boundary.** `.claude` exempts `.claude/settings.local.json`, never `.claudefoo/x`. A path that still contains a `..` segment after normalisation is never exempt, so `docs` does not bless `docs/../.github/x`.
- **Protected paths cannot be exempted.** An entry naming `.github/`, `.pi/`, `CODEOWNERS` or `agents.json` is rejected with a trace and contributes nothing, at any depth; you cannot list away the files that define how your own cycle is judged.
- **Repo root only.** A workstream worktree stages its output exactly as before, so a deliverable inside an exempt prefix is still committed.
- **Rejected with a trace:** absolute paths, any `..` segment, glob characters, anything that normalises to empty, `~`-, drive-letter- (`C:\`) and `$VAR`/`%VAR%`-prefixed entries (none of which this matcher would ever expand), and protected paths. A rejected line is skipped — the good lines beside it still apply.
- **The file is read once per cycle**, before the branch step, from the working tree; `.pi/` is a protected path, so a develop patch cannot widen the exemption mid-cycle. An absent file is an empty list (behaviour unchanged); an unreadable file is an empty list **plus a trace and a handoff record** — a broken config never blocks a cycle that is otherwise clean, and never fails silently. If the cycle then blocks on repo-root residue, the handoff says `the exemption file could not be read: EACCES …` beside the paths: every one of them was judged against an empty list, so a file you legitimately exempted reads exactly like residue.

```bash
cat .pi/dirty-root-exempt            # what this project exempts
# rejected entries and read failures are traced as:
# [pi-rukas] WARN work-driver: .pi/dirty-root-exempt (<repoRoot>) — entry "…" rejected (glob)
```

**A file the cycle itself wrote under an exempt prefix is still yours to see.**
The list decides what counts as *dirt*; it does not decide what counts as *the
cycle's work*, because by the time the restore builds its claim it is too late to
ask git — the abort path's mixed reset has already turned the cycle's staged-new
files into `??`, the same code a tool's stray carries. So the branch step records
the exempt paths that were **already untracked when the cycle started**, as
`dirtyRootExemptBaseline` in the cycle's state file, and the claim spares an
untracked file under an exempt prefix only when it appears there. A file the cycle
wrote under that same prefix — a deliverable in a directory you exempted, a
regenerated cache — is named, and is still moved into a recoverable `git stash`
entry rather than left behind for the next cycle to trip over. Your pre-existing
`settings.local.json` is named by neither: not stashed, not saved, not restored.
Two things follow from the field being a snapshot. It is written once, in the
branch step, and never recomputed — a snapshot taken later would bless the cycle's
own output as pre-existing. And if the state file has no baseline (a cycle started
before this existed, or one whose exempt tree was too large to record — over 500
paths), then **nothing is claim-exempt** and the claim names every untracked path
it finds. That is deliberate: a claim that over-names is a false alarm you can
dismiss, and a claim that says "verified restored" over the cycle's own work is
the failure the field exists to prevent.

```bash
jq .pipelineState.dirtyRootExemptBaseline .pi/work-state/<issue>.json   # what the claim will spare
```

**Do not** use this to work around a genuinely dirty root. If the named file is source you or another workstream wrote, commit or move it — that is what the gate is for.

### `worktree-dirty-preremove` — the branch step refuses a worktree that holds uncommitted work (#475)

**Symptom:** `/work N --restart` (or a fresh `/work N` over a surviving worktree directory) halts at step 3 (branch) with cap `step-failed:branch` and a plumb report reading *“refusing to force-remove existing worktree <path> — it holds unrecoverable work: …”*. No subagent ran; nothing was pushed.

**Why:** the branch step pre-removes a same-named worktree before recreating it, so a resumed cycle is not wedged by its own leftover. But developers are instructed not to commit — a cycle that died mid-develop leaves its diff uncommitted in the worktree, not in the object database. The old `git worktree remove --force` destroyed that with no warning, and deleting unrecoverable work must never be the silent default. The check now runs before the remove: uncommitted files (`git status --porcelain` in the worktree) plus local commits ahead of the base (`git rev-list --count <base>..HEAD`).

**Fix:** the work is still on disk — the path in the plumb report is the worktree itself.

```bash
git -C .worktrees/issue-N-<id> status        # what is uncommitted
git -C .worktrees/issue-N-<id> diff          # the diff
```

- **Salvage it** — `git -C .worktrees/issue-N-<id> diff > /tmp/patch` (and review the diff before deciding), then remove the worktree and re-run: `git worktree remove --force -- .worktrees/issue-N-<id>` and `/work N --restart`.
- **Commit it to a branch** instead, if the work is the branch itself: `git -C .worktrees/issue-N-<id> add -p && git commit`, then push from the worktree.
- **Discard it deliberately** — `git worktree remove --force -- .worktrees/issue-N-<id>`, then re-run. (This is the one place `--force` is safe: you just read what it would destroy.)

A leftover with no uncommitted work and no unpushed commits is still removed automatically — no action needed. The refusal only fires when something unrecoverable is present.

**Build output is not unrecoverable work (#1642).** An entry git itself declares ignored — `!! dist/`, `!! build/`, `!! coverage/`, a wholly ignored `target/` — is a tool's output sitting in the working tree, not content a checkout can move or `git add .` can sweep, so it no longer counts as uncommitted work. Before this, a same-issue worktree where a build had simply run (this repo's own `.pi/worktree-setup` generates `dist/prompts/`) blocked every later cycle for that issue. A `git status` line the guard still counts: a tracked modification (` M a.ts`), an untracked non-ignored file (`?? work.ts`), and any ignored **file** git enumerated (`!! .env`, `!! vendor/.env` — a secret never hides behind an exempted directory name: git collapses a whole directory to one line only when nothing tracked lives inside it, so an enumerated file is genuinely content). The handoff's cause also reads the refusal the branch step recorded (#1642): a `step-failed:branch` whose plumb report names a worktree now says *"a stale worktree left by an earlier cycle for this issue blocked the branch step"* with the salvage path and the exact `git worktree remove --force -- <path>`, instead of blaming a host suspend and handing over a `caffeinate` command. If you see `environment` + `caffeinate` on a branch-step park on an older build, read the `### Plumbing that failed` section — the real reason was recorded there.

### Stale worktrees from terminal cycles — bulk cleanup

**Symptom:** `git worktree list` shows many `.worktrees/issue-N-*` directories from cycles that parked, aborted or handed off. Each one the next cycle for the same issue refuses (the pre-remove guard above), and `git worktree add` / `remove` operations slow down in the presence of the clutter — 30+ leftover worktrees were measured to cause this on one host before they were swept.

**Why they accumulate.** What happens to a cycle's trees depends on how it stopped:

| Stop | What happens to the trees |
|---|---|
| A handoff (a park, a closed issue or PR, a mid-flight cap ending `aborted`) | Work no local branch holds is kept on a stop-salvage ref, then each tree is removed and pruned |
| A provider park (`interrupted`) | Kept; `/work N` resumes the halted step in them |
| A merge hold (`awaiting-human-merge`) | Build artifacts purged, trees kept |
| A signal interrupt, a session quit, a hard kill | Kept; `/work N` resumes in them |
| A direct abort (a throw at the handoff step itself, an unknown step) | Kept, with no teardown |
| A merge | Removed — every tree the cycle owns: the workstream trees, the orphaned owner tree a fence merge left unrecorded, and the integrate tree (`merged` step) |
| A PR merged by someone else | Kept |

A kept tree is not reclaimed by the next start of the same issue: the launch sweep never touches the launching issue's own trees. `/work N --restart` hands them to the branch step's residue pass, which keeps unpushed commits on the same stop-salvage ref and leaves a tree on disk when it cannot write that ref. Another issue's launch sweep only purges them, unless their work is provably on the remote.

**Which ones are safe to remove.** A worktree is safe to bulk-remove when its cycle is **terminal AND the work inside is gone or committed**: the state file at `.pi/work-state/<issue>.json` has `pipelineState.status` of `handoff` or `aborted` (not `running`), and the worktree itself is clean (no uncommitted files, no local commits ahead of its base). A `running` state file with a live owner pid is a cycle that is still in flight — do not touch it. A terminal state file whose worktree holds uncommitted work is a refusal case, not a cleanup case: salvage first (see above).

**The recipe** (run from the repo root, one issue at a time):

```bash
# 1. What exists, and what each holds
git worktree list

# 2. Is the cycle terminal? (status: handoff | aborted is safe; running is not)
cat .pi/work-state/<issue>.json

# 3. Is the worktree clean? (empty output = safe to remove)
git -C .worktrees/issue-<N>-task-a status --porcelain
git -C .worktrees/issue-<N>-task-a rev-list --count origin/main..HEAD

# 4. Salvage anything worth keeping (the diff, if any)
git -C .worktrees/issue-<N>-task-a diff > /tmp/issue-<N>-task-a.patch

# 5. Remove the worktree and prune its administrative record
git worktree remove --force -- .worktrees/issue-<N>-task-a
git worktree prune
```

Repeat per issue. The `--force` in step 5 is safe *only after* step 3 confirmed the tree is clean — the same rule as the single-worktree case above. `git worktree prune` (step 5, second command) drops the administrative record for any whose directory is already gone.

**What is NOT safe to bulk-remove:**

- A worktree whose state file says `status: running` and whose `owner.pid` is alive (the cycle is in flight).
- A worktree that holds uncommitted work, even if its cycle is terminal — that is the `worktree-dirty-preremove` case; salvage or commit it first.
- A worktree for an issue whose state file is missing — the state file may have been `rm`'d by an operator without removing the worktree, so the terminal-status check above cannot be applied. Inspect the worktree directly (`git -C .worktrees/issue-N-<id> status` and `git -C .worktrees/issue-N-<id> log --oneline -5`) before deciding.

There is no built-in bulk-cleanup command. The recipe above is the documented path; a one-liner is tempting but the per-worktree check is what makes it safe, and skipping it is how a clean sweep becomes a data loss.

### The handoff names a stop-salvage ref

**Symptom:** the handoff's worktree state says *"work on no branch — its worktree was removed and this ref is the only place it lives"* and lists `refs/pi-rukas/stop-salvage/issue-<N>/<tree>/<sha>`.

**Cause:** the handoff removed a tree that held work no local branch held: commits on a detached HEAD, or staged, uncommitted and untracked non-ignored files, which are kept as one snapshot commit on top of the tree's HEAD (a staged file keeps its working copy). Untracked ignored files (build output, `.env`) are not kept.

**Fix:**

```bash
git for-each-ref refs/pi-rukas/stop-salvage/issue-<N>/
git log --oneline <ref> --not --branches     # what only the ref holds
git show <ref> --stat                        # a snapshot commit of uncommitted work
git switch -c <name> <ref>                   # or cherry-pick onto the feature branch
git update-ref -d <ref>                      # once the work is somewhere else
```

The refs survive a park and a rerun; a proven merge of the issue deletes them. A "retained worktrees" entry instead means a merge hold kept the tree, or its salvage or removal failed (the trace has the reason): inspect the tree, then `git worktree remove` it yourself.

No ref is written for work a local branch already holds, which after a consolidation is usually the unpushed feature branch alone. A `/work N --restart` after the mainline moves resets that branch to the new base; the old tip then lives only in the branch reflog and the new cycle's `branch-reset` event, so push the branch (or tag its tip) before restarting.

### `lens-fix-not-integrated` — the fix never reached the branch

A lens-fix round ran but its output did not land: either the integration failed (a dirty repo root, an apply conflict, a git error) or the fixer wrote nothing in any worktree. The cycle now halts here.

It used to continue. The failure was recorded in `plumbReports` rather than the event log *specifically* so the log tail would stay `adversarial-approved` and routing would carry on — which meant the one consumer that could have acted on it never saw it. The next round then re-read `origin/<base>..origin/<branch>`, which had not moved, and re-reported the identical findings at escalating severity until the round cap fired. Measured on one cycle: two full review rounds after the driver had already logged that it refused to integrate, with the whole review budget spent on a defect that was already solved on disk. Same shape on its next two attempts.

**The fix may still be on disk.** Check `git -C .worktrees/issue-<N>-<id> status` before re-running — the developer's work is usually there, uncommitted.

**A kill is not the same as a fix that wrote nothing.** If the trace shows `lens-fix killed at its bound (killCause=…)`, the round is the [#1779](https://github.com/trail-openers/pi-rukas/issues/1779) shape, not this one: the fixer committed and was killed before its own push, and the driver turns that into a partial fix the adversarial gate reviews and integration lands. See "A lens-fix was killed at its bound" (and, for what that kill's handoff should say, "A lens-fix was killed at a bound and the handoff blamed the provider, the host or "the deadline"" — #1798). What is left here is a fix that reached the adversarial gate and still did not land — an apply conflict, a dirty root, or a git error — and the distinction matters because the remedies differ: land a named sha by hand here, re-run the round there.

**A committed fix that could not be integrated is named.** When the fixer committed and the pick onto the branch failed, the handoff gives the fix's sha, the worktree holding it and the conflicting paths — the PR does not contain that commit, so land it by hand before merging. On an older build the second lens-fix round parked this way on its own: integration re-picked a commit that was already on the branch behind the tip (`Committing is not possible because you have unmerged files` in the evidence), stranding the round's real fix one commit ahead in the worktree. Fixed: a commit already in the branch's history is skipped.

### A retried step started on a clean tree — where did the lost attempt's work go?

When a `develop` or `lens-fix` child is lost (a severed provider connection, a watchdog kill) and the router retries the step, the driver first saves what the dead child left in its worktree and then cleans the tree, so the retry no longer parks on its predecessor's dirt (#1391: on an older build, `lens-fix-reposition: worktree has uncommitted changes: …` one second into the retried round). The work is in two places, both named on the `↻` retry line, in `/work-status` (`retry-tree-clean`) and in the handoff ("Work lost step attempts left behind"):

- a ref, `refs/pi-rukas/retry-preserved/issue-<N>/<step>-<k>` — `git show <ref>` to read it, `git checkout <ref> -- <path>` to restore a file;
- a patch, `tmp/issue-<N>/retry-<step>-<k>.patch` — `git -C <worktree> apply <patch>`. The retried child is told about it and may already have applied it.

A tree carrying commits is never reset (`kept`): the develop retry builds on them and lens-fix integration lands them. If the save itself fails, nothing is cleaned and the cycle parks at `step-failed:<step>` with the git error as evidence — the tree still holds every byte the child wrote. The `adversarial` step's tree is never touched: its uncommitted diff is the work under review.

### A lens-fix was killed at its bound — where did the fixer's commits go?

Symptom: the trace says `lens-fix fixer armed — bound 23m (ceiling 45m, reserve 10m, budget left 33m)` followed by `lens-fix killed at its bound (killCause=timeout) with N commit(s) … routing to the adversarial gate` — or the `develop (fix pass)` form of the arming line. On an older build the cycle then parked at `step-failed:lens-fix` with commits sitting in `.worktrees/issue-<N>-<id>` that nothing on the branch or in the PR described. Those commits were the round's actual work: the fixer had written them down and was killed before its own commit-and-push ran, and the driver treated the kill as if nothing had happened.

Measured on three real bound-expiry kills: two committed nothing in ~25 minutes, and the third committed and was stranded by the HALT. This is the **one** narrative for the conversion and the landing; `configuration.md` names the knob and links back here, and the `lens-review-timeout` / `lens-fix-reposition` cap rows point at this section rather than restating the rules. What changed:

- **Every fixer dispatch traces its bound once**, at the moment it is resolved: `lens-fix fixer armed — bound 23m (ceiling 45m, reserve 10m, budget left 33m)`, where the reserve is the owed lens round's floor (`lensRoundReserveMs()`, `MIN_USEFUL_MS["lens-review"]`) the budget withholds from the fixer. When nothing is armed it says so — `lens-fix fixer ran UNBOUND — enforcement is off (PI_ENSEMBLE_REVIEW_ENFORCE)` or `… no review clock on the state …`. Before this an un-armed fixer emitted no line at all, so a long child's death could not be attributed to a clock.
- **A kill that left commits is a partial fix, not a failure.** Classified inside the lens-fix step, before the router sees the tail: a completed lens-fix carrying `partialAfterKill` (the kill cause, the commit SHAs, the child's exit code and a short excerpt of the kill's error tail) is APPENDED AFTER the `dispatch-failed`. The failure is kept on purpose — it is the record that a child was killed and which bound fired, and a cycle whose log shows only a clean completion cannot be audited. The completion is the step's tail, which is what the router reads (`failureEventOf` answers from the final event of a single-dispatch step), so the retained failure behind it is evidence, not a verdict: the step routes to the adversarial gate — which re-reviews the diff, so the work is never merged unreviewed — and `integrateLensFix` lands it through the ordinary gate. Nothing is landed inside the step and no approval is faked. One `plumbReports` entry names the cause and the SHAs, so the handoff reads "converted from a bound kill", not "completed cleanly".
- **The lens worktree is moved onto the landed commit.** A converted kill leaves the fixer's commits in the lens tree, and the NEXT round's reposition gate reads that tree — a tree still holding commits the branch lacks parks as `lens-fix-reposition`. So when the conversion succeeds the tree is checked out detached at the commit the branch now carries, the same way `integrate()` resets the worktrees it applied, with a bounded argv-form git call inside the lens tree. The trace is `lens-fix-reposition: lens worktree moved to <sha> — the next reposition sees already-at-tip`, and the next round's gate answers `already-at-tip`. A move that fails is traced (`the worktree could not follow the tip (…)`), is NOT fatal, and leaves the next round's existing reposition logic to handle the tree exactly as it did before.

  The conversion has **four** preconditions and refuses on any one of them, tracing why (#1789 — each refusal leaves the `dispatch-failed` in place, so the ordinary cap fires and the handoff names a real failure):

  1. **the tail must be this round's dispatch.** The classifier reads the LAST event of the log, so it joins that event to the dispatch by `jobId`: `runSingleDispatch` mints the id once, hands the same string to the write-ahead marker, to the child as its `runId` and to the completion event, and reports it back to the caller before awaiting. A `dispatch-failed` carrying any other id — a retry's, a step-back's, a resumed cycle's — is somebody else's death, and converting it would delete the evidence of a failure this fixer did not cause. The claim is proved, not believed: the completion event carries the driver's id only when the child's transcript basename is `<id>-<role>`, optionally with the batch tag and seq `transcriptPathFor` writes for a `dispatch_parallel` member (`<id>-<role>-<tag>[-<seq>]`), so a fabricated id never becomes an event identity and a tagged member is still recognised as its own dispatch. The join is asserted directly in `smoke-tests/test-lens-fix-jobid-join.ts`.
  2. **the kill must be the fixer's own bound** — `timeout` or `child-bound`, the two causes a bound produces. Everything else (`abort`, `inactivity`, `tool-inactivity`, `loop`, `token-budget`) is a different diagnosis with its own fixed-literal cap.
  3. **the kill must not be the caller's cycle deadline.** A "timeout" the caller's clock armed carries `killedAtCycleDeadline` on the tail; the cycle itself is out of time, and the one answer that must not happen is advancing to the next step.
  4. **the tree must hold commits ahead of the round tip** captured before the dispatch started — the same no-commits case that parks today, and the reason the trace distinguishes `with no commits` from `no commits ahead of the round tip`. A range git could not READ is not the same fact as a range with no commits: the first traces `the commit range … could not be read` and the second `no commits ahead of the round tip`, and both halt. Commit ids are validated (`^[0-9a-f]{7,40}$`, one line) before they go into a revision range, so a malformed capture halts rather than running a range nobody intended.

What still parks, deliberately:

- a killed fixer that committed **nothing** — nothing to land, so the step HALTs with `step-failed:lens-fix` as before, and the uncommitted dirt is still saved to a ref and a patch (see the section above);
- a kill whose cause is **not** the fixer's own bound — `abort`, `inactivity`, `tool-inactivity`, `loop`, `token-budget`, or a provider error. Those are different diagnoses, each with its own fixed-literal cap, and converting them would delete the evidence that made them diagnosable;
- a kill the **caller's cycle deadline** produced, whatever cause string it carries — the trace says `lens-fix killed at the caller's cycle deadline … converting would advance a cycle that is out of time`;
- a tree that has **diverged** from the branch — its commits are not a fast-forward of anything, so landing them silently would be guessing. It backs up and parks with the backup ref in `evidence`: `git show <ref>` to read the commits, `git cherry-pick <sha>` on the branch to land them.

A fixer whose commits sit strictly on top of the branch tip but whose conversion never ran (an older build, or the knob below) is `unlanded`: the reposition gate backs the tree up to `refs/pi-rukas/lens-fix-backup/issue-<N>/<n>` (the highest `<n>` is the newest; `git for-each-ref refs/pi-rukas/lens-fix-backup/issue-<N>/` lists them) and parks, and the gate's own text names the SHAs. The gate itself never touches the main checkout — it fetches, reads status, fast-forwards or detaches the lens tree, and writes the backup ref, nothing else.

Escape hatch — `PI_ENSEMBLE_LENS_FIX_LAND_AHEAD=0` turns the partial-fix conversion off, restoring the pre-#1779 shape: a bound kill that committed keeps its `dispatch-failed` tail and HALTs with `step-failed:lens-fix` → handoff. It governs the conversion alone; the reposition gate has no landing arm to disable, and an unlanded or diverged tree backs up and parks whatever the knob says.

### A lens-fix was killed at a bound and the handoff blamed the provider, the host or "the deadline" (#1798)

Symptom: the cycle parks at `step-failed:lens-fix` and the handoff reads

```
Cause: environment — the step failed and the driver recorded no structured cause for it
What you can do: clear the environment fault the evidence names (the provider, the host or the deadline), then re-run /work N
```

— while the trace above it shows the child producing output until seconds before the kill, and the trace line `lens-fix fixer armed — bound 45m (ceiling 45m, reserve 10m, budget left 78m)` shows pi-rukas arming the bound that fired. Nothing in the environment had failed. An operator who followed that advice restarted the cycle and burned the same hours; worse, "the deadline" in that sentence names `PI_ENSEMBLE_CYCLE_DEADLINE`, a pi-rukas knob, which read like the host's clock.

**Cause:** the bound's *duration* was kept and its *source* thrown away. `reviewFixDispatchBound` resolves `min(the fixer's own ceiling, what the review budget leaves)` and used to return the number alone, so a fixer killed at its 45-minute `PI_ENSEMBLE_LENS_FIX_BOUND_MS` ceiling was indistinguishable — in the completion event, in the cap and in the cause table — from one killed by the 90-minute review clock or by the spawn backstop. The generic `step-failed` entry answers from the failure *kind*, and a bound kill's kind is `timeout`, which maps to `environment`.

**What changed (#1798):** the resolver now returns `{ boundMs, source }` and the source travels with the kill — onto the `DispatchResult`, onto the `dispatch-failed` event (so a resumed cycle classifies its own kill identically), and into the kill's own text:

```
[pi-rukas] killed after 2700000ms at pi-rukas's own fixer-bound bound of 45m (PI_ENSEMBLE_LENS_FIX_BOUND_MS) (override: PI_ENSEMBLE_LENS_FIX_BOUND_MS)
```

The cause classifier reads that back and answers `pi-rukas` with a concrete action instead of the generic environment sentence:

```
Cause: pi-rukas — the lens-fix developer was killed at 45m by pi-rukas's own time bound — the child was working, the provider and the host were not at fault
What you can do: raise PI_ENSEMBLE_LENS_FIX_BOUND_MS (the fixer's own ceiling, 45 min by default) and re-run /work N — the PR is still open and the review findings are posted to it, and the fixer's commits, if it made any, are already landed by the partial-fix path
```

Three sources, one knob each, and the backstop is never one of them: `fixer-bound` → `PI_ENSEMBLE_LENS_FIX_BOUND_MS` (the fixer's own ceiling won); `review-clock` → `PI_ENSEMBLE_REVIEW_WALL_CLOCK_MS` (the loop left less than the ceiling, so the wall clock set the bound); `cycle-deadline` → `PI_ENSEMBLE_CYCLE_DEADLINE` (the caller clamped what both above resolved to). The source is decided from the same comparison the arithmetic made, so the number and its attribution cannot disagree, and it is recorded by the step that armed the bound — never re-derived from a duration after the fact.

**What still says `environment`, deliberately** (these are the shapes the fix must not swallow — asserting them is the point of `smoke-tests/test-work-driver-lens-fix-kill-cause.ts`):

- a provider **error-stop** (`stopReason: "error"` / a `providerMessage`) keeps the provider verdict even if a bound was armed — an outage is not a knob;
- a kill with **no recorded source** — the role backstop, a per-child run bound, a PM dispatch — keeps the generic entry and the backstop/per-role knob names it named before;
- a kill whose cause is **not** a bound (`inactivity`, `tool-inactivity`, `loop`, `token-budget`, `abort`) keeps its own diagnosis: raising a bound does not stop a silent child, so re-badging one as "our clock" would send the operator to the wrong number;
- **any other step** — the verdict is lens-fix-only. `develop` timeouts have their own caps (`child-timeout`, `spawn-backstop`) and #1769 owns the adversarial fix pass.

If a bound kill still reports `environment` on a current build, the source did not reach the classifier: check that the `dispatch-failed` for the step carries either `fixerBoundSource` or the `… at pi-rukas's own <source> bound of Nm (<ENV>)` clause in `errorTail`. An event with neither is a kill no fix-loop bound claimed, which is the honest `environment` answer — there is no escape hatch to turn the attribution off, because a kill with no recorded source already behaves exactly as it did before #1798.

**Related:** the fixer now commits per finding rather than after a full suite, so the work a bound kill interrupts is already on disk and gets landed by the partial-fix path above (#1779). A round that repeatedly dies at its ceiling while committing little is a finding about the *findings*, not the clock: the round is too large, and raising the bound buys a longer wait for the same incomplete round.

### A second `commit-pr` after `lens-fix`, then `integration-worktree-violation` and a non-fast-forward push

Symptom: after `lens-fix` and a long re-review the driver ran `commit-pr` again instead of `lens-review`, logged `integrate worktree creation failed … refusing to force-remove existing worktree …/issue-<N>-default — it holds unrecoverable work: (unpushed commits: N)` and `! [rejected] … (non-fast-forward)`, and parked. Two causes, both fixed: a `dispatch-slow` event (any dispatch past the slow-run threshold) was appended after the step's verdict, and the driver routes on the last event — so the approval was shadowed and the cycle fell through to `commit-pr` (#1235); and the fallback's integrate worktree treated the cycle's own workstream tree as a foreign leftover (#1185). On an older build the work is intact in `.worktrees/issue-<N>-<id>` (detached HEAD) — cherry-pick it onto the branch.

### The ops fallback committed, nothing was pushed, and the next `commit-pr` refused `issue-<N>-integrate`

Symptom: a `commit-pr` that fell back to the ops dispatch committed in `.worktrees/issue-<N>-integrate` but no new commit reached the PR. A later `commit-pr` (a resume or a CI-fix round) then halted with `integration-worktree-violation`: `refusing to force-remove existing worktree …/issue-<N>-integrate — it holds unrecoverable work: (unpushed commits: N)`. On some builds the tree was removed silently instead, and the commit was lost.

Cause (#1173, #1100): the driver created the integrate tree on a **detached HEAD**, because it passed the branch's SHA to `git worktree add`, not the branch name. The prompt said the tree was on the branch. So the ops child's commit never moved the branch, and `git push -u origin <branch>` pushed nothing. Fixed: the tree is now created on the branch (a missing branch is created at the base). The fallback prompt also forbids creating or switching to any other branch.

A stale integrate tree whose only loss is commits, and which is detached or on the cycle's own branch, no longer refuses. Its commits are kept on `refs/pi-rukas/integrate-backup/issue-<N>` and the tree is recreated. The commit-pr plumb report names the ref: `The stale integrate tree's unpushed commits were kept on …`. A tree with uncommitted or non-regenerable ignored files, or one on a different branch, still refuses. Recover a kept commit with `git log refs/pi-rukas/integrate-backup/issue-<N>` / `git cherry-pick refs/pi-rukas/integrate-backup/issue-<N>`.

**One ref per issue (#1396).** The namespace holds at most `refs/pi-rukas/integrate-backup/issue-<N>` — one ref per issue, replaced in place on every re-entry — so a cycle that re-enters `commit-pr` twenty times leaves one ref, not twenty (`git for-each-ref refs/pi-rukas/integrate-backup` counted refs growing one per SHA before the fix). It therefore names the **last** kept HEAD only, and an older re-entry's backup is replaced. That is not a new loss channel: the driver force-removes the tree that held the older HEAD immediately after writing the ref, and every removal decision refuses first whenever a tree holds uncommitted or non-regenerable work — so nothing the ref protected had survived anyway. To drop the ref when you are done with it: `git update-ref -d refs/pi-rukas/integrate-backup/issue-<N>`.

**Backup refs are deleted on merge.** Once the driver has proved the merge, it deletes every `refs/pi-rukas/*` ref of the cycle's issues — `lens-fix-backup`, `retry-preserved`, `fix-pass-strays`, `integrate-backup`, `stop-salvage`, and the slug-keyed `lens-fix-backup/issue-<N>-<title>/…` refs older builds wrote. They exist for a rerun of the issue, and a merged issue has none. Not all of that content is on the mainline: a reverted fix-pass stray or a diverged lens-fix backup is gone after the merge, so recover it before the PR merges. A cycle that parks or stops keeps its refs, so the ref a park names still resolves on a rerun; so does a merge only the ops fallback reported. An issue closed without a merge keeps its refs until you delete them with `git update-ref -d`.

**The replaced sha is named (#1396).** When a re-entry overwrites a ref that pointed at a *different* commit, the commit-pr plumb report and the handoff name it: `It replaces an older backup of \`<sha>\`, which no ref now names`. After that write nothing in the ref namespace points at the older commit.

**Recover it promptly — `git reflog` is not a route (#1396 adversarial round).** The tree that held the older HEAD is force-removed immediately after the ref is written, and `git worktree remove --force` deletes `.git/worktrees/<name>` — **its reflogs included**. So the reflog of the integrate worktree does not exist by the time the halt is read, and "check the reflog there" is a dead instruction. What still works, in this order:

1. `git fsck --unreachable` at the repo root, and look for a commit carrying the consolidation message.
2. Pin it the moment you have the sha: `git branch rescue-<sha> <sha>` — any ref makes it reachable, and gc skips it thereafter.

Both race **auto-gc**: an unreachable commit is pruned once it ages out of the reflog-expiry window (`gc.reflogExpire`, 90 days by default but immediate for objects that were never in a reflog), so "later" is not a plan. A re-entry that writes the same sha again names nothing superseded: nothing was lost.

A kept ref is **not** re-applied automatically: the next commit-pr regenerates the consolidation from the develop patches, so the ref exists only for manual recovery.

**A `git worktree list` that cannot be read refuses the whole creation (#1396).** The registration check that decides whether a stale `issue-<N>-integrate` tree is driver residue used to read an unreadable listing as "not registered" — which skipped the commit-keeping path entirely and let the driver force-remove a tree it had never proved was residue. It now uses the strict listing: one retry at 250 ms, then a `WorktreeScanError` naming the git error, **nothing removed** — the tree stays on disk and stays registered, exactly as in the sibling-scan refusal above. The halt surfaces as `integration-worktree-violation`; read its plumb report for the underlying git error (a stale lock, a permissions problem) rather than re-running blind.

### CI failed, the driver "fixed" it, and CI failed on the same commit again

Symptom: after `ci-status: failure` the cycle ran `develop → adversarial → commit-pr`, logged `commit-pr re-entry — open PR #<N> already heads <branch>; integrate/prCreate skipped`, and `ci` then watched the unchanged head until the retry cap. The re-entry guard treated every open PR as a finished `commit-pr` and never pushed the fix. Fixed: a second `commit-pr` now measures the worktrees against the branch, and work the branch lacks is integrated onto the branch's own head and pushed fast-forward to the PR that is already open (`commit-pr second round` in the trace). On an older build the fix is intact in `.worktrees/issue-<N>-<id>` — cherry-pick it onto the branch and push.

If the cycle's PR was **merged or closed** in the meantime, the second `commit-pr` parks (`pr-not-open:commit-pr`, "PR #<N> is MERGED, not OPEN"; `verify-failed:commit-pr` before #1349) without touching the branch — it used to rebuild the branch from base and push over the remote (the non-fast-forward rejection). The new work is in the worktree; open a new issue or PR for it.

### `integration-verify-failed` — the consolidated tree does not build

`commit-pr` runs the project's `.pi/verify-cmd` against the **integrated** tree, between the commit and the push. Everything upstream saw one workstream in isolation: the develop gate ran inside a single worktree and adversarial reviewed a single worktree's diff. Two workstreams that each pass alone can still fail together — one renames or deletes what another still refers to — and that defect is *created* by integration, so integration is the only place it can be caught.

When it fires, **nothing was pushed and no PR exists**. The failing output is in the plumb-report on the handoff. Typical cause: one workstream moved or removed a symbol another still calls. Fix the interaction and re-run.

Unlike other `commit-pr` failures this does **not** fall back to the LLM ops dispatch. That fallback exists to absorb environment variance (an apply conflict, a rejected push); "this does not build" is a verdict, and letting ops push the identical tree would make the gate one that cannot fail.

Projects with no `.pi/verify-cmd` skip the check entirely and are unaffected.

A run killed at its bound (`PI_ENSEMBLE_INTEGRATION_VERIFY_TIMEOUT_MS`, 15 min by default) is not a verdict that the tree does not build. It parks as `verify-timeout:commit-pr` instead, and nothing is pushed.

**A gate that was already red at your base commit no longer parks the cycle (#1404).** When the consolidated verify fails, the driver runs the SAME command once more against the cycle's original base commit in a throwaway worktree, and compares the failing test names — parsed from the loop's `FAILED:` markers, from the raw stream rather than the bounded tail, which elides all but the summary. Names that fail at base too are **pre-existing**: the gate owns them, not your diff. If every failure is pre-existing the cycle continues, pushes, and opens the PR, with the names listed in the PR body and carried on the plumb-report so the handoff says which red tests the gate had been blaming unfairly. Anything else still parks, and the park reason names **only** the tests that pass at base — an operator told to "fix the consolidated tree" for five red tests, three of which the base already had, wastes three inspections on gate rot.

Three things the probe cannot do, all deliberate:

- **It cannot turn a red gate into a pass.** The continue decision hangs off the caller, and the gate's `ok: false` verdict is what licenses it; a probe that established nothing never sets the flag.
- **It cannot excuse a failure it cannot name.** No `FAILED:` marker (a `tsc` or biome error prints none), a collapsed `… and N more` summary, a base run killed at its bound, or a base run that exited non-zero while its own tally said `F: 0` — every one of those is `unattributable`, and absence of evidence is never read as evidence of innocence.
- **It must be given the cycle's ORIGINAL base.** `pipelineState.baseSha`, not a followup round's `followupBase` — the latter already carries this cycle's own commits, which would excuse every failure as pre-existing.

A green gate pays nothing: the probe runs only after a failure, so healthy cycles are untouched. Fix the gate itself at some point — the names in the PR body are the list, and until you do, every cycle on this project carries a red baseline the driver has to work around.

### How a subagent's life is bounded

Two mechanisms, and only one of them is meant to fire in normal operation.

| Mechanism | Default | Env var | What it is for |
|---|---|---|---|
| Inactivity watchdog (model silence) | 30 min of **zero stdout** while no tool call is in flight | `PI_ENSEMBLE_INACTIVITY_TIMEOUT_MS` (`0` disables only this watch) | The real hang detector for a stalled model turn. A healthy child emits an event at every turn boundary, so silence — not slowness — is the signal. |
| Tool-inactivity watchdog | 60 min of **zero stdout** while a tool call is in flight | `PI_ENSEMBLE_TOOL_INACTIVITY_TIMEOUT_MS` (`0` disables only this watch) | The bound for a silent *tool* — a long bash (the full offline gate, a CI watch) is the normal shape, a wedged tool the bad one. One poll, two budgets: while the in-flight set is non-empty this bound applies, otherwise the model-silence bound. |
| No-progress watch (opt-in) | Off; when set, at least 30 min (60 min with a tool call in flight) without a tool result, new tool output or a changed turn | `PI_ENSEMBLE_PROGRESS_SILENCE_MS` (unset or `0` = off) | A child that still emits — repeated identical turns, token growth, steer echoes — but gets nowhere, which the silence watchdogs cannot see. Kill cause `no-progress`; not retried, since a re-spawn replays the stall. |
| Runaway backstop | none unless set (#2759) | `PI_ENSEMBLE_SPAWN_TIMEOUT_MS` | Catches a child looping forever while still emitting events, which liveness cannot see (the no-progress watch, when set, ends it sooner). Nothing else should reach it. |

This replaced a table of six per-role wall-clock caps. Those were raised twice — [#296](https://github.com/trail-openers/pi-rukas/issues/296) and [#553](https://github.com/trail-openers/pi-rukas/issues/553) — and both times the finding was the same: the number was too small for a *healthy* child. Provider speed varies by an order of magnitude, so a wall-clock number never means the same thing on two models, and the per-role table had already drifted out of sync with this documentation.

There is no token-budget row: **no role has a built-in token budget**. The only ceiling is the opt-in `PI_ENSEMBLE_TOKEN_BUDGET_<ROLE>`, and "Lens lanes report findings then get killed after a few minutes" (next section) is its one owner.

**If a child hits the backstop**, treat it as a decomposition problem, not a budget one: two hours of continuous output without finishing means the workstream is too large or the child is looping. Split the issue, or take over manually.

### Lens lanes report findings then get killed after a few minutes

**Symptom.** A six-pass review reports `review-incomplete` naming one or more lanes, and those lanes' replies contain substantive findings — the lane was doing its job. The lane's dispatch report says `killed: token-budget`, usually a few minutes in.

**Cause** ([#952](https://github.com/trail-openers/pi-rukas/issues/952), fixed under [#1642](https://github.com/trail-openers/pi-rukas/issues/1642)). Before this fix `code-review-specialist` shipped a built-in cumulative budget of 8 000 000 tokens — a single measured number from one repo on one model lineup. That sum counts `cacheRead` on every turn, so it is dominated by re-reading context rather than by work: lens children measured 20–40 M tokens and a large codebase moves the whole distribution up. The healthy children on those models were the ones being killed, and because a killed lens leaves the review incomplete the cycle re-runs it — the capped spend paid twice.

**Fixed.** The default is now OFF for every role (`tokenBudgetFor` in `extension/src/spawn-token-budget.ts` returns 0 when the env is unset). What still bounds a lens is unchanged and unrelated to this cap: the loop detector, the two inactivity watchdogs, and the lens run bound (`PI_ENSEMBLE_LENS_BOUND_MS`, 30 min) — a *stuck* reviewer is still bounded; a merely expensive one is not.

**To opt in to a ceiling** — export it for one role only, sized to that model and repo:

```bash
# Well above the slow-notice thresholds, so the wrap-up steer is reached
# long before the kill.
export PI_ENSEMBLE_TOKEN_BUDGET_CODE_REVIEW_SPECIALIST=200000000
```

**What the number counts.** A token count, never a cost: the per-message sum of `input + output + cacheRead + cacheWrite` (the same sum `extension/src/pi-usage.ts` accumulates), re-billed on every turn that re-reads context. That is why a bare figure is a trap — set it **well above the slow-notice token thresholds**, which `PI_ENSEMBLE_SLOW_NOTICE_TOKENS` arms (20 M at the first level, doubling from there). A ceiling at or under those numbers fires the kill before the courtesy steer has anything to do; 200 M is a ceiling on runaway work, 20 M is a ceiling on ordinary work.

The value is read **per dispatch**, when the tracker is built, so changing it needs no restart and only affects children dispatched afterwards. A child inherits the environment of the session that exports it — export it before launching `pi` for every child of that session, or set it in the driver's environment for the cycles it runs.

Crossing an armed budget steers the child to wrap up, then kills it after `PI_ENSEMBLE_CAP_KILL_GRACE_MS` (5 min) with `killCause: token-budget`. `0` or unset means no ceiling (the default). Note what the ceiling does *not* cover and what it actually costs: an armed budget never applies to `ops` children, nor to anything under `PI_ENSEMBLE_DISPATCH_CAPS=0`, and because the kill lands only after the grace period a killed child spends a little **more** than the armed figure. The other roles take the same form: `PI_ENSEMBLE_TOKEN_BUDGET_DEVELOPER`, `PI_ENSEMBLE_TOKEN_BUDGET_EXPLORE`, and so on — hyphens in a role name become underscores in the key.

### A reviewer ran for hours after saying it was finished

**Symptom.** An adversarial review or a lens lane costs 80 M tokens or 400+ turns, and its reply opens with "verification complete, writing the verdict" and a parseable `VERDICT:` line — followed by hundreds more tool calls. Nothing capped it: the run completed, the verdict parsed, and the cycle paid for the tail.

**Cause** ([#1827](https://github.com/trail-openers/pi-rukas/issues/1827)). Every cap that watches a child watches for the *wrong* signal here. The loop detector keys on tool+args, so a child that varies what it runs never repeats a fingerprint; the two inactivity watchdogs need silence, and this child is producing output; the token budget is off by default; the child bound was never armed for the adversarial reviewer at all, because `runAdversarialLoop` spawns it with no `childBoundMs`. The same hole let a lens child re-open its own `SKILL.md` for hundreds of turns — alternating `read`, `cat` and `grep`, which is the specific pattern no fingerprint-based cap can see.

**Fixed.** Three structural bounds, all keyed on what the live stream says rather than on how long or how loud the child is:

| Bound | Fires when | Recorded as |
|---|---|---|
| Post-verdict stop (`adversarial-developer`, **opt-in**) | an assistant `message_end` contains a `VERDICT:` value `parseVerdict` would accept — the child is ended **as done**, its later tool calls never run | `reviewStopReason: "review-post-verdict"` — **not a kill cause**; `ok` stays true and no failure path reads it |
| Skill re-read cap (both reviewer roles) | the child opens its **own** `SKILL.md` more than `PI_ENSEMBLE_REVIEW_SKILL_READS` (3) times, by the top-level **or** the nested codemode shape: steer at N+1, end at N+2 | kill cause `review-skill-reread` |
| Lean step child bound (`build` / `specify` / `challenge` / `review` child) | the child outlives what its `WorkConfig.budgets` row AND the run's cycle deadline leave outside the handoff allowance: wrap-up steer, then kill. A lean cell that overran the deadline with no handback, an empty result document and no patch although the workspace held edits is this bound arming nothing — check `PI_ENSEMBLE_LEAN_STEP_DEADLINE_BOUND`, `PI_ENSEMBLE_DISPATCH_CAPS` and the trace line `lean step bound:` before raising the minutes row | kill cause `child-bound`, `killBudgetMs` the bound that ended it |
| Adversarial run bound (`adversarial-developer`) | one review round outlives `PI_ENSEMBLE_ADVERSARIAL_BOUND_MS` (unset by default, #2759): wrap-up steer, then kill after `PI_ENSEMBLE_CHILD_BOUND_GRACE_MS` (clamped to the cycle deadline like every other child bound) | kill cause `child-bound` |

**Why the stop is not a kill cause.** `killCause` is the failure-or-cap vocabulary — `describeOutcome`, the step router, the cap-kill recorders, `killDetail` and the completion event all read it and treat a member of it as something that went wrong. A completed review recorded there gets marked failed by whichever consumer forgets an exemption, so a clean end has its own field. Only the two bounds that actually **end** the child as a kill arm the one-way "bound armed" flag that stands the advisory steers (slow notice, turn nudge, child-bound wrap-up, caps steer) down; the re-read cap's N+1 steer is advisory and does not arm it, because that steer often works and the child carries on reviewing. The stop also stands down while the child has already reported or the current segment is inside Pi's in-process retry — in both cases the reply is being delivered or is about to be replayed, and ending the child there discards the very verdict the stop is claiming to preserve.

**The stop is opt-in, and stands down behind an armed bound.** It is set only by the adversarial review dispatch (`verdictStop: true` in `adversarial-phase.ts`); the plan gap gate's reviewer, which shares the `adversarial-developer` role but ends on `VERDICT: READY | NEEDS_ITERATION`, never gets it — stopping a child at a marker from a protocol it was not given cuts a review short. And once any KILLING bound has armed for the child, the stop does nothing at all: that bound owns how the child ends and already has its cause on the way, so a clean end stamped over its kill would report a killed review as a completed one.

**What each one deliberately does NOT do.** The post-verdict stop reads the same marker through the same function the loop's final parse uses, out of the **last text block of a message that made no tool calls** (a menu line, a fenced example, or a verdict typed between tool calls is not an ending) — so it cannot stop a child on text its consumer would not accept, and a 400-turn reviewer is not re-parsed in full on every turn. The **result** is the whole accumulated reply, which is what `parseVerdict` reads: under a 256 KB budget that keeps the head, and the closing block the stop matched is always appended whole, so the status the stop recorded and `parseVerdict(result.text)` cannot disagree — a reply whose tail was cut still reports the verdict that ended the child rather than the loop's no-marker default. A reply that merely *quotes* the verdict menu (`VERDICT: <APPROVED|ISSUES_FOUND|…>`) is not a value and does not stop; an unparseable marker never stops, and never fabricates a verdict — the child runs on and the loop decides as before. A provider error-stop or an aborted turn is not an answer, so neither triggers the stop. The re-read kill **keeps the child's evidence**: findings and closing summary stand and the lane is not marked `not reviewed`, because a child that opened its skill file N+1 times demonstrably had it loaded and did the review it managed to do (the same rule #952 established for a loop / token-budget kill). A re-read kill with *no* evidence at all stays blocked like any other failed lens, and names the cause rather than "unknown failure". Neither bound is ever retried, by the lens retry loop or by the step router, and neither is promoted into a cap-kill parking field. If the re-read cap reaches its kill while another cause already named the child's end, both causes are traced and the earlier one stands.

**The knob.** `PI_ENSEMBLE_REVIEW_SKILL_READS` accepts a positive integer only: an empty or unset value is the default (3), and `0`, a fraction or garbage is traced by name and falls back to 3 — reading an empty knob as `0` would have made the first read of every review a violation. Values above 50 are clamped to 50, with a trace.

**Both bounds are inert** under `PI_ENSEMBLE_DISPATCH_CAPS=0`, like every other cap, and the re-read cap additionally needs the driver to supply the skill path it counts against — a child spawned without one carries no counter at all. The post-verdict stop stands down while the child has already reported or the current segment is inside Pi's in-process retry. The re-read **kill** does not: since #1847 it is gated on the child process having **exited**, not on the prompt's `agent_end`. That distinction is the fix — the handler set `promptCompleted` on any non-retrying `agent_end`, Pi emits one per in-process retry boundary, and a lens whose segment ended with no findings is re-spawned from scratch, so "it already reported" described a segment while the live process kept re-reading. A child that has exited is still never killed (nothing left to end), and is no longer steered at either, because the advisory steer is gated on the same liveness predicate: the kill standing down does not latch the steer, so without that gate every later read would write another line at a stdin that is gone. Sources: `review-bounds.ts`, `review-bounds-nested.ts`, `spawn-review-bounds.ts`, `adversarial-phase.ts`.

**The cap used to miss codemode entirely (#1847).** A codemode script inside a lens child opens files through Pi's `ctx.executeTool()`, and each of those calls is reported as a flat `tool_execution_start` carrying its own `toolCallId` (`<callerId>/<n>`) and a `parentToolCallId`, with **no** `message`. The guard counted only `toolCall` blocks inside an assistant `message_end`, so a lens that opened its `SKILL.md` a hundred times from inside one script registered zero reads and ran unbounded — and codemode is on for every child by default (`PI_ENSEMBLE_CHILD_CODEMODE=0` to disable), so this was the ordinary path, not an exotic one. Both shapes now count through the same predicate: nested `read` with `args.path` and nested `bash` with `args.command`. Each nested read counts once (a script that loops is the thing the cap exists to stop), and the parent `codemode` block is never itself a read. Nested counting lives in the stdout line handler's feed only, so one event is never counted twice. If a lens still runs long with a low `skillReads` count, that is the shape to look for: check whether its last tool was codemode.

### A review child stuck in one bash call, unreachable by a steer

**Symptom.** A lens lane or an adversarial round makes normal turns for twenty minutes, starts one long bash command (a harness walking thousands of directories, a build, a `find` over a large tree), and makes no further turn — until the whole-child bound ends the dispatch with **no verdict**. A steer sent during that window never lands.

**Cause** ([#2140](https://github.com/trail-openers/pi-rukas/issues/2140)). A steer is delivered only after the current tool call returns, so a call that never returns leaves the child unsteerable, and the only bound covering it was the whole-child one — which ends the review rather than the call. The tool-inactivity watchdog needs 60 minutes of zero stdout and sits above the lens bound, so it never got there first.

**Fixed.** Each reviewer bash call now carries Pi's own per-call timeout: a `tool_call` hook in the mode-independent child guard list lowers `event.input.timeout` to `PI_ENSEMBLE_REVIEW_BASH_TIMEOUT_MS` (a whole number of milliseconds from 1000 to 2147483000; unset or empty is the 600000 = 10 min default, anything else warns and means **no bound**; a smaller timeout the model chose is kept). Pi's bash tool enforces it and answers the child with `Command timed out after N seconds`. Nothing is killed and there is no kill cause — the child keeps its turn, the steer arrives, the review still reaches a verdict. Nested calls (a `bash` made by a codemode script) are bounded by the same hook; the codemode call itself is not. Inert under `PI_ENSEMBLE_DISPATCH_CAPS=0`, and applies to `code-review-specialist` and `adversarial-developer` only. To see it fire, read the transcript for Pi's timeout message (`/runs`), or set `PI_ENSEMBLE_DEBUG=1` for the hook's own trace line. Source: `review-bash-timeout.ts`.

**The same shape reached a developer too (#2377).** The lean `specify` seat made one bash call that never returned and sat **41 minutes** until the 35-minute step bound killed the step — and nothing bounded it, because the reviewer knob above answers to the two reviewer roles only. The same hook now bounds one bash call of the `developer` role as well — the lean `specify`/`build`/`challenge`/`fix` seats and the `/work` develop and lens-fix developers all run under that single role name — with its own knob, `PI_ENSEMBLE_DEVELOPER_BASH_TIMEOUT_MS` (default `900000` = 15 min, i.e. **below** the `timeout 1200` suite wrapper the developer prompt types — so a full offline suite is run in shards, as the repo's gates already do, or backgrounded with its own `timeout`, and this bound is what catches a call that never returns at all; unset or empty is that default, **`0` turns the arm off with no warning**, anything else outside the range warns by name and means no bound — the range is a **whole number of milliseconds from 1000 up to the largest whose rounded seconds still fit Pi's bash ceiling** (written seconds × 1000 at most `2147483000`)). Same mechanism, same inertness under `PI_ENSEMBLE_DISPATCH_CAPS=0`, same never-raise rule, and the two knobs are independent: neither bounds the other role's calls. `ops`, `explore` and the parent PM session stay unbounded, as they always were. A developer's call that genuinely needs longer is the child's to split or background with its own `timeout` — the hook does not raise a ceiling on the operator's behalf. `adversarial-developer` is a **reviewer** role, matched by exact equality (`isDeveloperRole`, `review-bounds.ts`), so it stays on the reviewer knob. Same diagnosis as above: Pi's timeout message in the transcript, or `PI_ENSEMBLE_DEBUG=1` for the trace.

### `ci` step timeout — CI runs > 10 min (PR15)

The `ci` step dispatches `ops` to wait for CI with the bounded `sleep 60` + read poll
that `inlineCiPrompt` prescribes — never a blocking `gh run watch` or `--watch` call,
which is the shape in which a child ended its turn with checks still pending and the
merge never happened. Pre-PR15 this inherited ops' 10-min default, so any CI run exceeding 10 min SIGTERM'd mid-wait and routed through `step-failed:ci` handoff (3× this session on a measured cycle's ~15-min pipeline).

PR15 gives `ci` its own 30-min cap (30 × 60000 ms). Override via `PI_ENSEMBLE_CI_WATCH_TIMEOUT_MS` (milliseconds). The per-role ops default this sentence used to name no longer exists — every other `ops` dispatch is bounded only by the two mechanisms in the table above, except `handoff`, which has its own bound (next entry).

If your project's CI genuinely takes longer than 30 min, either raise `PI_ENSEMBLE_CI_WATCH_TIMEOUT_MS` or accept the handoff — inspect the CI run in the browser, then fix the branch and push, or (once CI is green) re-run with `--merge` so the driver performs the merge — merging is the driver's step, not a human one.

The `inlineCiPrompt` prescribes the poll itself — `sleep 60`, then `gh run view <id>
--json status,conclusion` as two separate unchained calls — and the cap it polls to is
the same `PI_ENSEMBLE_CI_WATCH_TIMEOUT_MS` value as this entry's paragraph above, which
is why one knob bounds both.

### A cycle died on `explore-bodies-empty` seconds after starting

**Symptom.** The cycle ends within a second of `step-started`, with `cap-hit{cap:"explore-bodies-empty", nextStep:"handoff"}` and no dispatch of any kind. The issue reads fine in the browser, and `gh issue view <N>` works when you run it by hand. Recovering it costs a `--restart` plus clearing the `needs-human-attention` label.

**Cause.** One `gh issue view` hit a transient network failure — a connection reset, a severed response — and the body fetch had no retry. The handoff text even listed "network" among the likely causes; the failure mode was anticipated and never retried. The cap-hit is terminal by construction: the step router's retry branches key off `dispatch-failed` events, and a `cap-hit` tail gets zero.

**Fix (shipped).** Each issue-body fetch now gets **3 attempts** with the standard transient backoff, and each attempt carries a **45-second deadline** — Node's `exec` has no default timeout, so before this a stalled call could block the cycle indefinitely rather than fail fast. Empty stdout is retried like a rejection, because a truncated response is indistinguishable from a genuinely empty issue until you ask again.

The cap is unchanged and still fails closed: a body that is *still* empty (or still failing) after the last attempt parks the cycle exactly as before, and the recorded reason now says "on every attempt" so it is clear the retries happened. If you see this cap now, the problem is real — check `gh auth status && gh --version`, and see the `explore-bodies-empty` row in the cap table above.

`PI_ENSEMBLE_TRANSIENT_RETRY=0` (the existing escape hatch) restores single-attempt behaviour; `PI_ENSEMBLE_TRANSIENT_RETRY_BACKOFF_MS` tunes the wait between attempts.
### The handoff took half an hour to post one comment

**Symptom.** `/work-status` (or `.pi/work-state/<issue>.json`) shows a handoff dispatch with a huge `ms` — e.g. `dispatch-completed handoff ops:handoff ms=1547126`, 25.8 minutes — at the very end of a cycle that produced no code. The comment eventually landed; the run just spent the time.

**Why.** The handoff is the last step and pure reporting: the markdown body is written to `tmp/issue-<N>/handoff-comment.md` before the dispatch, so the ops child only runs `gh <pr|issue> comment --body-file` and `gh <pr|issue> edit --add-label`. Nothing bounded that child. The inactivity watchdog kills on *silence*, and a child that keeps thinking is never silent; the 2 h runaway backstop is far past caring.

**Fix (shipped).** The driver waits 8 minutes for that dispatch and then stops waiting, records `dispatch-failed` on `ops:handoff` with an `errorTail` naming the bound, and posts the same body file plus the same label itself via in-process `gh`. The bound is safe precisely because it destroys nothing — the fallback produces the same artefact, minus the parsed comment URL. Override with `PI_ENSEMBLE_HANDOFF_TIMEOUT_MS` (milliseconds).

That event deliberately carries **no `killCause`**: nothing was killed, the driver simply stopped waiting, and the child may still be running. Tagging it as a kill would also make it the newest kill in the log, so `killDetail()` would report the handoff's own bound instead of the kill that actually ended the cycle — burying the cause under the report of it.

**If the fallback also fails** (no `gh`, unauthenticated, network down), the handoff record is still written: `handoff-emitted` carries `handoffBodyPath`, and the in-chat `HANDOFF DISPATCH INCOMPLETE` banner prints the verbatim `gh ... comment --body-file <path>` command to run by hand.
### A host-killed cycle's record names a fence or verify park, or its handoff landed seconds before the kill

**Symptom.** A cycle run under a host wall clock ends with a step verdict as its cap — e.g. `"cap": "verify-failed:develop"` with fence evidence — while the same step's log holds a `dispatch-failed … killed after 7200000ms timeout` with the same timestamp. Or the handoff is written seconds before the host stops the container (two measured cycles).

**Why.** The cycle deadline was checked only before a step started. A step already running when it arrived ran to its own backstop (2 h for a developer), into the host's kill, so the handoff got whatever time was left. And the last cap-hit is the cycle's cap, so the verdict the step reached on the tree its killed child left stood as the terminal reason.

**Fix (shipped, [#1593](https://github.com/trail-openers/pi-rukas/issues/1593)).** Every child a cycle spawns is bounded by what `PI_ENSEMBLE_CYCLE_DEADLINE` leaves, and the handoff's by the allowance after it (`PI_ENSEMBLE_HANDOFF_TIMEOUT_MS`, less up to a minute for the in-process `gh` fallback). At the handoff boundary, a step that ended past the deadline records `deadline` after its verdict; without a passed deadline, a step whose child was killed at its time bound and never re-run records `spawn-backstop` (develop) or `step-failed:<step>`. The cap's `evidence` quotes the verdict it replaces, which stays in the log. The host contract: deadline = hard kill − handoff allowance, and the allowance passed as `PI_ENSEMBLE_HANDOFF_TIMEOUT_MS`. A host that sets the deadline equal to its kill leaves the handoff no time at all.
### A `round-cap` cycle reached CI instead of parking

**Symptom.** `.pi/work-state/<issue>.json` shows `cap-hit{cap:"round-cap", nextStep:"ci"}` and the cycle carried on to Step 8 rather than stopping at handoff. The PR carries a comment headed *"Six-pass review — findings still open at the round cap"*.

**This is intended.** The cap used to park every capped review. Measured on one overnight run, two of six outcomes died that way in the state files of six overnight cycles; a human then judged both parked diffs merge-worthy and merged one unchanged. Each park cost a re-run plus operator time for a diff that was fine.

Since [#1537](https://github.com/trail-openers/pi-rukas/issues/1537) the cap fires at the **end of the review budget** — two rounds: the full review, then the scoped re-review of the one fix wave — rather than at a round count a host could raise. A cap routes to `ci` only when all of the following hold, and parks at handoff otherwise:

- the verdict is `ISSUES_FOUND` — a `CRITICAL_ISSUES_FOUND` tail always parks;
- **no row the findings store carried is still open at HIGH or CRITICAL** — a carried row is one the re-review saw, did not resolve, and whose cited code is unchanged, so the fix wave failed to land the thing it was sent to fix. A carried MEDIUM or LOW is disclosed like any other sub-blocking row: the bar never asked the fix wave to answer it. A row whose cited code the delta's own commits rewrote is **not** carried — the round retired it as fixed-but-not-re-reported, and its reason appears in the `Resolved since last round` block of the review's disclosure ([#2027](https://github.com/trail-openers/pi-rukas/issues/2027)). A findings blob the driver cannot read counts as holding one;
- the adversarial gate's latest verdict was an approval;
- the residual findings were successfully posted to the PR. If `gh pr comment` fails, or no PR number was captured, the cycle parks and a `plumb-report` says which — a PR that silently swallows unresolved findings is worse than a park.

The merge guard's own round-cap path has a second arm for a **round-1** row: it merges below the cap when the row's `blockingCounts` show nothing at or above its recorded `blockingBar`. That arm **fails closed on an absent or unreadable field** — no `blockingBar`, a rank the row never recorded, or a count that is not a whole number ≥ 0 all mean "cannot verify", and the round condition decides. So a row written by an older build, or by a caller that recorded no bar, is refused rather than waved through.

The **wall-clock** cap (90 min) is unchanged and still parks: a review that ran out of time says nothing about how small the remaining findings are.

**It still will not merge for you.** The cycle reaches `runMerged`'s gate as usual — default-deny, needing both an operator grant and executed `gh` evidence — and then a round cap that routed to `ci` holds the merge *on top of that*, however permissively the grant is worded. So the cycle parks as `awaiting-human-merge` with `mergeHold.unresolvedReviewFindings`, PR open, CI run, findings posted.

That hold is deliberate and not redundant with the grant. Every grant this gate honours is conditioned on the quality gates having been met — this repo's own reads *"If all project quality gates have been met (code reviews, CI, linters, type checks etc)"* — and a review loop that ended its budget with findings outstanding is precisely the gate that was not met. Deciding it on the event rather than on the wording keeps behaviour uniform: a project cannot opt into merging unreviewed work by phrasing its doctrine more loosely than it meant to.

**What to do.** Read the PR comment. The findings are severity-ordered, worst first, and none has been fixed. Decide them, then push a fix to the branch so the gate can pass on a re-run.

## Multi-issue `/work` — how grouping is decided (PR16+)

### Behavior

`/work 561 562 563` runs a **deterministic grouping analysis** first, then iterates the resulting groups sequentially:

1. Fetches each issue's body via `gh issue view` (in parallel).
2. Runs `groupIssues()` (pure code, no LLM) which partitions the N issues into K groups.
3. Iterates groups: each group runs as one cycle producing one PR. Multi-issue groups use the PR10 bundled driver-level API (all issues in the group's PR body via `Fixes #X #Y`).
4. Halt-on-non-merged between groups: if a cycle handoffs / aborts, remaining groups are NOT started.

### Grouping rules (first-match-wins, union-find)

**R1 — Explicit link markers** merge issues into the same group. Regex on each body: `depends-on: #N`, `companion-to: #N`, `blocks #N`, `blocked-by: #N` (case-insensitive, hyphen or space).

**R2 — Path overlap ≥ 50% (Jaccard)** merges issues that touch the same files. Extract path-shaped tokens (`src/foo/bar.ts` etc.) from each body's prose + code blocks; compute Jaccard between issue pairs.

**R3 — SPLIT markers** force an issue into its own singleton group even if R1/R2 would have merged it. Regex on the body: `split`, `separate PRs`, `independent`.

**R4 — Subsystem tag prefix** in the issue title merges same-prefix issues (`[frontend]`, `[docs]`, `[ci]`, `[extension]`, ...).

**R5 — Default** is separate groups. Absent R1-R4 evidence, two issues do NOT merge.

### Guardrails

- **`MAX_ISSUES_PER_GROUP` = 3**: a component with more than 3 issues splits into per-issue singletons. Empirical convergence ceiling from project memory — bigger groups approach the adversarial fix-loop wall.
- **Fanout policy**: today groups run sequentially regardless of `fanout.mode`. Future PR may add per-group parallel worktrees; the `groupIssues()` return already carries the intended mode (`parallel` for K ≤ 2, `sequential` for K > 2), overridable via `PI_ENSEMBLE_PARALLEL_GROUPS`.

### Cycle shape per group

Each group's cycle runs end-to-end (explore → plan → branch → develop → adversarial → commit-pr → lens-review → ci → merged) with the group's issues in `ctx.issues`. Single-issue groups follow today's shape exactly. Multi-issue groups use the PR10 bundled shape — safe *because the grouping rules said the issues belong together*.

Each cycle produces **its own PR** and its own state file (`.pi/work-state/<primary>.json`).

### Pre-PR16 behavior (v0.12.6–v0.12.15)

- **PR10 (v0.12.6–v0.12.9)**: bundled ALL N issues into ONE PR unconditionally. Empirically failed 3× (project memory: convergence-drop, phantom-bundle, oversized-diff cap).
- **PR15 (v0.12.15)**: retreated to strictly sequential one-PR-per-issue. Safe but ignored the "these issues genuinely belong together" signal.
- **PR16 (v0.12.16+)**: deterministic grouping decides the middle path.

### A dependent issue started before the issue it depends on (#1101)

**Symptom:** `/work 12 13` where #13's body says `Depends-on: #12`. Both cycles
start. One of them parks at `plan` with `cross-group-conflict` — after an
explore and a plan dispatch have already been paid for — and nothing in the
handoff names the other group as the cause. Re-running the parked issue with
`--restart` usually reproduces it, in the other direction this time.

**Cause:** grouping and ordering were never connected. `groupIssues()` R1
merges issues that declare a link, but three of its own exit paths split them
apart anyway — an `R3 Split: true` marker, a component over
`MAX_ISSUES_PER_GROUP` (3) broken into singletons, or R1 not matching the
phrasing at all. Once they are two groups, the queue had no ordering notion
whatsoever: its only pre-dispatch gate is a path-overlap check that keys on
extracted file tokens, so a pair whose bodies name no path runs side by side and
the reactive plan-time claim check parks the loser later. The queue could see
that two groups collided, and could not see that one was meant to wait.

**What changed:** ordering statements are read from the bodies at grouping time
and carried on the grouping result (`depsByIssue`), independently of R1's union
decisions — so an R3 split cannot make the obligation invisible. Before a group
dispatches, the queue requires every group it waits on to have reached `merged`.

**The three things to check when an issue does not wait for its dependency:**

1. **Is the statement one the scanner recognises?** The ordering set is
   `depends on` / `depends-on` / `blocked by` / `blocked-by` / `blocked on` /
   `requires` / `predecessor(s)`, each followed by `#N`. It is deliberately
   narrower than R1's link regex: `closes #12`, `fixes #12`, `related to #12`
   and `part of #12` merge, they do not order. An unnumbered "this depends on
   the API being stable" declares nothing — guessing a group to wait for is how
   a queue serialises work nobody asked it to order.
2. **Are they actually two groups?** If R1 merged them, the edge is intra-group
   and there is nothing for the queue to enforce; the whole issue runs as one
   cycle. Check the grouping notes in the state file for `R1 link:`.
3. **Is the dependency in this invocation?** `Depends-on: #44` where #44 was not
   passed to `/work` is ignored and noted — it cannot block, because nothing in
   this run will ever merge it. It does not park the dependent either.

**What you see when the wait does what it should:**

| Situation | Queue outcome |
|---|---|
| dependency merges | dependent dispatches immediately — the wait costs no timer, the queue wakes it |
| dependency parks, fails, or refuses to start | dependent parks `cap dependency-parked:#N`, **`runGroup` never invoked**, no dispatch spent |
| two issues depend on each other | every group in the loop parks `cap dependency-cycle`, naming its edge, before any dispatch |
| the wait outlasts `PI_ENSEMBLE_QUEUE_DEFER_CAP_MS` | dependent parks with the reason naming the group that never released — it does **not** proceed |
| the queue halts (a driver throw, a systemic failure) while a group was waiting | the waiting group parks `cap queue-stranded:<blocker>`, with an action naming the halt to resolve first — it never leaves a group with no reason and no action |

The last row is a deliberate reversal of the old behaviour. A wait that gave up
and proceeded was the pre-#1101 shape, and for an ordering edge it is the
irreversible direction: the thing that was supposed to land first does not land
at all, and the dependent is already built on top of it.

**The 30-minute cap is a bound, not an interval.** Do not lower it to make the
queue "poll faster" — waiters park on an event and are woken the instant
anything they wait on settles, so the cap only ever fires when a dependency
genuinely never reaches a terminal state. A healthy cycle really can take that
long. It is injectable for tests (`deferCapMs`) and overridable via
`PI_ENSEMBLE_QUEUE_DEFER_CAP_MS`.

**Reading the report:** a queue-level park renders with a distinct mark and
**names no step**, because nothing ran — there is no diff, no branch, no
findings. `⏸ … at lens-review` means a cycle ran and died somewhere, and has
work to salvage; `◌ … cap dependency-parked:#12` means the group produced
nothing and the action to take is on #12, not on this group. The headline counts
them separately (`2 parked (1 never dispatched)`) for the same reason. All four
queue-raised reasons — `dependency-parked`, `dependency-timeout`,
`dependency-cycle`, `queue-stranded` — get that treatment, and `isQueueLevelPark`
is the one test for it. (`cross-group-conflict` is classified by its detail,
not its name: the queue's own carries `in-flight sibling(s)`, a plan-time one
does not and keeps its step.)

Escape hatch: `PI_ENSEMBLE_QUEUE_ORDERING=0` turns the whole gate off — no
edges are computed and the cycle park goes with them, so groups dispatch under
the #676 overlap rule alone. That is the pre-#1101 behaviour, and it is the
right tool when the gate itself is the problem, not when one pair should not be
ordered. For a single pair, per-pair opt-out is simpler: delete the ordering
statement from the dependent's body and the queue has nothing to act on. Both
leave the queue unable to order the work, so reach for the per-pair edit first.

### Verify-full tier: "fast green, full unrun"

The `ci` step runs two tiers. The fast one (`.pi/verify-cmd`) already gated `develop`. The full one is opt-in: create `.pi/verify-cmd-full` whose first non-empty, non-comment line is the command that exercises real dependencies, e.g.

```
cargo test --workspace
```

It runs at the start of `ci`, **before** the CI watch, and its result is a separate `verify-full-status` event so the handoff shows fast and full outcomes independently. That separation is the point: in vipune the fast suite stayed green for ~2.5 months while the real-embedder tests sat behind `#[ignore]`, and nothing in the pipeline could express the difference.

| Outcome | Behaviour |
|---|---|
| file absent | `verify-full-status: skipped` — **visible**, never silent |
| exits 0 | `verify-full-status: success`, CI watch proceeds |
| exits non-zero | `verify-full-status: failure`, `ciRetryCount` bumped, ops dispatch **skipped** this round; the existing ci-retry cap governs the loop |

There is deliberately **no derivation fallback**. An inferred "full suite" recreates exactly the ambiguity the tier exists to remove.

The command runs in the group's worktree, never the repo root — under parallel groups the repo root may be checked out on a different group's branch by the time `ci` runs, so testing there would test the wrong code.

Escape hatches: `PI_ENSEMBLE_VERIFY_FULL=0`, `PI_ENSEMBLE_VERIFY_FULL_TIMEOUT_MS`.

### A develop round parks on a test the diff cannot reach, or on a red gate that was already red (#1647)

**Symptom:** a cycle parks at `verify-failed:develop` with `[baseline-red]` or `[verify-timeout]` evidence on tests that have nothing to do with the change, or a develop round takes the full ~8-minute suite.

**Cause:** the develop round used to run the whole offline suite on every pass. It now runs the tests the cycle's changed files can reach (`work-driver-verify-select.ts`), plus the always-run set — the smoke tests that read repository source or config as text, **computed from the worktree's own smoke tests** at selection time — and the full suite runs once at the `ci` step.

**What you see:** the develop gate's notes say `verify selection ran N test(s) plus M always-run, not the full suite`, or name the reason it fell back to the full suite (`no-selected-tests`, `non-literal-specifier`, `unresolved-specifier`, `outside-graph`, `smoke-test-helper`, `unlexable:<file>`, `unsafe-test-name`, `no-changed-files`, `config-file:<path>`, `helper-unreferenced:<path>`, `unlexable-roster:<path>`, and the plan-level `no-pi-verify-cmd`, `no-fast-tier`). The same verdict is recorded as a **`verify-select` event** on the cycle's state, with its `mode`, both counts and that reason, so a selected run and a whole-suite fallback are distinguishable in the state file rather than only in a note an operator has to notice. A test that failed once and passed on its rerun is listed as **flaky**; one red on the base commit as well is listed as **baseline-red**. Both appear in the PR body under their own headings, and the handoff evidence names them. A failure that blocks names the decision (`[verify-select] blocking: …`).

**Fix:** a blocked selected run is a real signal — read the named test. To run the full develop command for one cycle while investigating, set `PI_ENSEMBLE_VERIFY_SELECT=0` (this restores `.pi/verify-cmd` exactly at develop; the ci tier is unaffected, and the escape hatch does not touch it). If a develop round falls back on a diff that only touched documentation, an ignore file or a `smoke-tests/lib/` helper, that is the classification table not placing a path rather than a bug in the diff: the reason in the note names the file, and setting `PI_ENSEMBLE_VERIFY_SELECT_CHANGED_PATHS=0` for one cycle restores the pre-#2649 behaviour exactly (non-graph paths refused, helpers and `smoke-tests/lib/*.ts` absent from the graph). `test-verify-select-changed-paths-off-arm.ts` compares that arm row by row against a committed golden captured off the pre-#2649 commit, so "restores it exactly" is a gate, not a promise. There is no list to regenerate: `test-verify-select-computed-always-run.ts` fails if the computed set ever stops naming a test that reads repository text, so a reader is caught by the gate rather than by a diff to a committed list.

**Opt-in:** selection runs only where the project has `.pi/verify-select` (this repo does; its content is not read). Without the file the develop round runs `.pi/verify-cmd` exactly as before #1647, and the ci tier is not attributed either.

**Limits:**
- The selector follows static and re-export `import`, literal `import()`/`require()` (extensionless, `.js` and directory forms resolve), and `src/` path literals. A non-literal `import()`/`require()` makes the graph uncomputable for its path, so the develop round runs the full suite (`non-literal-specifier`); a test that reaches such a module runs on every selection.
- A test that reads a repository file through a variable is caught only by the computed always-run set, which is why the set is derived from the tree rather than written down: a list someone maintains can go stale against the tests it claims to describe, and a cycle that edits it claims a path unrelated issues collide on. The predicate is text-based: a reader it cannot see is a gate that never looked, and a fixture that writes and reads a `src/` path is counted as a reader too.
- **Baseline-red is judged by name and by the first failure line.** A test is excused only when the base run fails with the same `✗` line and detail as the change run (digits folded out). A test that fails on base with a line but prints none on this change blocks: the same failure cannot be shown. Residual risk: when neither run prints a `✗` line for a test, the verdict stays name-only and the trace says so, so a change that breaks a baseline-red test in a new way is excused on that path. Read the `[verify-select]` trace lines for "judged by name only" before trusting a baseline-red entry.
- A run that fails with names the rerun cannot place (a path outside `extension/`) blocks rather than guessing. A timed-out ci run is rerun whole, not by ID, because its rest never ran.

### Selected verify: what attribution does not defend, and why "pre-existing" is defined twice (#1647)

- **The report channel.** The failing names come from `VERIFY_REPORT_FILE`, a file the smoke loop writes itself. `verify-kill.sh` runs every test under `env -u VERIFY_REPORT_FILE`, so no test can learn the path or write it, and a test that prints the lines the reader trusts cannot forge a verdict. This is not a boundary against the cycle's own code: a developer can edit any test, the selector, or the verify command, and the gate attributes failures rather than defending against code written to pass. Treat a green gate as "the diff's failures were attributed", not as "the diff was proven correct".
- **Two definitions of "pre-existing".** The commit-pr seam (`work-driver-verify-attribution.ts`) excuses a name that fails on the base commit once, by name. The selected verify (`work-driver-verify-select-verdict.ts`) needs two agreeing base runs, the same failure line on both sides, and no change-caused name. The selected verify runs on develop hosts that are often loaded, where one red run is routinely a timing failure; the seam runs once at a quiet point. Both are deliberate. Changing the seam's policy is a separate decision.
- **The PR body carries one block.** Flaky and baseline-red tests are written between `<!-- verify-attribution:begin -->` and `:end` markers, rendered from the cycle's whole record. A repeated write replaces the block, so it converges. The ci tier writes it only on a passing tier; if the PR body cannot be read as text, or its markers are unpaired, nothing is edited and the tier fails with that reason. A body that is `null` is treated as empty.
- **The opt-in file must be a regular file.** `.pi/verify-select` is checked with `stat`, so a directory of that name does not opt a project in.

### The develop gate ran the verify command twice on the same tree (#1240)

**Symptom:** `develop` completes many minutes after its developer child finished, with nothing between them but the driver's consolidated verify. On a project whose gate is slow (a measured cycle: `scripts/test.sh`, ~18 min of serial shell tests) an N=1 cycle pays that twice per gate pass — once in the develop worktree and once again at repoRoot for the consolidated probe — and the second run checks content the first already judged. Four gate passes per cycle meant eight runs where four sufficed.

**Cause:** with one workstream, the consolidated probe cherry-picks that workstream's *own* commits onto the cycle's base. The result is the same tree, so the second run is duplicate work, not a second opinion. It was never redundant at N>1, where the combination genuinely is a tree no worktree held.

**Fix:** the probe now establishes identity positively, from git's own tree object ids, and skips the command only when it can prove the probe tree is the tree that just passed. Both sides include staged content and exclude untracked files, and neither is trusted when the working tree holds content no tree object describes (unstaged edits, untracked sources) — there the run happens. Any read failure, any mismatch, more than one workstream, a per-worktree failure, or the degenerate root-as-worktree shape runs the consolidated verify exactly as before: a gate that cannot prove equivalence runs the check.

**What you see:** the skip is not silent. The state file's notes and the trace carry

```
consolidated verify skipped: tree <hash> already passed in <worktree> — …
```

and the develop event log keeps its `verifyEvidence` / duration recording untouched, so a fast `develop` is explainable from the state file rather than inferred from the absence of a 20-minute gap. The commit-pr half of the same rule names it in that step's operator-facing summary too, and the `consolidated-verify-skipped` event is recorded on every path the develop gate re-runs (the first pass, the fence merge-and-retry, the sibling-symbol merge, and the converge corrective) — not only the first.

**The fast tier is covered by the skip as well:** `.pi/verify-cmd-fast` is skipped together with the full command, because both tiers already ran per-worktree on the same content (`PI_ENSEMBLE_CONSOLIDATED_VERIFY_SKIP=0` restores both).

**The named assumption — ignored dependency directories are unchanged between the two runs.** The tree hash covers tracked and staged content only, so an ignored directory (`node_modules`, `target`, `dist`) can never make the two sides differ. That is sound only because those directories are *shared* into each worktree by symlink (`worktree-provision.ts`): the per-worktree run and the repoRoot probe read the same dependency tree, so the run that passed judged the same content the skip declines to re-judge. If that assumption does not hold for your project — a per-checkout install, or a gitignored generated directory the verify reads and the probe produces differently — the skip is wrong for you and `PI_ENSEMBLE_CONSOLIDATED_VERIFY_SKIP=0` disables it. Untracked-but-not-ignored paths are the opposite case and are never exempt: only the driver's own artefacts (`.pi/work-state/`, `.worktrees/`, `tmp/issue-<N>/`) are invisible to the dirt check, so a stray `?? tmp/evil.ts` denies the identity and the command runs.

**Escape hatch:** `PI_ENSEMBLE_CONSOLIDATED_VERIFY_SKIP` set to `0`, `false`, `off` or `no` (trimmed, case-insensitive) restores the always-run behaviour (for example, to reproduce a gate failure that only appears in the probe's checkout).

### `develop` is silent for many minutes after the developer finished (#1415)

**Symptom:** the developer child reports done, then nothing reaches the console or the headless stream until `develop` completes 10–25 minutes later.

**Cause:** that gap is the develop gate running the project's verify command (per worktree, then the consolidated run). It is not a stall. Before #1415 nothing was recorded while it ran.

**What you see now:** the gate records `verify-started` (with the command) before the command runs, so it reaches the stream and `/work-status` while the gate is still running, and `verify-completed` when it ends, with `ok`, `status` (a timeout is distinct from a failure) and the duration in `ms`. Both are stable NDJSON kinds ([headless.md](headless.md#the-stable-subset)). A gate with no discoverable verify command runs nothing and records neither. The per-round repetition itself was removed for N=1 cycles by #1240 (above); a slow project gate is the project's to speed up — `.pi/verify-cmd-fast` and `PI_ENSEMBLE_VERIFY_TIMEOUT_MS` are the knobs.

### Type-widening scan

Before each lens review the integrated diff is scanned for removed compiler-enforced invariants: `T` → `Option<T>` (Rust), `T` → `T | null` / `| undefined` and added `?:` (TS), removed `readonly`/`final`/`const`, narrowing to `any`/`unknown`, removed `assert`/`debug_assert!`, removed `pub`/`mut`.

Findings are appended to the lens context with an explicit mandate — *what invariant did this widening remove, and what now guarantees it?* — and emitted as a `widening-scan` event for audit.

**Route-only.** The scan never fails a cycle; it attaches context. It exists because constraint removal was not an event: in vipune, `EmbeddingEngine` → `Option<EmbeddingEngine>` removed an invariant, and a later change read the `Option` as an invitation to write a mock-fallback `None` branch in production.

The "removed X" classes only fire when the token is genuinely absent from the hunk's added lines — otherwise every touched `const` declaration would produce a finding, and a route-only signal that cries wolf gets ignored.

Escape hatch: `PI_ENSEMBLE_WIDENING_SCAN=0`.

### Intent resolution: why a cycle refused to write code

Before planning, `/work` resolves what the issue is actually asking for — from whatever body it was given — and checks whether that is *true* against the code and against the world. It then decides one of three things:

| Verdict | Meaning |
|---|---|
| `proceed` | Intent clear and grounded |
| `proceed-with-assumptions` | Gaps existed, each filled with a defensible default. **Every assumption appears in the PR body** so review sees exactly what was assumed |
| `park` | No code written. The cycle halts at `intent-park` before plan or branch runs |

Park reasons, each with its own operator action:

| Reason | What it means |
|---|---|
| `underspecified` | The issue does not say enough to build from |
| `contradicted-by-code` | Its central claim disagrees with the code as it actually is — usually a stale issue, or one already fixed |
| `already-implemented` | The work appears done |
| `too-large` | Not executable as one cycle; split it |
| `premise-unsound` | It rests on an API or behaviour that could not be substantiated |

A `contradicted` evidence row whose subject is memory — its source is `memory`/`vipune`, or the claim opens with "vipune rows …" — never parks a `proceed`: a stale memory row contradicts the memory, not the issue. It travels as an assumption in the PR body, and a handoff lists it under "Stale memory rows", apart from "Contradicting evidence".

**A missing or unreadable verdict parks.** Before this, an absent token defaulted to "build it" — silence was treated as permission. Parking early is cheap: it costs one explore dispatch rather than a whole cycle ending in a bad PR.

The resolver runs in the `explore` role, which is structurally denied `write`/`edit`/`multiedit`. That is deliberate — an agent holding edit tools rationalises ambiguity away, because building is cheaper than asking.

Grouping markers (`Split:`, `Depends-on:`, subsystem tags) remain a **fast path**, never a requirement. Hand-written and imported issues resolve the same way.

Escape hatch: `PI_ENSEMBLE_INTENT=0`.

### Why the queue halted when only one group failed

A multi-issue `/work` parks a failed group and continues (#368). It halts everything only for a **systemic** failure — a provider spend cap or a quota window — because only those make the next group's attempt pointless.

Before #386 that check read the last `dispatch-failed*` event in the log with no regard for whether it had been **retried and recovered**. The driver retries transient faults, so a cycle could hit a quota window at `explore`, recover, run for another twenty minutes, and park for a completely unrelated reason — and the queue would still stop, citing a failure that had resolved itself twenty minutes earlier.

The check now scans back only as far as the last successful `dispatch-completed`. A failure followed by a success was recovered and does not count.

### Why a cycle halted at `adversarial-diff-unreadable`

The adversarial gate approves when a workstream's diff is empty — a developer that changed nothing has nothing to review. Until #1634 the pre-commit read could not tell that from "I could not find out": `fetchDiff` returned `""` for every failure — no worktree path recorded, a plain directory that was not a repository, a `git diff` that threw or overflowed its 1 MiB buffer — and the fan-out's `!diff.trim()` guard read that as a clean tree: `adversarial-skipped-empty-diff`, then `adversarial-approved` with zero rounds. A killed develop round whose worktree nobody could read was therefore approved and merged. This is #384's lens-side defect reproduced on the read the gate actually uses, and it is fixed the same way.

Empty is now established **positively** (`readWorktreeDiff`): `git rev-parse --show-toplevel` must name the directory itself and `git diff` must exit 0 producing nothing. Anything else is `{ ok: false }`, the reviewer is never spawned, and the cycle parks with this cap with the git error as the cap's `evidence` — never an approval, and never the transient-retry ladder (a read failure is deterministic, so re-running it costs waits and changes nothing).

```bash
# the usual cause: the worktree the step names is gone or was never a worktree
git -C .worktrees/issue-<N>-<id> rev-parse --show-toplevel
git -C .worktrees/issue-<N>-<id> diff --end-of-options <baseSha>..HEAD --stat
```

The `lens-diff-unreadable` entry below is the post-commit twin of this one — same rule, on the integrated branch diff rather than the per-worktree one.

### Why a cycle halted at `lens-diff-unreadable`

The six-pass review approves when the diff is empty — a cycle that genuinely changed nothing has nothing to review. The hazard, removed in #384, was that "empty" and "I could not find out" were the same value: the diff read swallowed every git error and returned `""`, so a stale `origin/<branch>` ref, a transient git failure, or a `maxBuffer` overrun on a large diff all read as *approved*, and the code merged unreviewed.

Empty is now established **positively**. `git rev-list --count origin/<base>..origin/<branch>` must return 0; only then does the review skip. Anything else — the branch ref missing, git failing, or commits existing while the diff comes back empty — halts with `lens-diff-unreadable` and the git error recorded verbatim.

```bash
git fetch origin --prune          # the usual cause: a stale remote-tracking ref
git rev-list --count origin/main..origin/<branch>
```

Two pre-existing tests (`test-work-driver-pr6.ts`, `test-work-driver-pr11-lens-diff.ts`) claimed to cover the genuine no-work cycle but never created `origin/<branch>`, so they were exercising a git *failure* and passing for the wrong reason. Both fixtures now create the ref.

**If you are wondering whether the six-pass review has been skipping:** check the event log rather than guessing. A skip is recorded, and so is every real run.

```bash
# every cycle, and whether lens-review actually ran
grep -l 'lens-skipped-empty-diff' .pi/work-state/*.json
grep -o 'lens-review×6 ([^)]*)' .pi/work-state/<issue>.json
```

A cycle that aborts or hands off before `commit-pr` never reaches `lens-review` at all — which looks like a skip in the scrollback but is not one.

### Resume — what happens when Pi dies mid-cycle

Before #382 a crash lost the cycle *and* hid the fact. State was persisted only at step boundaries while a single dispatch can run for thirty minutes, so a death inside that window left the file at the *previous* boundary still saying `status: "running"`. A dead cycle and a live one looked identical, forever. (This repo still carries the evidence: two `.pi/work-state/<issue>.json` state files are stuck at `running` with empty event logs.)

Every step now **writes ahead**: before awaiting a dispatch it persists a `dispatch-started` event, the in-flight job id, and the owning process id. All nine steps do this, not just the five that share `runSingleDispatch` — `develop` is the longest-running step in the cycle and has its own fan-out, so covering only the shared helper would have left the biggest window uncovered.

Re-invoking `/work N` on a state file that says `running` now resolves to one of three things:

| Situation | What happens |
|---|---|
| The recorded owner process is **alive** and is not us | **Refused.** Two drivers on one branch interleave commits and produce a PR nobody can review |
| The owner is **gone** and a dispatch was in flight | **Resumed** at the step that was in flight. Completed steps are not re-dispatched |
| Nothing in flight | Continues from the step boundary, as before |

Resume granularity is the **step**, not the dispatch: the child process died and its work with it, so the step starts over rather than continuing mid-flight. That is sound because every step is dispatch-then-verify and the verify gates catch partial work; `commit-pr` and `merged` additionally carry their own idempotency (#362's PR pre-flight, already-merged tolerance).

An in-flight job id with **no** matching `dispatch-started` event is not a crash — it cannot have come from the write-ahead. That is corrupt state, and the existing inconsistency halt still fires on it rather than being silently cleared.

Orphaned `dispatch-started` events are deliberately kept in the log. They are the only record that a dispatch was paid for and lost.

**A session shutdown is handled as that crash, not as a step failure.** Quitting, reloading or replacing the Pi session aborts every in-flight child. The driver used to read its own aborted child as the step failing: it recorded `cap-hit: step-failed:<step>` and entered a handoff that cannot finish in an exiting process, leaving `status: running, step: handoff` and no reason. It now stops where it is — no cap, no handoff — appends one `cycle-interrupted` event (step, Pi's reason, the origin, branch and head sha) and says so once:

```
[pi-rukas] cycle interrupted: session shutdown (quit, origin: stdin-eof) during lens-fix; state is resumable — run /work 97 — work on feature/issue-97-… at 1d6a5dd0
```

Pi's `reason` only ever says `quit` / `reload` / `new` / `resume` / `fork`, which does not tell you who pulled the plug, so the origin is tracked at the process level (#1247): `stdin-eof` means **the caller closed its stdin pipe**, `signal:SIGTERM` / `signal:SIGINT` / `signal:SIGHUP` names the signal that arrived, and `unknown` means none of those fired — Pi exited on its own, or the quit came through a path the extension cannot observe. `unknown` is an answer, not a gap in the log. `/work-status` renders the same pair on its `cycle-interrupted` row; a state file written before #1247 has no `origin` and renders without it.

**`stdin-eof` is a claim about a caller, so it needs one to make it.** It is reported only when fd 0 is a pipe or a socket — something a parent process holds the other end of, and whose going away is the event worth naming (the usual shape of a headless `pi --mode rpc` session whose parent died). When fd 0 is `/dev/null`, or was closed, or is anything else, Node still reports the stream as ended, and the session was **born** in that state: nothing happened to it, and there was no caller to close anything. `stdio: "ignore"` and a shell's `< /dev/null` both look like this, and in `-p` mode they used to make every SIGTERM and every self-exit read as `origin: stdin-eof` — a dead pipe blamed for a quit that a signal or Pi itself caused. Those now report `signal:…` or `unknown`, which is what actually happened. If you were relying on `stdin-eof` appearing for an ignore-stdin session, that line was the bug, not a feature: keep fd 0 a pipe (a caller that can close it) and the origin is reported again.

**Arming the tracker does not change what a signal does.** Installing a listener replaces a signal's default action, and SIGINT / SIGTERM / SIGHUP are fatal by default, so a tracker that only recorded the origin would have made `kill <pi>` stop killing Pi. When the tracker's listener is the only one for a signal it removes itself and re-raises, so the fatal disposition runs; once anything else in the process handles that signal, the tracker stays out of the way and the process survives it as it asked to.

On `quit` that line goes to stderr; on a reload or session switch it arrives as a `kind=interrupted` driver event. The state file still says `running`, deliberately: `running` with a dead `owner.pid` is what "resumable" already means, so anything reading the file from outside must check owner liveness (or look for a trailing `cycle-interrupted`) before calling the cycle live. This is a different record from the headless runner's SIGTERM / SIGINT handling (the cycle `signal`, event kind `interrupted`, status `interrupted`): a Pi session shutdown never sets that signal, so the two are checked separately. If the line says `/work N will refuse this state` instead, the step that was cut off had not written ahead and the file is at the previous boundary — `resumable: false` on the event.

Escape hatch: `PI_ENSEMBLE_RESUME=0`.

### Memory (vipune) — what the flags actually do

Two facts about vipune's scoring drive every retrieval rule here, and neither is guessable from its docs. Both were measured against the binary.

**`--hybrid` scores are Reciprocal Rank Fusion reciprocals (k=25), not relevance.** A perfect identifier match scores `2/26 = 0.0769` — on a 5-row corpus and on a 35-row corpus alike, because both times it was rank 1 in both retrievers. A nonsense query still returns a top row, at `1/26 = 0.0385`. **A hybrid score cannot be thresholded, sorted by, averaged, or compared to a semantic score.** It carries exactly one usable bit: *both retrievers ranked this first*.

**`--recency` mixes time into the score rather than re-ranking.** The composite is `(1-r)*cosine + r*2^(-ageDays/8)`. At `r=0.4` a perfect but 90-day-old match falls out of a `--limit 5` window entirely. So every compiled read uses `--recency 0.0` and sorts on the `created_at` field the JSON already returns.

Retrieval that injects a guard into an agent's prompt therefore requires **both** a semantic floor (0.65) **and** the hybrid agreement bit. Neither alone is sufficient:

| Rule | true positives | false positives |
|---|---|---|
| floor alone | 5/5 | **1/5** — injects a guard about an unrelated file |
| agreement alone | 5/5 | 0/5 |
| **both (AND)** | **5/5** | **0/5** |

The floor cannot separate these by itself for a structural reason: every guard in this store is *about a pi-rukas filename*, so any plausible basename is semantically near all of them. Cosine cannot tell "about THIS file" from "about SOME file here"; BM25 can, because it only ranks a row first on a literal token match.

Three upstream issues are worked around rather than fixed here — [vipune#177](https://github.com/randomm/vipune/issues/177) (exit code 2 means both "conflict detected" and "you typed the flags wrong"; only stdout separates them), [#178](https://github.com/randomm/vipune/issues/178) (`memory_type` and `status` are settable and filterable but returned by no command, so a supersede cannot read back the type it must preserve), and [#179](https://github.com/randomm/vipune/issues/179) (retrieval telemetry is maintained but unreadable, so candidate promotion has no measured signal).

### Getting told when something needs you

`/work` over several issues is meant to be fire-and-forget, but until #388 nothing it produced reached you outside the Pi session — the scrollback and a JSON file both require you to already be looking. Fire over eight issues, go to lunch, come back to a queue that stopped after twenty minutes.

Set `PI_ENSEMBLE_NOTIFY_CMD` to any command. The message arrives on **stdin** and as `$PI_ENSEMBLE_NOTIFY_MESSAGE`:

```bash
# macOS desktop notification
export PI_ENSEMBLE_NOTIFY_CMD='terminal-notifier -title "pi-rukas" -message "$PI_ENSEMBLE_NOTIFY_MESSAGE"'

# macOS, no extra install
export PI_ENSEMBLE_NOTIFY_CMD='osascript -e "display notification \"$PI_ENSEMBLE_NOTIFY_MESSAGE\""'

# Linux
export PI_ENSEMBLE_NOTIFY_CMD='notify-send "pi-rukas" "$PI_ENSEMBLE_NOTIFY_MESSAGE"'

# Anything that reads stdin — Slack, ntfy.sh, a log
export PI_ENSEMBLE_NOTIFY_CMD='curl -sS -d @- https://ntfy.sh/your-topic'
```

It fires on the four states that need a human — parked, queue halted, `awaiting-human-merge`, driver crash — **once per group**, never on a clean merge. The second line is always the action, taken from the same `humanActionFor` the queue summary uses: *"add acceptance criteria to #287"*, not *"issue #287 parked"*.

**It cannot hurt the run.** A missing binary, a non-zero exit, or a hook that never returns is timed out after 5s and swallowed; the queue's outcome is byte-identical with a completely broken hook. The message is never interpolated into the command string — issue titles and provider errors are untrusted text, so they travel on stdin.

### Queue state after you walk away

A multi-issue `/work` run writes its outcome to `.pi/work-state/queue-summary.json`: which groups merged, which parked and why, the human action for each, and — the part nothing else records — the groups that **never started**. Those leave no state file at all, so before #382 the run that parked them was the only place they were ever named, and it died with the session.

`/work-status` with no issue argument now shows the multi-cycle index when more than one cycle exists, including that never-started list. Pass an explicit issue number for the single-cycle detail view.

`/start` reads both files at session open (#390) and leads its readiness line with anything parked — that is usually why you opened the session, and it is the one part you cannot find from `gh pr list` or `gh issue list`. A repo that has never run `/work` sees no change.

### Why a cycle parked as `intent-park:underspecified`

**First, check whether the driver actually read that reason or invented it.** `.pi/work-state/<issue>/spec.txt` now records `parkReasonSource` and `verdictSource`: `"parsed"` means the resolver said it, `"default"` means the parser synthesised it because the token did not match.

That distinction is load-bearing. `underspecified` is both the null value and a real diagnosis, and the driver may override the diagnosis when a complete spec refutes it. Before #404, a resolver that wrote its reason as a markdown heading —

```
### PARK-REASON
already-implemented
```

— missed the colon-anchored regex, got `underspecified` substituted, and then had that override fire: the driver **built work the resolver had said was already done**, and attached an assumption to the PR explaining why it was right to. Both token forms now parse, and more importantly a synthesised reason can no longer license an override.

The rule, in full:

| `INTENT-VERDICT` | `PARK-REASON` | complete spec overrides the park? |
|---|---|---|
| absent | absent | **yes** — the resolver declared nothing |
| `park` | `underspecified` | **yes** — it contradicts itself; the spec wins |
| `park` | unparseable | **no** — it did say park |
| any | any other reason | **no** — never in scope |


Check the spec before believing the label. If `.pi/work-state/<issue>/spec.txt` shows deliverables and acceptance criteria, the park was wrong and you have hit the #397 bug — fixed, but worth knowing the shape.

Two independent causes, both now closed:

**The prompt asked for two verdicts.** The explore prompt carried the legacy `## Verdict` block *and* the `INTENT-VERDICT:` block, each labelled LOAD-BEARING. A resolver answering the legacy one emitted `VERDICT: NEEDS_WORK` — meaning *proceed* — and no `INTENT-VERDICT:`. The driver read only the token it was not given, defaulted to `park`, then defaulted the reason to `underspecified`. Each prompt now asks for exactly one protocol: `INTENT-VERDICT` for a single issue with intent resolution on, the legacy block for multi-issue or with `PI_ENSEMBLE_INTENT=0`.

**Bolded evidence verdicts were discarded.** `parseEvidence` required a bare `confirmed`; resolvers write `— **confirmed**`. On the run that surfaced this, all seven executed-evidence confirmations parsed as `unverifiable`, so the handoff shipped its boilerplate with no evidence attached. The match now tolerates bold and trailing parentheticals, while staying anchored so prose like *"I could not confirm this"* is still `unverifiable`.

**A complete spec now refutes `underspecified`.** `reconcileVerdict` overrides that one park reason when the spec names an intent, at least one deliverable, at least one acceptance criterion, at least one confirmed evidence row, no contradicted row, and no blocking open question (`- **None blocking** — …` does not count as blocking). The verdict becomes `proceed-with-assumptions`, never a plain `proceed` — the resolver did not say proceed, the driver inferred it — and the override is recorded as an assumption so it appears in the PR body rather than only in a trace line.

The override is deliberately narrow. `already-implemented`, `too-large`, `premise-unsound` and `contradicted-by-code` are all compatible with a complete spec and still park. And requiring a *confirmed* evidence row is what keeps "silence is not permission" true: a resolver that fills in the template without checking anything against the code has no confirmed row, so it still parks.

### Handoff recovery commands

A handoff's numbered options are keyed on which cap fired. Caps that halt **before** the branch step — `intent-park`, `existing-pr-detected`, `explore-*`, and `continue-pr-ambiguous`, `continue-pr-fork`, `continue-pr-not-found` and `continue-pr-unsafe-head` — get a block that says so: nothing was written, no branch exists, nothing timed out. They point at `.pi/work-state/<issue>/spec.txt` and the specific human action, not at `git push`.

Before #398, `intent-park` had no branch in either renderer and inherited a block written for `developer-timeout` — so a cycle that never created a branch was told to run `git push -u origin (branch not captured)`, with the display placeholder inside a copy-pasteable command.

Recovery commands are also **never chained**. They arrive in the Pi chat, and the permission matcher cannot wildcard a chained shape, so every unique `a && b` re-prompts you. One command per line.

**`WORKTREE STATE NOT READ` means the handoff could not run `git`, not that the cycle produced nothing.** Developers commit on detached-HEAD worktrees by design, so a cycle's commits are reachable from no branch until commit-pr integrates them. When the host cannot start a process at handoff time (`/bin/sh: Cannot fork`, `spawn EAGAIN` — a container at its pid limit), every read fails; the handoff used to print those failures as `no committed work ahead of the base`, `(no branch was created)` and `0 file(s) modified` over a worktree holding reviewed commits. It now lists the failed reads and, per recorded worktree, the two commands to run once `git` works again: `git -C <worktree> log --oneline <base>..HEAD` to see the commits, `git -C <worktree> branch <branch> HEAD` to attach them. The numbered options under it still assume a readable repository — check the worktree first. The pid exhaustion itself is the host's to fix.

### Merge authority — why `/work` opened a PR and stopped

**`/work` will not merge unless something explicitly permitted it to.** That is the default, and the absence of a prohibition is not permission.

Two independent gates run at the `merged` step, and both default to "no":

**1. Authority — did anyone allow this?** In order:

| Source | How |
|---|---|
| `operator` | You passed `/work <issue> --merge` for this run |
| `doctrine` | The project's `AGENTS.md` or `CLAUDE.md` explicitly grants it, **and** the judge could quote the granting sentence verbatim |
| `citation-failed` | The judge answered "permitted" but cited a sentence that is not in the file — denied, and flagged |
| `none` | Anything else, including no doctrine files at all |

**Write the grant however you like, in any language (#407).** Until #407 this was three English regexes, and they were wrong in both directions on real files: *"Agents may squash-merge **a** PR to main once CI is green"* — a deliberate grant — matched nothing because the pattern wanted `PRs` immediately after `merge`; and *"does **NOT** merge to main without explicit human approval"* escaped the deny matcher, which wanted `do not`. Now a short-lived read-only judge child reads the documents and answers one question through a schema-validated tool call.

**The judge is not trusted.** It must quote the sentence that grants the permission, and the driver checks that sentence actually appears in the file the judge named before honouring anything. A fabricated quote is denied *and reported as a citation failure*, because a judge inventing policy is something you should hear about rather than see silently swallowed. The judge never sees the developer's argument for why the merge should be allowed — only the documents and the question — so it cannot be talked into a yes.

Prose grants the *exception*; it can never grant the *rule*. Default-deny, the `--merge` operator grant and `PI_ENSEMBLE_MERGE_AUTHORITY=0` live in code and cannot be changed by anything in the repository. If you are unsure whether your wording reads as a grant, say it plainly in one sentence — *"Agents may merge a PR to main once CI is green"* — and check the merged event's `authorityQuote`, which records the exact sentence relied upon.

**2. Evidence — did CI actually pass?** The driver asks `gh`, not the agent that just claimed success. It reads `mergeStateStatus` and `gh pr checks`, and it **fails closed**: an unreadable answer blocks the merge. Unlike every other gate in the driver, "no signal" here means stop, because the next act is irreversible.

Required checks reporting **`skipped` or `neutral` do not count as passing**, even though [GitHub counts them as success](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches). A required workflow that gains a `paths-ignore:` silently becomes a gate that can never fail; this driver refuses to merge on one.

When either gate refuses, the cycle parks as `awaiting-human-merge`. **The work is done and pushed** — only the merge is held. Do not `--restart`: that wipes the state file but not the open PR, so the re-run halts immediately on the `existing-pr-detected` pre-flight. Fix the gate that refused instead, so an agent merge can go through:

```bash
gh pr checks <pr>        # what the checks actually say
gh pr view <pr> --web    # review the PR and the checks
```

Then remove the cause: add or repair the grant in `AGENTS.md` (see above), re-run with `/work <issue> --merge`, or resolve whatever the `gh` evidence is failing.

A refusal reading **`gh <version> does not accept --json on` `gh pr checks <n> --json name,state,bucket`** means the installed `gh` predates `--json` on `pr checks` (Ubuntu's 2.46.0 is one). Every merge, readiness read and lean `ci` step on that host refuses as tooling, never as a CI verdict: the table `gh pr checks` prints without `--json` carries no completeness signal, so it is not graded. Install a `gh` whose `gh pr checks --help` lists `--json`, then re-run.

At the `ci` step a weaker version of gate 2 applies: **narration cannot promote a status, but executed evidence can demote one.** An ops agent claiming `ci-status: success` gets checked against `gh`; if `gh` disagrees, it becomes a failure. An unreadable `gh` there leaves the claim standing — burning the retry budget on a run that genuinely passed is worse, and the merge gate is the one that has to be right.

`PI_ENSEMBLE_MERGE_AUTHORITY=0` is not a way to merge: it skips the gate that also verifies the head, so the cycle parks with "no verified head OID". Lean does not read it.

### A green PR parks with a head the review did not cover (#1533)

An approval covers ONE commit. The merged step now reads the PR head OID from the same `gh pr view` that supplied the CI verdict, fetches the branch, and compares that head's merge-base patch identity against the latest passing adversarial row in the clone's review ledger. It then hands the forge only the OID it verified — `gh pr merge --match-head-commit <oid>` (`glab mr merge --sha <oid>`) — so a push that landed after the review is refused by the forge as well as by the driver. The LLM-ops fallback prompt is pinned with the same OID, so the fallback is not a route past the pin.

It parks as `awaiting-human-merge` with `mergeHold.headCheckReason` (plus `reviewedHead` and `headAtMerge`) when:

- the `gh` PR-state read returned no head OID, or one that is not a full 40-char SHA;
- the fetch failed, or the fetched head could not be read;
- the review ledger has no adversarial row for the cycle's branch, or the latest one did not pass;
- the head's patch identity differs from the reviewed one (a real push after review).

**There is no re-review route and no new setting.** A head nobody reviewed is not merged, and a push onto a driver-owned branch after review is a human's call: look at the two SHAs the hold names, then merge by hand or push the branch back and re-run the review. A head that moved only by merging the mainline in is NOT a mismatch — patch identity is insensitive to that, which is what it is for. A grouped cycle (more than one workstream) skips the identity comparison, because its adversarial rows are recorded per workstream tree and not under the integration branch; the pin still applies, and the merged notes say the comparison did not run.

### A `/work` PR is still a draft

With `PI_ENSEMBLE_DRAFT_PR=1` — the default for a headless `/work` — commit-pr opens the PR as a draft so nobody merges it while the six-pass review is still running (#1292). The driver marks it ready once the review has produced a verdict: on entering CI, before its own merge, or at a handoff after the review concluded (an approval, or residual findings that a round cap posted to the PR). It is never marked ready over an open CRITICAL finding, nor over residual findings the PR cannot show it has — the driver reads the merge guard's own disclosure marker off the PR's comments, keyed on the patch being marked ready, so a ready is never licensed where the guard would then refuse the merge (#1398). A PR that **was** marked ready and then has to be reviewed again is made a draft again before that review runs (`gh pr ready N --undo` / `glab mr update N --draft`) — the CI and lens-fix loops used to leave it mergeable for the whole re-review (#1398). A PR that is still a draft at the end of a cycle means one of three things, and the handoff comment says which:

- **"Pull request is still a draft"** — the cycle stopped before the review concluded (a park or halt at commit-pr, during review, or in a fix round), the latest verdict is CRITICAL, or an `ISSUES_FOUND` verdict's findings were never disclosed on the PR. The work is not finished; mark it ready yourself with `gh pr ready <N>` when it is.
- **"Marking the pull request ready FAILED"** — the review is done but `gh pr ready` failed on every attempt (3 per mark point, 6 per cycle); the last error is quoted. Run `gh pr ready <N>`.
- **"the driver could not make the PR a draft again"** — the review was re-running and putting the PR back to a draft failed (or the cycle's `pr ready` attempts were already spent), so the cycle parked rather than review a PR anyone could merge. Make it a draft yourself with `gh pr ready <N> --undo` (GitHub) or `glab mr update <N> --draft` (GitLab) and re-run, or merge deliberately if the findings are settled (#1398).

A draft cannot be merged by `gh pr merge` (`mergeStateStatus: DRAFT`), so a ready that keeps failing also shows up as an `awaiting-human-merge` park. Set `PI_ENSEMBLE_DRAFT_PR=0` to open PRs ready, as before. If your CI skips draft PRs (`if: github.event.pull_request.draft == false`), add `ready_for_review` to the workflow's `pull_request` types, or the head commit's checks stay skipped after the PR is marked ready — and the merge gate does not count skipped as passing.

### Three unrelated failures on one host, and the cause is your git version (`--end-of-options` echoed)

**Symptom.** Several gates fail at once on one host, none of them about the change:

- the `merged` step holds the landing — `awaiting-human-merge` with a hold reading *"the protected-path read for <branch> at <sha> failed (git rev-parse origin/main printed "--end-of-options", not an object id) — a diff that could not be inspected is not a diff that is cleared"*
- verify or diff says *"could not check origin/<branch>: git exited 0 without an object id"*, so the driver cannot tell whether the branch was pushed
- an ordinary `git push` is refused by the public-repository scan with *"a push source could not be resolved to a commit"*, on commits that resolve fine by hand

**Cause: git older than 2.43.** `--end-of-options` tells git "options end here, the rest is a
ref". `rev-parse` only learned to treat it as a terminator later than `diff`, `log`, `grep`,
`fetch`, `merge-base` and `cat-file` did, and an older `rev-parse` does not reject an unknown
dashed argument — it **echoes it to stdout** ahead of the object id. Every one of the three
readers above decides from what `rev-parse` printed, so the echoed literal is read as "not an
object id" and each gate fails closed on a ref that exists.

The three surfaces are the same defect with different consequences, and none of them is a bug
in the change under review: the merge hold refuses to clear a diff nobody could inspect, the
verify read reports `unknown` rather than guessing the branch is pushed, and the push scan
refuses rather than publishing an unscanned range.

**Fix: get a git that resolves the ref, or upgrade.** Check what your host actually runs:

```bash
git --version
git rev-parse --end-of-options HEAD
```

If the second command prints the flag on its own line, that is the cause. Upgrade git to 2.43
or newer. The code fix is to stop passing the flag to `rev-parse` at all — the ref-name
validation refuses a leading `-` before any git runs, which is the protection the flag was
giving — so once you are on a build carrying that fix, these reads work on an older git too.

**What is NOT the cause**, and do not go looking for it: no `--allow-protected` grant, no merge
authority setting, and no flag of any kind lifts any of the three. A protected-path hold is
still a hold you resolve by reading the diff, and `PI_ENSEMBLE_MERGE_AUTHORITY=0` or
`PI_ENSEMBLE_PROTECTED_PATHS=0` would only silence a gate that was correctly refusing to guess.

### Memory searches return the wrong thing (or nothing)

**vipune blends recency into every score by default.** Its config sets `recency_weight = 0.3`, and it returns `(1-w)*raw + w*exp(-1e-6*age)` unless you pass `--recency 0`. The recency term spans 0.3; a whole hybrid top-5 spans about 0.044. So at the default, the ranking is age, not relevance.

Measured on the real store: one memory answering the query, five irrelevant ones. Under `--hybrid --recency 0.3` the correct answer was **not in the top 5**. Under `--recency 0` it was rank 1 by a 2× margin. It degrades with age — rank 1 at one day old, gone from the top 5 by two. This project's corpus spans months.

Three things now prevent it:

- **`searchArgv` is the only place the argv is built**, and it always passes an explicit `--recency 0.0`.
- **Every specialist child is spawned with `VIPUNE_RECENCY_WEIGHT=0`.** This is the one mitigation that is not prompt-shaped: most documented search lines pass no `--recency` at all, and an agent composing its own query would inherit 0.3 regardless of what any prompt says.
- **`test-vipune-argv.ts`** is an offline gate over `modules/`, `agents-base/`, `pi-prompts/`, `skill/`, `docs/`, `README.md` and `AGENTS.md`. It fails if any documented line pairs `--hybrid` with a non-zero recency, or applies a similarity band to a recency-blended score.

**Recency is not banned.** `--recency 0.9 --memory-type observation`, to pull back what a sibling agent stored minutes ago, is a correct use — age-ordering *is* the intent there. What is banned is the combination that measured as broken, and the incoherent one: a hybrid score is an RRF reciprocal (a perfect match reads 0.0769), so a cosine-calibrated band like "0.80+ act" cannot be read against it, and a blended score is not a similarity at all.

**Score bands apply to semantic mode only** — `--no-hybrid --recency 0.0`.

### A dispatch died and the work is gone

Three distinct causes, and they are told apart by *when* the child died.

**The child was about to retry and we hung up on it.** Pi retries transient provider failures itself — 3 attempts, 2s/4s/8s backoff — and stamps `willRetry` on `agent_end`. The harness used to close the child's stdin on any `agent_end`, and rpc mode exits when stdin ends, so the retry never ran. Fixed: stdin stays open while `willRetry` is set. The child's retry is the one worth having — it is in-process, so it resumes with its context intact, where a driver-level retry starts over.

**The driver retried the step with a new child.** When the child's own retries are exhausted the step router re-runs the step (up to 2 more attempts for a severed provider). That is a fresh child with no memory of the first one, and the `↻ … retrying attempt 2` line now says what went with it: `explore attempt 1 lost: 15m09s, 45 turns, 412k tokens — the step restarts from the beginning`. For `develop` only the conversation is lost — the worktree is the same one, so the retried developer is told a previous attempt was interrupted and to read `git status` / `git log` there before implementing anything. Seeing this line means a provider or network fault, not a defect in the change.

**A fan-out step hit a 429 and halted instead of waiting.** The taxonomy honours a provider's `retry-after` — that is why single dispatches recover from throttling. It never ran for fan-out children, because the router classified only the last event and `runDevelop` ends on `branches-converged`. The first fix reached only the scrollback line: the `✗ step failed` line was withheld for a retry the router then never made, so a multi-workstream develop still halted with `transientRetryAttempts: {}`. The retry decision now uses the same lookup, and a fan-out whose workstreams *all* failed transiently waits and re-runs like a single dispatch (up to 2 more attempts). Note the deliberate limit: if *any* workstream succeeded, the step is not retried, because re-running it would re-dispatch work that already landed — the develop step itself re-runs only the failed workstreams, once.

**The machine went to sleep.** This is the most common one on a laptop and it looks exactly like a provider failure — `Provider request error: terminated`. That string is undici's mid-stream body abort, raised when a socket dies; the real cause is discarded upstream. Signs it was a suspend:

- the gap before death is 15–25 minutes with no output
- a long shell command shows huge wall clock and tiny CPU (`real 15m37s / user 0m28s`)
- the same error appears on unrelated providers

Check with `pmset -g log | grep -E 'Sleep|DarkWake'`. Note that `pmset -g custom` showing `sleep 1` is *not* disabled sleep — if the only assertion holding it off is powerd's "Prevent sleep while display is on", the machine sleeps a minute after your screen switches off, in DarkWake cycles you never see.

The fix is not in the harness:

```bash
caffeinate -dimsu          # for the session
sudo pmset -a sleep 0      # permanent
```

### The developer prompt now carries prior memory

At the develop step the driver searches for memories about the files the workstream will touch, and injects what it finds above the task. Rows are framed as **hypotheses** and carry `[vipune:<id>]` so the developer can cite one back if the code disagrees with it.

If the brief is empty, that is recorded (`memory-inject` with `emptyBrief: true`) rather than passing silently — a retrieval leg that returns nothing forever is a failure this project has already shipped once, invisible for the life of the feature because nothing counted it.

**Why the rule differs from the seam's own defaults**, all measured:

| Choice | Why |
|---|---|
| Unfiltered, not `--memory-type guard` | Filtered, `permission-guard.ts` scores 0.0385 and is missed; unfiltered it scores 0.076923 and is found. Guards are 5 of 111 rows — the filter discards 95% of the corpus. |
| Agreement bit only, no `SIM_FLOOR` | Re-adding the floor drops files-hit from 22/24 to 8/24 and removes **zero** false positives. |
| One query per basename, plus the stem | Concatenating names scored the target guard 0.6301 — below any usable floor — where the basename alone scored 0.6513. |

The threshold stays at 0.075 rather than the measured-clean 0.04 separator: 0.075 gives precision 1.00 against 0.04's 0.85, and a memory injected into a developer's prompt is adopted at first exposure.

Escape: nothing to disable here — if vipune is missing, slow or broken, the brief is simply empty and the cycle is unaffected.

### An agent tried to edit a memory and was refused

`vipune update <id> --text "…"` is denied to every role. The memory-write guard refuses `vipune update -t`, `delete` and `prune` in every child, trust or strict, and it refuses any vipune verb shape it cannot read (glob, brace, expansion, unknown word), fail-closed.

The reason is that `update --text` **replaces content in place**: one row before, one row after, no
new row, no `superseded_by` lineage, no undo. The id survives, so any prior citation of that memory
now points at different text — which makes it quieter than `delete`, and worse.

Repairs go through `add --supersedes`, which keeps the original row (six already exist in this
project's store) and leaves the correction auditable and reversible.

If you want to edit a memory yourself, do it outside the harness — this restriction is on agents,
not on you.

### Two contradictory memories — which one comes back?

Recency matters here, but not as a score. vipune can blend age into the ranking (`--recency`), and that is precisely what broke retrieval: the recency term spans `w` while a hybrid top-5 spans ~0.044, so blending replaces the ranking rather than weighting it.

Staleness is resolved in three places instead, none of them the score:

| Where | Mechanism |
|---|---|
| Write time | A conflict at ≥0.85 cosine should `--supersedes` the older row. This is the durable fix — the older memory becomes `superseded` and stops being returned at all. |
| The data model | `MemoryHit.created_at` — always returned by `search --json`, previously discarded by the seam. |
| After retrieval | `preferNewest` collapses near-duplicates to the newest, **per memory type**. |

Type matters because volatility does. A `preference` is the operator's current wish and a `fact` about the codebase decays with every commit, so for those the newest statement wins. A `guard` is a hazard learned once and stays true until the code it describes changes — two guards about one file are usually two *distinct* hazards, so they are never collapsed.

Near-duplicate is judged on content overlap, not on score: two rows that say opposite things about the same subject retrieve at *similar* scores, which is exactly why the score cannot separate them.

### Agents can no longer delete your memories

`agents.json` granted `"vipune *": "allow"` to all six roles. `vipune delete <ID>` takes no confirmation flag, and the wildcard also reached `vipune mcp`. The allowlist is explicit: `search`, `add`, `get`, `list`, `validate`, `doctor`, `version`. `delete`, `update`, `mcp`, `reindex` and `project` are granted to no role — an operator runs those. (`update` was allowed until it was measured to replace content in place with no lineage; see below.)

### False claims in a diff — and why there is no seventh lens

A `/work` cycle shipped a PR with two defects the six-pass review missed entirely, returning one cosmetic LOW finding: a documentation paragraph describing the **bug** as the intended behaviour (contradicting the same file 70 lines below), and invented hardware specifications with no source anywhere in the repo.

The obvious remedy was a seventh "documentation truth" lens. It was researched and rejected:

- **No shipping reviewer has that lane.** Graphite alone publishes a "Documentation issue" category, and its own docs demote it to a bullet under Logic bugs. Codacy's and DeepSource's "Documentation" categories mean *presence*, not truth. Where it exists at all (CodeRabbit) it is a separate pre-merge pass, not a lens.
- **Consistency detection is not truth detection.** Kang, Milliken & Yoo ([arXiv:2406.14836](https://arxiv.org/abs/2406.14836)) measured that existing code-comment consistency detectors have *no statistically significant relationship* with comment accuracy.
- **The lane already existed.** `skill/code-review-simplicity/SKILL.md` lists *"Confusing or contradictory documentation"*. SIMPLICITY was chartered for the first defect and said nothing.

**What actually caused the miss** is worth knowing if you write reviewers of your own. The reviewed diff is built from `origin/<base>..origin/<branch>`, but lens children run with `cwd` set to a **worktree that stays detached at `baseSha`**. They keep read/grep/bash — only write/edit/multiedit are stripped — so a reviewer *can* open a file, and gets the version from before the change. The contradicting line was outside the diff and stale on disk. A seventh lens would have inherited that blind spot exactly.

Two mechanisms replace it, one per defect:

| Defect | Mechanism |
|---|---|
| A claim contradicting something outside the diff | **Evidence supply** — the post-change content of changed prose files, read via `git show origin/<branch>:<path>`, is included in every lens prompt, along with a standing warning that the working tree is at the base commit. The existing lane can finally see what it was chartered to judge. |
| An invented specification with no referent | **`claim-scan`** — deterministic and model-free. It extracts checkable particulars from lines the diff adds to prose files and greps the branch for each one. |

**The grounding rule matters in both directions.** A token counts as grounded when it occurs *outside the prose file asserting it* — in code, config or tests, **including lines this same diff added**. Same-diff code must count, or this project's own rule that documentation ships with the change it documents would make the scan fire on nearly every honest PR. And prose must not ground prose, or an invented specification would validate itself.

**A path is the one exception, because a path asks a different question.** "Does this file exist?" is answerable directly, and the token's own occurrence adds nothing to the answer — so a `path` claim is also grounded when the file it names exists on the branch, resolved against the citing file's directory **or** the repo root (`git cat-file -e origin/<branch>:<path>`; either resolution existing is enough). Without it, every relative path in a `SKILL.md` was ungroundable by construction, because its target is itself prose: one cycle reported eight MEDIUM findings against six `references/*.md` files that all exist. Two boundaries keep the escape narrow. It applies to `kind === "path"` **only** — a product, quantity, flag or env token still needs a non-prose referent, so "Serverless v2" described only in another prose file remains a finding. And a token that is not a valid repo path (`..`, a leading `/`) is *"could not tell"*, not "absent": the scan never asked git, so it does not report a file it never checked. A git failure is the same signal, and likewise never becomes "Unsourced path".

If `claim-scan` flags something legitimate, the fix is usually to point the prose at something real. A URL or a product name that genuinely has no repo referent is the case the escape hatch exists for:

```bash
PI_ENSEMBLE_CLAIM_SCAN=0 /work <issue>
```

### How severe is "blocking"? Your project decides

A lens assigns a finding's severity — that is its judgment. Which severity is serious enough to **stop a merge** is your project's call, stated in your `AGENTS.md`:

> Six-pass review findings are blocking at HIGH severity and above.

That is pi-rukas's own sentence, and since this change it is read rather than merely written down. Say something equivalent in your own `AGENTS.md` to move the bar. Rules:

- **No `AGENTS.md`, or one that never mentions review severity, is the normal case** — you get the default, `HIGH`. Most repositories state no bar anywhere, and at a `MEDIUM` bar that majority got ordinary best-practice findings turned into fix orders. This deliberately differs from merge authority, which fails closed and denies when doctrine is silent. Configuration falls back to a default; authority does not.
- **Loosening requires a verified citation.** The judge must quote the sentence, and the driver checks that sentence exists in the file — the #407 mechanism, reused unchanged. A fabricated sentence cannot raise your bar.
- **Doctrine is read at the cycle's base commit**, so a cycle cannot lower its own bar mid-run.
- **`CRITICAL` always blocks.** A project may decide MEDIUM findings are advisory; none gets to wave through a CRITICAL.
- **A disabled policy judge resolves to the same `HIGH` default.** With `PI_ENSEMBLE_POLICY_JUDGE=0` nothing can be read out of doctrine, so every project — including one that states a bar — lands on `HIGH`.
- `PI_ENSEMBLE_REVIEW_THRESHOLD=<severity>` overrides everything for one run.

### Structured markers in subagent replies (#408)

Steps ask their child to end with a marker (`VERDICT: APPROVED`, `ci-status: success`, `#561: NEEDS_WORK`). One shared reader (`extension/src/reply-markers.ts`) accepts every shape agents actually emit — `**VERDICT:** APPROVED`, `verdict: approved`, and the heading form:

```
### VERDICT
APPROVED
```

It also reports **absence** distinctly from a parsed value. That distinction is the point: before #408 each site collapsed "no marker" into some default, and the defaults were wrong in the dangerous direction.

| Site | A miss used to mean | Now |
|---|---|---|
| `parsePerIssueVerdicts` | **build the issue** — nothing in the reply said so | `NEEDS_CLARIFICATION`; the issue is dropped and the operator is told the verdict was unreadable |
| adversarial `VERDICT` | `ISSUES_FOUND`, with the whole approval message handed to the fix-developer as "findings" | still another round, but the reply is labelled as unparsed prose rather than presented as defects |
| `ci-status` | CI failure — burning a retry and possibly parking a green cycle | only an explicit `failure`, or a genuinely absent marker, counts as failure |
| handoff `needs-human-attention` label | *applied* — the matcher also matched *"I could not apply the label needs-human-attention"* | not parsed at all; the driver runs `gh --add-label` itself and records what happened |

If you see a cycle drop an issue with *"the verdict for this issue could not be read"*, the explore child did not emit a per-issue marker. Re-run; if it recurs, the issue body is likely confusing the resolver.

### A cycle cannot grant itself authority (#406)

Gate 1 above reads `AGENTS.md`. The `merged` step runs **after** `commit-pr` has integrated the developer subagents' patches into the repo — so until #406, a developer that wrote *"LLMs are allowed to squash merge PRs"* into `AGENTS.md` had that sentence integrated by the driver's own consolidation and then read back as permission. The cycle authorised itself.

Two different mechanisms close this, because there are two different threats:

| What changed | Mechanism | Why this one |
|---|---|---|
| `AGENTS.md`, `CLAUDE.md` | **Neutralised** — doctrine is read at the cycle's `baseSha` via `git show`, never from the working tree | A grant written during the cycle is invisible to the gate, but an *honest* docs change still ships in the PR. Blanket-halting would break the rule that documentation ships alongside the behaviour it describes. |
| `.github/`, `.pi/`, `CODEOWNERS`, `agents.json` | **Halted** — the develop gate fails with `protected path` and the cycle parks | These define what *verified*, *reviewed* and *green* mean, and they take effect within the same cycle: a workflow edited at develop is the workflow the `ci` step then reads. Reading them at base does not help, because the running system uses the working-tree copy. |

If the develop gate halts on a protected path, the message names each path and prints the exact command to re-run with. A developer re-dispatch can never satisfy this gate, so the remedy is yours. Either make that change yourself, or — if editing those files genuinely *is* the work you asked for — grant exactly those paths for one cycle (#1090):

```text
/work <issue> --restart --allow-protected .github/workflows/ci.yml
```

`--allow-protected` (or `--allow-protected=<path>`) is repeatable, takes a comma-separated list, and applies to a single-issue invocation only — a queue would hand it to unrelated cycles. It admits **only the paths it names**, matched exactly — case included — after normalisation (a leading `./`; a trailing `(new)`-style annotation is stripped from what you type, never from the paths develop touched): a grant for `.github/workflows/ci.yml` does not admit `.github/CODEOWNERS`, the `.github/workflows/` directory, or the destination of a rename it does not name. Any ungranted protected path in the same diff still halts, committed or not. The grant does not bypass the scope fence — a granted file outside the workstream's declared scope still trips it. Like `--merge`, it is operator-only: `start_work_driver` has no parameter for it and forces it empty, and nothing in the issue body, the spec or the planner's output is read as a grant. It is recorded in the state file (`protectedGrant`) and shown in the handoff and the PR body, so the reviewer knows to read those files as changes to what verification means. A path the gate never halts on (e.g. `src/a.ts`), or a flag with no path, is refused rather than ignored.

**A rename is checked on both sides (#1378), and each side needs naming separately.** `git mv .github/workflows/ci.yml src/ci.yml` — a workflow moved out of the way — halts on the **source**, even though the destination is an ordinary `src/` path; `git mv src/app.ts .github/workflows/deploy.yml` halts on the **destination**. A grant naming only one side does not admit the other, so moving a protected file aside is not a way through the gate. The rename *source* feeds only the protected-path check: it is not counted as a changed file by the frontend-only verify skip, the falsily-green evidence check, or the scope/fanout gate, so moving a file cannot change those verdicts.

**A deferred protected path is fenced out of the plan, and an edit to it anyway halts (#1676).** When the plan-to-spec gate leaves a protected, ungranted path out of its deliverables, the path is removed from every workstream's `paths` and named in its `outOfScope`, and the develop prompt marks it "protected, no `--allow-protected` grant" — so the developer is told not to touch it. If a developer edits it anyway, the cycle halts at the protected-path gate exactly as it does for any other protected path, printing the exact `--allow-protected <path>` command to re-run with. A workstream whose only declared path *was* that deferred path and which changed other files fails the scope-fanout gate ("cannot be bounded") rather than silently skipping the bound it has no denominator for.

**A protected path with a non-ASCII name cannot be granted.** The gate reads both change sets NUL-separated (`status --porcelain -z --untracked-files=all`, `diff -z --name-status -M -C`), so a name like `.github/workflows/wörkflows.yml` is decoded and named verbatim in the halt rather than as the `"…\303\266…"` git prints by default. But `--allow-protected` accepts only plain path tokens (`[A-Za-z0-9._/@+-]`), so such a path is ungrantable by construction: the halt says so and names it in prose instead of printing a copy-paste command for it. The command is printed for the paths that **can** be granted — one ungrantable name in a mixed change set does not cost the operator the grant for the ordinary paths, nor the caution to review each path's diff before granting. `PI_ENSEMBLE_PROTECTED_PATHS=0` is the only way past an ungrantable name — and the right answer is usually that a cycle should not be writing that file at all.

The process-wide escape hatch still exists and turns the gate off for every path, in every cycle that Pi process runs:

```bash
PI_ENSEMBLE_PROTECTED_PATHS=0 /work <issue>
```

A doctrine-prose edit is not a failure; it appears in the verify notes as *"allowed, and inert for this cycle"*. If merge authority is unexpectedly denied on a repo whose `AGENTS.md` clearly grants it, check that the grant is **committed at or before the cycle's base** — an uncommitted grant in your working tree is exactly what this gate ignores.

**`--allow-protected` does not make the driver merge the PR (#1529).** The grant authorises the develop-time *write*; the merge is a separate question, and a protected diff is not agent-merged either way. The `merged` step and the merge guard both read the PR's own commits — `diff -z --name-status -M -C` from `merge-base(<remote>/<branch>, <remote>/<mainline>)` to the **head the merge is pinned to** — and park the cycle `awaiting-human-merge` with the PR left open when it names `.github/`, `.pi/`, `CODEOWNERS` or `agents.json`, on either side of a rename. Neither gate reads `PI_ENSEMBLE_PROTECTED_PATHS`, so the process-wide switch above disables the develop halt and never re-enables an auto-merge of a protected diff; a read that cannot be had is a refusal too. **The fix is not a flag: you merge that PR yourself**, after reading the diff of each named path. A protected file that changed on `main` after the branch was cut does not hold the cycle — the merge base, not the two-dot range, is what the read diffs from.

### Parallel group execution

`/work N M P …` runs up to `PI_ENSEMBLE_PARALLEL_GROUPS` (default **3**) groups concurrently. Each group develops in its own `.worktrees/` tree, so the only shared resource is the repo root, and every operation that touches it — branch creation, patch integration, commit, push, `gh pr create`, the verify gates, lens-fix re-integration, `restoreCheckout`, worktree teardown — runs under a single integration lock. That lock is an in-process promise chain plus an `O_EXCL` lockfile under `.git/`, so a second `/work` invocation or a second Pi process on the same clone is also serialised.

Child-process load is bounded by `PI_ENSEMBLE_SPAWN_CAP` (default 64), **not** by the group count: excess spawns queue FIFO. Each workstream's develop step spends one child — the developer; the speculative explore that used to accompany it is opt-in (`PI_ENSEMBLE_SPECULATIVE_EXPLORE=1`), so develop's default fanout is M, not 2M.

**Verify timeouts in a CPU-limited container** (#1325). Groups × workstreams each running a full suite used to ignore the machine: in a container with a 2-CPU quota, three concurrent cycles' verify runs starved each other past `PI_ENSEMBLE_VERIFY_TIMEOUT_MS`. The driver now reads the host's CPUs and memory (`os.availableParallelism()`, `os.totalmem()`, lowered by a cgroup v2 `cpu.max` / `memory.max` or the v1 equivalents) and lowers the unset group and workstream defaults to fit, and the verify commands it runs queue behind `PI_ENSEMBLE_VERIFY_CONCURRENCY`. Explicit settings win. The group and workstream defaults hold only from about 9 CPUs and 18 GiB up, so an 8-CPU / 16 GiB laptop now runs 2 groups and 4 concurrent verifies; set `PI_ENSEMBLE_PARALLEL_GROUPS`, `PI_ENSEMBLE_MAX_WORKSTREAMS` or `PI_ENSEMBLE_VERIFY_CONCURRENCY=0` to restore the old limits. To see what a cycle chose, run with `PI_ENSEMBLE_DEBUG=1` (the `resource budget` line at cycle start) or read `resources` in `pi-rukas-headless --json`. A verify run that probes its base to attribute a failure runs the probe in the slot it already holds, so a ceiling of 1 (a host under 4 GiB or 4 CPUs) never queues behind itself.

Set `PI_ENSEMBLE_PARALLEL_WORK=0` for strictly sequential execution.

### Park-and-continue (was: halt-on-non-merged)

If a group's cycle terminates as anything other than `merged`, the queue **parks that group and carries on**. At the end you get one report:

```
pi-rukas: /work queue finished — 4 merged, 1 parked
  ✓ group-a (#561) — merged
  ⏸ group-b (#562, #563) — cap round-cap at lens-review
      → review the findings on #562's PR — the fix loop did not converge
  ✓ group-c (#564) — merged
```

Each parked entry carries the cap that fired, the step it died on, and the action *you* have to take.

**Only a systemic failure halts the whole queue**, because only those make the next group's attempt pointless:

| Failure | Queue |
|---|---|
| Review cap, adversarial rejection, verify-gate rejection, dirty tree, exhausted transient retries | **parks**, continues |
| `rate-limited:quota-window` — nothing will succeed until the reset | **halts** |
| `rate-limited:quota-terminal` — provider spend cap | **halts** |
| Driver throw (unknown shape; unsafe to continue past) | **halts** |

Escape hatch: `PI_ENSEMBLE_QUEUE_HALT_ON_FAILURE=1` restores the old halt-on-first-failure behaviour.

**Why this reversed (#368).** The old rationale was that an intermediate handoff signals something the operator wants to review before the next group starts. In practice the halt *buried* that signal: one reviewable handoff arrived underneath N unstarted issues that then had to be re-driven by hand. Measured on this repo, `/work` over 13 issues died on #279 and left **11 unrelated groups unstarted** — and 69% of the failures that trigger a halt are provider infrastructure (#366), i.e. they say nothing at all about the remaining work. The parked entry preserves the review signal; halting the queue only added work.

### `--restart` semantics with a multi-issue queue

`/work 561 562 --restart` applies `--restart` to **every** cycle — each group's state file is wiped before its cycle starts. For groups that have no prior state file, `--restart` is a no-op.

### Why deterministic grouping rather than PM-narrated?

The compiled driver's PR10 shortcut (v0.12.5–v0.12.14) bundled ALL issues into ONE PR without any judgment — that empirically failed 3× (project memory). PR15's retreat to strictly-sequential was safe but ignored real relatedness signal. PR16's grouping rules encode explicit heuristics (link markers, path overlap, subsystem tags) that produce reproducible partitions — same input → same groups, testable, no LLM budget, no drift between runs.

### `develop` no longer spawns a second `explore:speculative` child

**Symptom**: you expected an `explore:speculative` dispatch alongside each developer and see only `developer` in the scrollback and event log; or `PI_ENSEMBLE_SKIP_SPECULATIVE_EXPLORE=1` appears to do nothing.

**Fix**: nothing to fix — that is the default now. The speculative explore hands its findings over through a scratch file the developer prompt names, and measured across a full day of live cycles the hand-off never completed: the developer reads that path 3-7 seconds in, the file landed 14-130 seconds later, and every access returned `ENOENT`. It also was not free — `develop` resolves at `max(developer, speculative)` and the explore finished last on 6 of 23 measured branches, 1425s in total. It cost 397k-956k tokens per child for output nobody read.

Set `PI_ENSEMBLE_SPECULATIVE_EXPLORE=1` to turn it back on; `PI_ENSEMBLE_SKIP_SPECULATIVE_EXPLORE` is gone and setting it does nothing. If you want the context without the race, the version worth building is one that awaits the explore and inlines its findings into the developer prompt — no file, no race.

## Outcome-verification gates — `verify-failed:<step>` cap-hits (PR17+)

### What they are

After the `develop` step (when every branch claims success) and after the `commit-pr` step (when the consolidation gate passes), the driver checks **executed evidence** instead of trusting the subagent's "done" claim. No LLM judges this — the driver runs the checks itself:

**develop:**
- At least one worktree has a real diff — uncommitted porcelain entries, or commits ahead of the `baseSha` recorded at the branch step. All worktrees empty = the claim was hollow.
- The project's **verify command** exits 0 in each changed worktree.

#### What `verify-failed:<step>` means, and the caps that split from it (#1349)

`verify-failed:<step>` means the gate ran and judged the change. Parks that reached no verdict on the code have their own caps:

| Cap | Meaning | Before #1349 |
|---|---|---|
| `verify-timeout:<step>` | Every failure is a verify run killed at its bound. | (#1324) `verify-failed:<step>` |
| `verify-env:<step>` | Every failure is a run that reached no verdict: the system refused to start a process (`[host-resource-exhaustion]`), or the command ran and imported nothing (`[verify-env-fault]` — every collected module died on the same import error, no test row failed), or it printed past the output bound so its evidence was truncated (`[verify-output-overflow]`). Every failure is one of those, or a timeout. | `verify-failed:<step>` |
| `verify-baseline-red:<step>` | The base-commit probe found the verify command red without the change (`[baseline-red]`) for the same verify command the probe re-ran. | `verify-failed:<step>` |
| `pr-not-open:<step>` | The cycle's PR was merged or closed when the step started: the commit-pr re-entry refusal, or the PR-gone park. | `verify-failed:<step>` |
| `fix-pass-park` | The adversarial fix pass parked on its own check (scope fence, no-op pass, comment retention, a read that failed closed). | `verify-failed:develop` |
| `lens-fix-scope` | #1852 — the lens-fix round changed files outside its fence and nothing was pushed (see "A lens-fix round parked on …"). A scope refusal, never a verdict on the code. | (no fence existed — the change was pushed) |

One real failure next to any of these is a code failure, so the cap stays `verify-failed:<step>`. A tool that counts or routes parks by cap (a queue, a dashboard, a headless host) used to file all of these as code failures. If it matched `verify-failed:` to mean "the gate parked", match the new caps too. #1765 added `verify-baseline-red`, which first landed as `verify-baseline-red:branch` and now raises only at the develop step (`verify-baseline-red:develop`), so a rule that only knows the develop and commit-pr steps keeps filing the cheapest of these parks as a code failure.

#### `[host-resource-exhaustion]`: the gate could not run

**Symptom:** The develop step ends with `verify-env:develop` (`verify-failed:develop` before #1349) and the evidence lines start with `[host-resource-exhaustion]`, quoting `/bin/sh: 1: Cannot fork`, `fork: retry: Resource temporarily unavailable` or `spawn … EAGAIN`. A real failure among them keeps the cap `verify-failed:develop`, and the handoff still says which checks never ran.

**Cause:** The host (or the container's pid limit) had no room to start a process, so the driver's git / verify / smoke commands never executed. This is an environment failure, not a verdict on the change — the gate still fails, because an unrun gate is not a pass, but nothing was learned about the diff. Before this label existed the same condition was reported as `[needs-human-decision] … (no specific assertion could be extracted)`, or as `consolidated-verify-conflict` ("two workstreams edited the same lines") even on a single-workstream cycle.

**Fix:** The evidence line quotes `cgroup pids.current=N of pids.max=M` for wherever the driver runs, with the counters read just after the failure. The quoted counters appear only when they are readable (cgroup v2 on Linux); otherwise the line says the limit is unknown and you read the limit yourself. In a container that is the container's own limit (docker `--pids-limit`), not a host ulimit — `ulimit -u` on the host will show nothing to raise. If the counters show headroom, the limit may have been hit transiently by a burst of parallel processes and drained before they were read; re-run the cycle before changing the limit, and check the other ceilings the evidence names. A count at the limit with a low load average means leaked or unreaped children: inside the container, check that PID 1 is an init (`cat /proc/1/comm` → `tini`), restart the container or raise its pid limit, then re-run the cycle. Do not start by inspecting the diff: it has not been judged either way.

#### The headless runner aborted (`panic: abort() called`) during lens-review

**Symptom:** `pi-rukas-headless work N --json` dies with `oh no: Bun has crashed` / `panic(main thread): abort() called` (exit 134), usually in `lens-review`, and the container's `pids.events` counts refused forks. Before #1591 the `--json` result was empty, even when the cycle had already opened its PR.

**Cause:** The container ran out of pids (`pids.max`, docker `--pids-limit`, which counts threads as well as processes). The review started all six lenses at once, and each lens can run the product's gate; a gate that runs its tests in parallel, six times side by side, can use many times what a cycle otherwise needs. When Bun cannot create a thread it aborts natively, so no JavaScript handler can write the result.

**Fix:** Since #1591 the lens fan-out is bounded by the host budget, which now reads `pids.max`: one lens per 1024 pids, and no more than the host's workstream slots (the `resource budget` trace line and `resources.limits.lensConcurrency` in the `--json` result show the value). Set `PI_ENSEMBLE_LENS_CONCURRENCY` to choose it yourself, or raise the container's pid limit. If the runner still dies, the headless supervisor writes the `--json` result from the state files (`error.code: "crash"`, exit 30), so the host sees the cycle's branch and PR. Re-running `work N` resumes a cycle whose runner died, from its last step boundary.

#### `verify-baseline-red:<step>`: the gate was already red at the base commit

**Symptom:** The cycle parks with `verify-baseline-red:branch` or `verify-baseline-red:develop` (`verify-failed:develop` before #1349, and never at `branch` before #1765), and the first evidence line starts with `[baseline-red]` and names the base sha and the assertion that fails there.

**The cap names `develop`, and the probe runs beside the branch step (#1765).** Awaiting the pre-develop probe IN the branch step cost a median 711 s on every cycle of a busy mainline — the green cache is keyed on the exact (`baseSha`, command, tier bound) triple and holds one record, so it is cold on essentially every cycle — in exchange for a zero-dispatch park on the ~2 % of runs whose base was red. So the branch step now *registers* the probe in a throwaway `.worktrees/baseline-verify-branch-<issue>` checkout of `baseSha` and returns; plan and branch proceed while it runs. The develop gate awaits that promise only when its own verify has already failed, and attributes a red base there. A `:branch` cap no longer exists; a state file from an earlier build naming one is a cycle that paid the old price. Waiting on the promise is bounded by the same tier bound the gate's own comparison would have used, so a probe that hangs cannot hold the gate open past the run it replaced. The develop gate's event log carries one `driver:base-health` line per consultation, naming the colour and the probe's measured ms.

**Cause:** The verify command fails on a clean checkout of the cycle's base commit, so the gate was red before the change was written and no change can pass it. At `:develop` it fires when the background probe established the base red, or when the base demonstrably fails the way the change does — every failure of the change's run contains the assertion extracted at base, or the base run and every change run timed out. A base that fails on a different assertion, on one that cannot be extracted, on a panic header no per-test verdict line named (below), or by timing out while the change fails on a real assertion does not excuse the change, and the `[baseline-red]` finding still leads the evidence while the cap is `verify-failed:develop`.

**A red base that trails the default branch is not yours to fix (#2341).** After a red base run, the driver asks the git fact locally (`merge-base --is-ancestor` + `log --oneline base..origin/<branch>`, never `gh`, never the network). When the base is a strict ancestor of the default-branch tip with commits between them, the `[baseline-red]` finding carries `[baseline-behind-default-branch]`, names the behind-count and the commits the base predates, and **drops the fix-the-base instruction** — no change authored on that base could make the gate green, so "fix the gate at the base commit" was an unactionable demand (one production cycle spent 58 minutes on exactly that advice while the fix already sat on the default branch). The finding states the divergence and withholds causation: the probe cannot prove those commits explain the red, only that the base predates them. The recovery is to re-run against a base that includes the default branch (rebase/re-branch the cycle), not to fix the base. When the ancestry reads cannot be resolved locally (no `origin/HEAD`, `origin/main` or `origin/master`), the finding says the staleness could not be established and keeps the classic advice — an unreadable probe is never read as "mainline does not explain the red". The reason it names is a fixed vocabulary (`the default branch could not be resolved locally`, `the ancestry read did not answer`, `the divergence read did not answer`), never git's own error text, which would quote the repository's paths into a published handoff; the raw failure goes to the driver's trace instead.

**Cargo/Rust failures quote the panic, never the target summary (#2341, #2372).** libtest prints the failing verdict as `thread '<test>' (<id>) panicked at FILE:LINE:COL:` — between the quoted name and `panicked at` sits an OS thread id, and a current cargo stamps it on EVERY header it prints, `main` and pool worker included — with the message on the next line; the handoff quotes that pair (test, file, line, measured value, bound), **the id included**, because it is what the operator greps the log by. The id is per-thread, not per-process, so two runs of one failure never print the same one: identity therefore removes it out of BOTH of its operands — the key (`rustPanicSamenessKey`) and the haystack that key is contained in (`stripRustPanicThreadIds`, asked by `sharesAssertion`). Normalising only the key is the trap that class: an id-stripped key never occurs verbatim in a stream that still carries the ids, so every base-excuse silently misses while every key-vs-key test stays green. cargo's trailing `error: test failed, to rerun pass \`--bin X\`` line — and cargo's other run-level summaries (`error: process didn't exit successfully: …(signal: 6, SIGABRT)`, `error: 1 target failed:`, `error: could not compile …`) — are byte-identical for every failing test in a target, so the whole family is recognised as evidence, never names a check, can never be "the assertion at base", and can never make two different Rust tests compare as the SAME assertion: a change that adds a new failing test to a target that was already red stays attributed to the change. A panic header is also refused as "the assertion" by the name-correlated `should_panic` veto, which is asked over the WHOLE stream a quoted window was cut from (the verdict line that decides it routinely sits above the window's elision): ANY per-test `test <name> ... ok` line for the header's exact name vetoes — monotone, so an earlier `ok` beside a later `FAILED` for the same name still vetoes, because a workspace prints the same name from two crates and one crate's FAILED may not unshield the other's passing capture. A name no per-test verdict line mentions at all is NOT refused as "the assertion": the target-level `test result:` tally describes the whole TARGET and a `---- <name> stdout ----` block label names the block's own test, so neither says which test printed the header, and nothing in the stream attributes that print away. So a panic on a non-test thread inside an otherwise green target (`worker-3`, `tokio-runtime-worker`, `<unnamed>`) and a `#[should_panic]` doctest (header `thread 'main' (2348421) panicked at src/lib.rs:5:1:`, verdict line `test src/lib.rs - name (line 3) ... ok`) stay QUOTABLE — that header names the file, the line and the measured value, which is what the operator reads. These two classes are quoted as a DECISION, not a parse failure: an id-bearing header parses, its name reads and its key reads, so the asks below are genuinely made of them and answered on the evidence. What such a header can never be is the key that excuses: the excuse question (`baselineExplainsChange`, gated by `panicCanExcuseChange`) grants a Rust panic as "the assertion at base" ONLY when the base run's own per-test verdict line reports that exact test name as `FAILED` — an `ok`, a name no verdict line mentions, or anything else unclear is no excuse, and the target-level `test result:` tally is not evidence about one test. A thread the base run never judged failing therefore says nothing about the base, so a change that adds a failure beside such a print keeps its attribution and its corrective round. The cost of that asymmetry is one round in the other direction: a base whose panic name the run never reported no longer excuses anything, and the cycle re-runs. Refusing the QUOTE as well needs cargo's per-target banner (`     Running unittests src/main.rs (…)`, `   Doc-tests pkg`) to say which run a header belongs to; until that identity exists those classes are quoted rather than guessed away. Target-scoped verdict lookup — the banner's only use here — is not available on the production stream: cargo prints those banners to STDERR while libtest prints headers, verdict lines and tallies to STDOUT, and the exec layer concatenates the whole stdout block before the whole stderr block, so no banner ever precedes the verdict lines it would have to bind. That is why the two refusal classes above are deferred rather than approximated, and why the pre-1.73 inline form (`thread 'main' panicked at 'boom: oh', src/main.rs:5:5`) keeps its current behaviour: its token run ends at the colon INSIDE the quoted message, so its key is that truncated header — the truncation lands before the location, so file and line are out of the key and only the thread name and the message text up to that first colon discriminate — and two inline-form failures carrying the same thread name compare as the SAME assertion whenever their messages agree up to that first colon — the known misparse, disclosed rather than fixed, because the containment rule it reaches is the shipped one and a pre-1.73 spelling no current cargo prints is not worth reopening it for. An inline message with no colon before its first space is the sub-case that does compare as nothing. Everything the stream does report stands: a bare binary panic named `main` below a completed stage's green tally — a later build/binary stage dying after an earlier stage passed — has no `test main ... ok` line, so it still anchors and quotes (and, `main` never having been reported FAILED, still never excuses).

**A red base is a base that is red TWICE (#1826).** One production repository, one day: ten of twenty cycles parked as `verify-baseline-red` on a SINGLE red run of the whole-command base probe — four inside one 40-minute window, while a fifth cycle started inside that window ran the same check on the same mainline, passed, and merged. So a first red run now triggers a SECOND run of the same command on a FRESH throwaway checkout of the same commit (`.worktrees/baseline-verify-…-base2`; the first run's tree is never reused, because a gate that writes into its own checkout would otherwise be confirming itself), and the cap may be claimed only when both runs agree. The precise arms: red + red with at least one failing test named by BOTH → baseline-red; red + red with no names on either → baseline-red (a non-loop gate names nothing, so red twice is sufficient); red + red where the names are disjoint or named by only one run → not baseline-red; red then green, red then `unknown`, or a second run killed at its bound → not baseline-red, and the develop failure is attributed to the change exactly as a green base's is, with the flaky base recorded in the `driver:base-health` consultation. A FIRST run that was killed at its bound, or that reached no verdict, triggers no second run at all — it keeps its existing routing, because a run that judged nothing has nothing to confirm. The `[baseline-red]` evidence line, `baseHealthRedEvidence` and the `verify-baseline-red:develop` handoff all name BOTH runs and each one's outcome. The cost stays where it belongs: a green first run pays for one run, and only a red base pays for the second.

**A `[baseline-red]` entry wins the cap by attribution, not by position (#1765).** The rule used to be that the verify command's failures had to be the gate's *only* ones, so one foreign entry beside it — a scope fence pushed before the verify chain, a skip-ratchet or smoke failure — relabelled a red base as `verify-failed:develop`, which is the one cap a corrective developer round may earn. Three attempts on one base each re-paid a develop round (4909 s, 6883 s, 8211 s) that way. Now a `[baseline-red]` entry that names the verify command the probe re-ran decides the cap, and every other entry stays a failure on the change, listed as secondary evidence. Attribution is by the command named *inside* the entry rather than by which leg produced it, because a mixed set cannot say what else sat beside it: fast-tier, smoke, skip-ratchet, comment-retention and scope-fence entries are still verdicts on the change and still block. The no-verdict families keep their precedence over all of it — a `[baseline-red]` beside a `[verify-timeout]`, a `[host-resource-exhaustion]` or a build-residue decline still parks `verify-timeout:<step>` / `verify-env:<step>`, because "the bound was too short" and "the host refused to fork" are the actionable diagnosis.

**The probe's cost, and when it does not run.** The pre-develop probe is one run of `.pi/verify-cmd` under the suite tier's own bound, in a throwaway tree the probe removes — off the critical path, and joined rather than duplicated when two cycles register the same key at once — plus a second such run when the first is red (#1826, above). A cycle whose develop gate passes pays the probe nothing extra: the gate consults the registry only on its own failure, and a green base costs one run whether or not anything reads it. Its GREEN verdict is cached for the repo in `.pi/work-state/base-health.json` and keyed by all three of (`baseSha`, the verify command, the tier bound the run got): any one of them differing re-probes, so a moved base, a changed gate or a raised budget can never be answered by a stale pass. A **red** verdict is never cached across cycles — each cycle that would park re-probes first, so one flaky red cannot park cycles it never ran in. A red recorded inside the same cycle is reused only as the comparison's FIRST run: a record that states no confirmed second run (`secondRun: "red"`) is re-confirmed before it may claim the cap (#1826). A cache file that cannot be parsed is re-probed, never read as green. A red verdict recorded earlier in the *same* cycle is reused by the develop gate's post-failure comparison, which is what stops that seam paying for a second full suite run for a verdict the cycle already holds. **`.pi/work-state/base-health.json` is driver-written runtime state, not a file you edit:** if you suspect a stale green is skipping a probe you expected, delete it and the next cycle re-probes.

`unknown` never parks and never suppresses develop: the throwaway tree could not be created, or the base run failed for want of dependencies, says nothing about the base commit, so it is recorded as a note and the cycle proceeds. The same holds for a base run whose only output is the executor's own `Command failed:` echo — the harness spoke, not the gate, and #1765 closed the path where that alone read as a red base and parked a cycle for a base that may have been green. The probe is skipped entirely when the project has no verify command, and by either switch: `PI_ENSEMBLE_DEVELOP_BASELINE_PROBE=0` turns off only the pre-develop probe (the develop gate's post-failure comparison keeps running, so that is the knob that restores the pre-#1765 cost model), and `PI_ENSEMBLE_VERIFY=0` is the gate's own switch and skips the probe with it.

**Fix:** If the finding carries `[baseline-behind-default-branch]`, re-run the cycle on a base that includes the default branch — the base commit itself is not what to fix. Otherwise fix the gate on the mainline (or the host it runs on), then re-run the cycle. Do not inspect the diff first, and do not set `PI_ENSEMBLE_VERIFY=0`.

#### `verify-timeout:<step>`: the gate did not finish

**Symptom:** The cycle parks as `verify-timeout:develop` or `verify-timeout:commit-pr`. The evidence lines start with `[verify-timeout]` and say the verify command *exceeded its <N>-min timeout*, and the handoff says the command TIMED OUT. Since #1509 the bound is per tier, so the number and the variable named tell you **which** gate did not finish — read them, they are the diagnosis:

| The evidence names | The gate that timed out | The knob that governs it |
|---|---|---|
| `PI_ENSEMBLE_VERIFY_SUITE_TIMEOUT_MS` (or `.pi/verify-timeout-ms`) | the project's verify command — in a worktree, the consolidated tree, or the baseline probe | `PI_ENSEMBLE_VERIFY_SUITE_TIMEOUT_MS`, default 30 min |
| `PI_ENSEMBLE_VERIFY_FAST_TIMEOUT_MS` (or `.pi/verify-cmd-fast-timeout-ms`) | the fast tier — `.pi/verify-cmd-fast`, typecheck plus lint | `PI_ENSEMBLE_VERIFY_FAST_TIMEOUT_MS`, default 10 min |
| `PI_ENSEMBLE_VERIFY_SMOKE_TIMEOUT_MS` (or `.pi/smoke-cmd-timeout-ms`) | the product-smoke gate — `.pi/smoke-cmd` | `PI_ENSEMBLE_VERIFY_SMOKE_TIMEOUT_MS`, default 10 min |
| `PI_ENSEMBLE_INTEGRATION_VERIFY_TIMEOUT_MS` | the consolidated verify at commit-pr | `PI_ENSEMBLE_INTEGRATION_VERIFY_TIMEOUT_MS`, default 15 min |
| `PI_ENSEMBLE_VERIFY_TIMEOUT_MS` | a project with one knob and nothing declared in `.pi/` — the shared fallback | `PI_ENSEMBLE_VERIFY_TIMEOUT_MS`, default 10 min |

Each failure string renders its bound through the same shared minutes/seconds formatting as every other timeout, so a non-minute-aligned value prints seconds rather than `0-min`, and it names the variable and `.pi/` file that actually decided that number — the one you would edit. When the tiers have separate bounds (the normal shape since #1509) a consolidated run's own string says so explicitly, because otherwise "verify command exceeded its 30-min timeout" would mislead an operator into widening a knob that belongs to a different tier.

**What hung is in the handoff.** Since #1427 a killed run also writes a **gate hang report** (`<repoRoot>/tmp/issue-<N>/gate-hang-<ISO>.log`, owner-only) and the handoff's timeout block leads with `What hung: <path>`. The report names the test the runner itself had flagged (cargo/libtest, Go and bun all print one), the gate's process tree taken *before* the kill — including the grandchildren that outlived their parent, which is how a test's own `git pull` leaves a `git remote-https` holding a worktree — and the last lines the run printed. Read that file before suspecting the diff. Where the runner printed no slow-test line, the report says so and the process tree is the only name the driver could establish; where the executor reported no gate pid (a test fake, a rethrown fast-tier error), it declines to walk anything rather than blame an unrelated process. The report is an addition to the failure: it never turns one into a pass, and a failure that was not killed writes none.

**Cause:** The verify command was killed at its bound, so it reached no verdict about the code. The usual cause is contention: several workstreams, or several cycles, running full suites on the same host at once. A second cause the report exists to reveal is a genuinely stuck gate — a test waiting on a lock, a network call with no timeout, or a subprocess that never exits — where more time changes nothing. The report's elapsed-time column is how you tell them apart: everything young and CPU-busy is contention; one process at `01:15:02` holding a lock is a hang.

This cap is distinct from `verify-failed:<step>`, which means the gate judged the change. It fires only when every failure is a timeout. One real failure next to a timeout still parks as `verify-failed:<step>`, because that failure is a verdict.

**Handoff criteria — what the handoff must state for you to act on it (#1509/#1041).** A timeout handoff is actionable when it names, all four:

1. the **cap** (`verify-timeout:develop` / `:commit-pr`) and the **step**;
2. the **command** that did not finish, with the tier it is (worktree / consolidated / baseline probe / fast tier / smoke gate);
3. the **bound that applied**, as a formatted duration, and **the variable and `.pi/` file that decided it** — not a fixed 10-minute string;
4. where relevant, the **baseline probe's own outcome** — a timeout at the cycle's base commit too means the gate does not fit the bound on this host, and the fix is the budget, not the diff.

If the handoff names a bound but not the knob, that is a documentation gap worth reporting: the whole point of the per-tier split is that the operator edits one number and knows which gate it moves.

**Fix:** Give the gate more time or more of the host, then re-run the cycle:

- Raise the knob the evidence named (see the table above). For the offline-suite tier specifically, prefer a project-level declaration — a `.pi/verify-timeout-ms` holding the milliseconds this repo's suite actually needs (#1041) — so the budget travels with the project instead of living in each operator's shell. Precedence is env → `.pi/` file → documented default, and a value that is not a positive integer is ignored with a trace rather than taken as `0` (a zero timeout means *no bound* to the executor).
- Reduce concurrency: fewer workstreams (`PI_ENSEMBLE_MAX_WORKSTREAMS`), fewer cycles at once (`PI_ENSEMBLE_PARALLEL_GROUPS`), or nothing else heavy on the host.
- Add a `.pi/verify-cmd-fast` (see "Verify command discovery" below). Developers then stop running the full suite in parallel, and a type error fails in seconds instead of after the whole suite.

Do not set `PI_ENSEMBLE_VERIFY=0` for this. The gate did not reject the change; it did not finish.

#### `[verify-output-overflow]`: the gate was too chatty to judge

**Symptom:** the cycle parks as `verify-env:develop` and an evidence line starts with `[verify-output-overflow]`, naming the command, the stream (`stdout` or `stderr`) and the byte bound. The handoff says the run reached no verdict — and, unlike a timeout, there is no gate hang report and no clock to raise.

**What happened:** the gate's output passed the bound the executor quotes, so the middle of the run was dropped and only its head and its tail were kept. The run itself is not in trouble: a chatty gate is read to its end and judged on its own exit code, so an exit 0 passes the gate with its output truncated, and an exit 1 fails it with the failing lines — which live in the tail — quoted. What the bound decides is how much is quoted, never whether the run is judged. When the truncated copy says nothing decidable (no test row, no file:line), the gate reports the overflow rather than inventing a verdict, and the cap is `verify-env`, because the actionable diagnosis is the output bound and not the code.

**The shape that does NOT park — read this before believing the symptom above.** A run that was drained to its own exit always reaches a verdict, and a verdict is never a `verify-env` park. A green drained run passes the gate; a red drained run caps `verify-failed:<step>` and spends the corrective round like any other red, with one extra line at the top of its evidence: `[output-elided] \`<command>\`: N character(s) of the gate's output were omitted between the head and the tail — the run was read to its end and judged on its own exit code`. Only a run the executor **killed** at the bound — which is the shape a caller that did not opt into draining gets — carries `[verify-output-overflow]` and parks `verify-env`. The two markers are different strings on purpose, and the distinction is what the operator reads: `[output-elided]` means *go look at the quoted tail*, `[verify-output-overflow]` means *the gate could not read the run at all*. A project's own output that merely prints either bracket changes nothing: the router matches the routing label **and** the sentence beside it, and the in-stream notice is spelled `[output elided]` (with a space) so gate output can never carry the marker the cap keys on.

**Cause:** the project's verify command is verbose: a build that echoes every command, a test runner in its loudest mode, dependency-resolver logging, or a suite that dumps the whole diff of a snapshot mismatch. It is a property of the command, not of the change, and the same command is as likely to be green as red.

**Fix:** make the gate quieter — that is the whole fix, and it is the difference between the driver reading the run and reading a window of it:

- Pass the runner's quiet flag in `.pi/verify-cmd` (`--silent`, `--quiet`, `--reporter=dot`, `-q`, depending on the runner) so per-test noise stops reaching the driver.
- Send build or resolver chatter to stderr-to-null at the command level if it is not evidence anyone reads.
- If the run genuinely must print that much, the retained window is the head plus the tail of the output; the line count is in the evidence line, so you can see how much was dropped and decide whether the command's shape is right.

Raising a time bound does nothing here, and the evidence deliberately names no time knob: the run finished. Do not set `PI_ENSEMBLE_VERIFY=0` either — the gate declined to read the run, it did not reject the change.

One real failure beside an overflow entry keeps the cap `verify-failed:<step>`: that failure is a verdict, and the corrective round it earns is the point of the gate.

#### A green typecheck meant nothing: `toolchain-unsound`

**Symptom:** The cycle parks as `toolchain-unsound`, not `verify-failed:<step>`. The evidence starts with `[toolchain-unsound]` and says the pinned type-checker *accepted a file with a known type error*. Nothing about the diff is implicated.

**What happened:** Before any tier is trusted as GREEN, the driver runs the pinned compiler (`node node_modules/typescript/bin/tsc`) — the same one, from the same cwd — on a file holding one known type error, `const x: number = "no";`, written under `os.tmpdir()` (never inside the repository). The compiler must exit non-zero **and** print `TS2322`. A compiler that accepts that file has judged nothing, and every green it printed is void. The cap is separate from `verify-failed:<step>` for that reason: the code was never judged. It is raised at the develop verify gate (`verifyCapFor` → `appendDevelopVerifyFailure`), at the ci tier (the ci step raises `toolchain-unsound` as the event-log tail, and `nextStep` parks a `verify-full-status: failure` whose evidence carries the marker), and — for the cap checkpoint — recorded as "could not run" rather than a pass. No corrective developer round is spent on it: the compiler that would judge the repair is the broken thing.

**What the canary does NOT judge:** a compiler that is not there at all. If the pinned entry file is absent under that cwd (an uninstalled `node_modules`), the canary judges nothing, the tier runs, and the tier's own command is the thing that reports the missing dependency — a missing binary is not a stub substituted for one, and parking it with "reinstall the compiler" advice would be the tier's own message wearing the canary's words.

**The incident this closes (#1879):** a read-only reviewer child (a `/plan` gap-gate reviewer, cwd = the main checkout, bash unfenced by design) overwrote the shared `extension/node_modules/typescript/bin/tsc` and `lib/tsc.js` with a `sleep 9.5; exit 0` stub. Every worktree links that same tree, so every local typecheck and `bun run check` exited 0 on any tree for about eleven minutes. GitHub CI was unaffected because it installs fresh.

**Fix:** Reinstall the dependencies, then restart the cycle:

```bash
bun install --frozen-lockfile --force
```

Run it in the package directory (for this repo, `extension/`). The canary's result is cached per process under the compiler file's realpath, mtime and size, so a reinstall changes the key and the check runs again — you do not have to restart anything but the cycle.

The check guards the develop verify gate (per-worktree and consolidated), the ci tier's `.pi/verify-cmd-full`, and the cap checkpoint's typecheck. A verify command that does not contain the pinned spelling is not canaried — that is a rule about the driver's own convention, not a general compiler auditor, and it keeps the check from becoming an outage generator for projects that spell their typecheck otherwise. A command whose compiler is simply **not there** (an uninstalled `node_modules`) is not canaried either: the canary judges nothing, the tier runs, and the tier's own command is what reports the missing dependency. `PI_ENSEMBLE_TOOLCHAIN_CANARY=0` turns it off; every guarded tier then records `compiler integrity not checked` in its notes rather than going silent, which is the only honest state for a gate whose positive control was never run. `0`, `false`, `off` and `no` all disable it (trimmed, case-insensitive), the same vocabulary the driver's other hatches accept; a value none of those is leaves the check **on**.

**The other half: a read-only role can no longer write into a dependency tree.** The whole-tree write fence does not cover a reviewer — the driver fences develop and lens-fix dispatches only, so a reviewer child has no `PI_ENSEMBLE_WRITE_ROOT` and the fence is inert for it. `write-fence-deps.ts` closes that with a narrower rule: for the three roles whose write/edit/multiedit tools are structurally excluded (`explore`, `adversarial-developer`, `code-review-specialist`), a bash command whose write target RESOLVES inside a shared dependency tree (`node_modules`, `vendor`, `.venv`, at the root or one package directory down) is refused. It is judged on the resolved path, so `<worktree>/node_modules/pkg/x.js` — which the OS resolves into the main checkout through the provisioned link — is caught in both spellings, and so is the file named directly in the main checkout. Reads are untouched: `cat`, `ls`, and running the compiler itself all run. A developer is untouched by this rule, because installing dependencies is what provisioning exists for. There is no separate escape hatch: a reviewer that needs a package writes it under the scratch dir or reports the need to the PM, and `PI_ENSEMBLE_WRITE_FENCE=0` already turns this hook off for an operator who needs it — for *writes* only. A deletion is outside its reach: the #2200 deletion rule has no hatch, so a reviewer's `rm` outside its own roots stays refused whatever this variable says, and an operator who needs that deletion runs it from the parent session.

**A reviewer can no longer write outside the tree it was given (#2352).** The dependency rule above is narrow on purpose, and the shapes it does not judge are the ones a probing reviewer actually used: three `/work` cycles in a day ended with an adversarial or lens child that had moved the target project's live state directory into its scratch and copied it back, planted thousands of files in it, and left a name with a leading space plus a symlink — in the operator's real home, because a child inherits `$HOME` and no command-text guard sees a write made by the target's own CLI through `XDG_STATE_HOME`.

Two things were wrong, and the first is the one that makes a guard audit necessary rather than optional: **a spawned child's env carried no `PI_ENSEMBLE_ROLE`**, and every role-scoped child-side rule reads the role from that name — so the dependency rule above, the deletion rule's roots and its `ops` carve-out, the reviewer bash bound and the push ban each reported itself as working while judging nothing. `spawn-child-env.ts` stamps it now (`PI_ENSEMBLE_CHILD_ROLE_ENV=0` restores the old env byte-for-byte, inert guards included — that is the honest off arm). If a role-scoped rule seems not to fire, check the child's env for the name before reading the rule.

The second is the rule those guards could not enforce without: `write-fence-reviewer.ts` registers a third whole-tree rule beside the write fence and the deletion rule, in the mode-independent companion, so a child with no `PI_ENSEMBLE_WRITE_ROOT` is still confined. A write, move, link or delete whose target resolves outside the child's `cwd` and its `PI_ENSEMBLE_CHILD_TMP` blocks that one tool call with both roots named; the child's own scratch stays writable and every read runs, so `git status --porcelain`, a `grep` with a glob and the target's compiler are unaffected. Words the judge cannot resolve are refused only for the verbs the readers name as write positions — the arm exists for a probe that hides its destination, not for a reviewer's search commands. Refusals land in the write fence's own `<scratch>/write-fence-<pid>.jsonl` (or, for an unfenced reviewer, in its per-spawn dir), and they are advisory: no verdict, cap or handoff reads them. A tool that resolves its own store through the passwd entry rather than `$HOME` is outside the hook's reach — that half is covered by the scratch `HOME`/XDG set the spawn gives a confined child, with `VIPUNE_DATABASE_PATH` pinned explicitly because vipune follows neither.

Escape hatches, and what each one does not disarm: `PI_ENSEMBLE_REVIEWER_WRITE_GUARD=0` takes the confinement out for a review that genuinely must reach outside; `PI_ENSEMBLE_REVIEWER_SCRATCH_HOME=0` leaves the child on the inherited home; the #2200 deletion rule and `PI_ENSEMBLE_WRITE_FENCE=0` are unaffected by either, and neither turns the confinement back on.

**What that rule covers, and what it deliberately does not judge (#1879).** It judges exactly the write targets the bash lexer resolves — the tabled writers: `cp`/`mv`/`install`/`ln`/`link`, `sed -i` (and `perl -i`), `tar -C`/extraction, `rm`, `tee`, and output redirections the lexer resolves to a path. It does **not** judge interpreter one-liners (`node -e`, `python -c`, `perl -e`, `ruby -e`), any target it cannot resolve (a heredoc body, an unresolvable expansion or glob), or git's own writes. Those categories are outside Part B on purpose — this is not expanding the write fence, it is one narrow rule over targets the fence already computes. **The compiler canary above is the backstop for exactly those cases**: a clobber that no target list can name still fails the canary before any tier is trusted as GREEN. If you are reading this because a reviewer wrote somewhere Part B did not catch, the fix belongs in the canary (or in the roles' tooling), not in extending the target list.

#### Scope fan-out: the developer changed too many files

**Symptom:** The develop step ends with `verify-failed:develop` even though the developer reported success. The handoff evidence names an out-of-scope path, or says that the workstream changed more files than its plan declared.

**Cause:** The gate compares the changed-file set in each workstream's worktree with the plan's `paths` and `outOfScope` entries. It reads both porcelain changes (including untracked files) and committed changes ahead of the branch-step `baseSha`, so a developer cannot avoid the check by committing locally. An `outOfScope` path is a hard violation: exact paths and descendants of an `outOfScope` directory prefix fail immediately. Otherwise, a workstream with declared paths is allowed up to:

```
max(declared path count × 3, 6)
```

For example, one declared path permits at most six changed files; eleven files in that workstream fails with a scope-fanout message. The factor and minimum are tunable with `PI_ENSEMBLE_SCOPE_FANOUT_FACTOR` and `PI_ENSEMBLE_SCOPE_FANOUT_MIN`. A file below a declared directory path counts as being under that path, so adding a new file in that directory does not create a false alarm. A workstream with an empty `paths` list skips this check and records a note; legacy/default workstreams must not be treated as if they declared one path.

This is a deterministic post-develop check, not an LLM judgment. It catches an over-broad decomposition before adversarial review spends time on the work. A failure uses the existing `verify-failed:develop` cap and records the offending paths and counts in `pipelineState.verifyEvidence`.

**Fix:** Read the evidence in the handoff or `.pi/work-state/<issue>.json`, then inspect the workstream that failed:

```bash
git -C .worktrees/issue-<N>-<workstream> status --porcelain
git -C .worktrees/issue-<N>-<workstream> diff --name-only
git -C .worktrees/issue-<N>-<workstream> diff --name-only <base-sha>..HEAD
```

Remove or move changes that violate the workstream's `outOfScope` fence. If the work is genuinely broader than the plan, split the workstream or revise the plan before restarting `/work <N>`. The gate is enabled by default; for a one-off, reviewed recovery you can restore the pre-gate behavior with `PI_ENSEMBLE_SCOPE_GATE=0`. Disabling it does not make an out-of-scope change safe — it only skips the deterministic check.

When the violation is between two sibling workstreams (one edited a file the other declared), develop merges the two and re-runs once instead of parking. Before #1343 the merged workstream's range started at the owner's tip, so the owner's own commits were missing from the consolidated verify and from the PR: the re-run could fail on a file that was plainly in the merged worktree, or the PR shipped the consumer without the producer. The merged workstream now keeps the owner's original base. If a PR from an older build is missing a sibling's files after a `fence-recovery-started` event, cherry-pick that workstream's commits from its worktree.

**A docs or test file the fence never should have carried (#1250).** In a single-workstream (`N=1`) cycle the planner sometimes writes the project's documentation pages and test files into the one workstream's `outOfScope` on its own initiative — the plan prompt asks for a non-empty fence, and when the issue names nothing to fence, docs and tests are what gets fenced. A developer then follows the project's own rules (every change updates its tests and its documentation page), touches one of them, and the gate parks `verify-failed:develop` with `touched out-of-scope path <file> — declared fence violated (issue-fenced)` long after the develop round began. The plan-time unfence now opens those fences before the plan is accepted: for an `N=1` plan, an `outOfScope` entry whose own shape is documentation (a `.md`/`.mdx`/`.rst`/`.adoc`/`.txt` file, or a `docs`/`doc`/`manual`/`man` directory) or a test (a `test`/`tests`/`__tests__`/`spec`/`smoke-tests` directory, or a `*_test.*`, `*.test.*`, `*.spec.*`, `test_*.*`, `test-*.*` basename) is removed, unless the issue's own prose explicitly forbids that path — the issue's refusal always wins. A broader fence that merely *contains* docs (for example a whole host tree) is kept unchanged, and with two or more workstreams nothing changes, because there a test fence is the sibling cross-declaration contract. Each opening is recorded in the cycle's state file (`.pi/work-state/<issue>.json`) under `pipelineState.planQuality.unfence` — `docsTests` counts them and `notes` carries one `unfenced "<entry>": docs path, N=1` (or `test path, N=1`) per opening. Nothing renders those openings in the handoff; the state file is where to read them. A protected path — `.pi/`, `.github/`, `CODEOWNERS`, `agents.json` — is never opened whatever its spelling, so `docs/agents.json (new)`, `docs/CODEOWNERS (keep)`, `docs/CODEOWNERS/**` and `docs/AGENTS.JSON` all keep their fences, and the shape judgement runs on the develop gate's own normalised fence entry, so `docs`, `docs/`, `docs/*` and `docs/** (new)` are one fence with one verdict. When the cached issue body cannot be read the rule does not run at all (traced): it cannot honour a prohibition it cannot read, and an unreadable body must never widen a scope. To restore the old behaviour for a one-off, set `PI_ENSEMBLE_UNFENCE_DOCS_TESTS=0` — it disables this rule alone; `PI_ENSEMBLE_PLAN_UNFENCE=0` still disables the whole unfence pass.

**commit-pr:**
- Commits exist on the branch: `git rev-list --count origin/<base>..HEAD` > 0.
- The parsed PR number resolves via `gh pr view`. If ops forgot the `pr: <N>` marker, the gate tries `gh pr list --head <branch>` and **adopts** the found number (bonus repair — pre-PR17 a missing marker silently degraded handoff/CI targeting).

On failure the driver emits cap `verify-failed:<step>` (or one of the no-verdict caps above) → handoff, with the per-check evidence in `pipelineState.verifyEvidence` (rendered into the handoff body).

#### Skip-ratchet check (PR277)

The develop gate also counts net additions of **skip-markers** in the diff (`#[ignore]`, `it.skip(`, `describe.skip(`, `test.skip(`, `@Disabled`, `pytest.mark.skip`, `t.Skip(`). A net increase means you're **disabling a test gate** that existed before — the ratchet only moves one direction.

If the diff adds skip-markers, the gate fails with an evidence line naming the count. The filter excludes comments (but NOT Rust attributes like `#[ignore]`) and string literals to avoid false positives in documentation or quoted code. Word-boundary matching prevents false positives like `pytest.mark.skipif` or `@DisabledOnOs` matching their shorter counterparts.

**Known limitations (single-line analysis):** `git diff -U0` yields per-line fragments, so cross-line state cannot be reconstructed:

- **Unterminated strings on a diff line** (e.g. `+"it.skip(` from a multi-line template literal): the rest of the line is parsed as inside a string, so markers after the quote are **not counted** (false negative).
- **Markers on continuation lines inside multi-line strings** (e.g. `  it.skip("x")` as the second line of a template literal): the line looks balanced in isolation, so the marker **is counted** (false positive).
- **Mid-line block comments** (e.g. `+code() /* it.skip("x") */`): the marker IS counted. Only line-leading `/*` and `*` are filtered.

These are documented limits, not bugs — fixing them requires real parser state across diff lines, which is undecidable from `git diff -U0` fragments.

**Why this exists:** vipune's core embedder was broken for ~2.5 months while its test suite stayed green — 22 `#[ignore]` sites kept the real-embedder tests out of the fast suite, and nothing ever executed the product. The ratchet catches skip-marker additions before they accumulate.

**Escape hatch:** `PI_ENSEMBLE_SKIP_RATCHET=0` disables the check (use sparingly).

#### Comment-retention check (#948)

The develop gate also detects **pre-existing comment lines that are deleted** without reappearing (a developer shrinking a file to hit the 500-line cap by stripping comments). For every removed comment line in `git diff <base>...<head> -- extension/src extension/smoke-tests agents-base`, the gate requires the same trimmed text to exist somewhere under those paths at `<head>` — a verbatim move (same or different file) is fine; a genuine deletion is reported **lost**.

**Three buckets:** every removed comment line is **retained** (its text survives at `<head>`), **exempt**, or **lost**.

**Exemption (the one rule):** a removed comment is exempt when the nearest following removed line that is *not* a comment is a **code** line, that code line's trimmed text does not reappear at `<head>`, *and* the hunk adds no comment line — i.e. the comment was deleted together with the code it documented. A comment deleted above code that still exists is never exempt. Multi-line block comments share the block's status.

**Lost comments are evidence, not a failure (#1040).** The develop gate records each lost line as a `comment-retention:` note (file, the line, and any added comment lines in the same hunk as context) and never fails the step. The adversarial reviewer receives the same list in a "Comments removed by this change" section and reports an unjustified loss as an ISSUES finding; every one of the six lenses receives the same section in its context. The quoted lines are diff data, each clipped to 160 characters, and at most 20 are listed. If the check cannot run, the reviewers are told it was not run rather than shown nothing. A check that cannot run (unreadable base, git failure, no base ref for a workstream) reads `comment-retention: NOT CHECKED (<reason>)` in the develop note, the adversarial report and the reviewer prompts. The lost-comment lines are also persisted as plumbing reports, so they reach the handoff even when no reviewer runs. The adversarial loop also appends a `comments: lost=<n> (exempt: <k>)` line (or `comments: NOT CHECKED (<reason>)`) to its report.

**Escape hatch:** `PI_ENSEMBLE_COMMENT_RETENTION=0` disables the check (use sparingly).

#### Product smoke command (PR277)

The develop gate runs an optional **smoke test** configured in `.pi/smoke-cmd` at the repo root. Format mirrors `.pi/verify-cmd`: first non-empty, non-comment line is the command verbatim, executed with the same 10-minute timeout as the verify command (`PI_ENSEMBLE_VERIFY_TIMEOUT_MS`; shared for simplicity).

If the smoke command exits non-zero, the gate fails with a `smoke:`-prefixed failure message carrying the output tail (~1500 chars). If `.pi/smoke-cmd` is absent, the gate notes the omission explicitly (never silent) — per the "never silently downgrade a six-pass review to a five-pass" doctrine.

**Security note:** The smoke command is executed via shell (`/bin/sh` on Unix), which allows pipes, command substitution, and chaining operators. This is intentional flexibility (e.g., `bun run smoke && curl localhost:8080/health`), but it means `.pi/smoke-cmd` is a privileged execution surface. If `.pi/smoke-cmd` is added to your repo (via a supply chain attack or malicious PR), it can execute arbitrary commands as your user. Treat write access to `.pi/smoke-cmd` as equivalent to shell access. The same surface exists for `.pi/verify-cmd` (pre-PR277).

**Why this exists:** A test suite passing in isolation doesn't prove the product works. vipune's failure mode was tests passing while the broken feature never executed; a smoke command forces a basic end-to-end path through the real artifact.

**Escape hatches:** `PI_ENSEMBLE_SMOKE=0` disables the smoke gate; remove `.pi/smoke-cmd` to omit the smoke test from verification.

#### `fork: Resource temporarily unavailable` after a gate timed out

**A timed-out gate no longer leaves its children running.** The driver's verify, smoke and `verify-cmd-full` runs used `child_process.exec`, whose timeout signals the shell alone — the test runner and everything under it kept running, holding pids and the worktree for the rest of the cycle. They now run in their own process group and the whole group gets SIGTERM at the timeout, then SIGKILL 5 s later (`extension/src/exec-tree.ts`). A command that leaves its group on purpose (`setsid`, GNU `timeout` without `--foreground`) is out of reach; the driver no longer waits on it, but it is not killed.

**Killing a tree does not reap it — that needs an init.** If `pi` is PID 1 of its container, every orphaned process is reparented to it and stays a zombie when it exits, because node only waits for children it spawned itself. Measured on `node:22-alpine`: 20 orphans killed under node-as-PID-1 leave 20 zombies; under `docker run --init`, none. Zombies count against the cgroup's `pids.max`, so the symptom is `pids.current` at the limit with a near-zero load average, and every later command failing to fork. The published image now does this itself: its ENTRYPOINT is `tini`, so `pi` is never PID 1 (check with `cat /proc/1/comm` inside the container — it must say `tini`). tini runs with `-s` (child subreaper), so it still reaps when a host adds `docker run --init`: `/proc/1/comm` then says `docker-init`, and that is fine. An image built before that change, or a launch that overrides `--entrypoint`, needs `docker run --init` (or another reaper as PID 1). The same applies to a gate a child agent's own bash tool timed out: Pi kills that process group itself, and the corpses still need reaping.

**The reviewer is told not to re-run the gate.** In a `/work` cycle the adversarial reviewer's prompt names the project's verify command and says the driver already owns it — run targeted checks only. `adversarial_loop` called directly is unchanged: nothing ran a gate there, so the reviewer is still asked to.

### Verify command discovery

Precedence (PR18 shape):

1. **`.pi/verify-cmd`** at the target repo root — first non-empty, non-comment line is the command verbatim. Use this when the derived command is wrong or you want tests instead of typecheck.
2. **`package.json` `typecheck` script** — an intentional project-level signal; wins even next to a `Cargo.toml`. Runner detected from the lockfile (`bun.lock`/`bun.lockb` → `bun run`, `pnpm-lock.yaml` → `pnpm run`, `yarn.lock` → `yarn`, else `npm run`).
3. **`Cargo.toml`** → `cargo check --quiet`. Beats a bare `package.json` `test` script — a Rust repo with a tooling package.json (docs build, hooks) must not run `npm run test` as its gate. (Pre-PR18 package.json won unconditionally, producing spurious verify-failures on Rust projects.)
4. **`package.json` `test` script** (non-Rust repos only).
5. Nothing found → the gate checks diff/commit/PR evidence only and notes the absence.

The command is capped at 10 minutes (`PI_ENSEMBLE_VERIFY_TIMEOUT_MS` to override).

**Fast tier (optional, #1324).** A `.pi/verify-cmd-fast` holds a cheap check, such as typecheck plus lint, as its first non-empty, non-comment line. The driver runs it before the verify command in every worktree, on the consolidated tree at develop and at commit-pr, and in the baseline probe. If the fast tier fails, the full command is not run; the evidence quotes the fast tier's output and ends with a `[verify-cmd-fast]` line naming it. Both tiers share the one bound. The develop prompt tells each developer to run the fast tier only and leave the full command to the driver. Without the file, nothing changes.

### If the gate keeps failing

- **Verify command fails on code the developer didn't touch** — the project was already broken before the cycle started. Fix the baseline first, or point `.pi/verify-cmd` at a narrower command (e.g., `cargo check -p <crate>`). The driver asks this question itself. Since #1765 the branch step *registers* a base probe — the project's verify command, once, in a throwaway `.worktrees/baseline-verify-branch-<N>` checkout of `baseSha` (removed afterwards) — and returns without awaiting it, so plan and branch proceed while the run happens. The develop gate then consults that probe only when its own verify has already failed, and attributes a red base there as `verify-baseline-red:develop`; if nothing was registered for the cycle's key (a resume in a new process, the switches off), the gate runs the command itself on a clean base checkout (`.worktrees/baseline-verify-<N>-base1`) and never on a passing cycle. Since #1826 a red base takes TWO runs: the first red triggers a second run of the same command on a FRESH checkout (`…-base2`, never the first run's tree), and only a base red on both may claim the cap — a base red once and green once is attributed to the change as a green base is, with the flaky base recorded. Either way the finding leads the handoff with `[baseline-red]` naming the base sha and the assertion, and the cap is `verify-baseline-red:develop` — there is no `:branch` cap any more, because awaiting the probe in the branch step cost a median 711 s per cycle to buy a park on the ~2 % of runs whose base was red (see “`verify-baseline-red:<step>`” above). `verify-failed:develop` when the base fails some other way than the change does. The gate cannot pass, so the cycle still parks, but the change is not what to inspect.
- **`exceeded its <N>-min timeout on the CONSOLIDATED tree`** — the run was killed at the bound, so it says nothing about the code (this used to render as `specific assertion: (no specific assertion could be extracted)`). When every failure is a timeout, the cap is `verify-timeout:develop`; see "`verify-timeout:<step>`: the gate did not finish" above. If the `[baseline-red]` finding reports a timeout at the base commit as well, the gate does not fit the bound on this host: raise the suite tier's budget (`PI_ENSEMBLE_VERIFY_SUITE_TIMEOUT_MS`, or a `.pi/verify-timeout-ms` that ships with the project) or make the gate faster.
- **Verify command too slow / needs services** — put a cheaper command in `.pi/verify-cmd` (typecheck-only is the intent; full test suites belong to CI).
- **False alarm you need to bypass right now** — `PI_ENSEMBLE_VERIFY=0` disables the gate entirely (not recommended as a steady state; it re-opens the phantom-handoff class the gate exists to catch).
- **The park names no failing test although your gate printed one, or it quotes a stage that PASSED** — the driver recognised only this repo's own runner dialect (`FAILED: <file>`, `✗ <assertion>`, tsc/biome) and nothing your gate prints. Since #1762 every reader of verify output asks one table (`extension/src/work-driver-verify-failures.ts`), which also recognises a script's `test.sh: failed checks (1)` block, a `<file>: N failed` tally, TAP `not ok`, pytest `FAILED path::name`, and go `--- FAIL:`. A line that reports success (`36 cases, 0 failed`, `12 passed`, `ok 24 - …`) is never selected as a failure line, and the harness's own wrapper sentence — `verify command \`cmd\` failed in <cwd>: …` — is judged by the gate line behind it, never as the assertion itself.

### Why this exists

Pre-PR17, every quality gate (adversarial, six lenses) was LLM judgment reading diffs and transcripts — nothing driver-side ever *executed* anything until post-PR CI. The #245/#253 silent-merge incidents were exactly this failure class: agents claimed success, the driver trusted the claim. The gate costs zero LLM tokens and catches hollow claims pre-commit instead of after a full adversarial → lens → CI round-trip.

## Mechanized commit-pr — driver-executed consolidation (PR19+)

### What changed

The `commit-pr` step's consolidation + commit + push + PR creation now run as **driver code** (`mechanizedCommitPr` in `work-driver.ts`), not as an LLM ops dispatch. The recipe is the same one the PR14 prompt narrated to ops — per-worktree stage → `git diff --cached` → `git apply --index` at the repo root → templated commit (`Fixes #N` per active issue, `Companion to` per dropped issue) → push → `gh pr create --body-file` — with one improvement: worktree slices are staged before capture, so **untracked new files are included** (`git diff HEAD` alone silently missed them).

### Fallback semantics

Any mechanized-path failure (apply conflict, push rejection, unexpected repo state, clean worktree) emits a `plumb-report` naming the reason and falls back to the LLM ops dispatch — whose behavior is unchanged from PR14. The LLM absorbs environment variance the deterministic recipe can't (auth quirks, odd remotes); the driver handles the 95% enumerable case. Both paths share the same downstream gates (`parsePrNumber`, `verifyConsolidation`, `verifyStepOutcome`), so a bad consolidation is caught identically either way.

If you see repeated fallbacks in the plumb-reports, the reason string says why; the most common legitimate one is a `git apply` conflict between workstreams (overlapping edits) — that's genuinely judgmental and the LLM path is the right tool.

### Escape hatch

There is no way to force the LLM ops dispatch. #393 deleted `PI_ENSEMBLE_MECHANIZE_OPS=0`, because every worst-class incident in this harness's history — #245/#253 silent merges, v0.12.13 shipping 1 of 3 workstreams — was LLM ops improvising exactly the operations mechanization now executes. The LLM path still runs as a **fallback when mechanization fails**, which is recovery from environment variance rather than an opt-out; a plumb-report records every such fallback so you can see it happened.

### A second commit-pr fell back to the ops dispatch on a cherry-pick conflict

**Symptom.** The cycle's first commit-pr opened its PR normally. A later one — the
CI-fix round (`ci-status: failure → develop → adversarial → commit-pr`) or a round after
a lens-fix landed — parks with the plumb-report
"Mechanized commit-pr fell back to the ops dispatch: cherry-pick conflict — the batch was
aborted", and the handoff blames the change rather than the pick. Nothing was pushed and no
replacement PR is opened.

**Cause.** The pick batch asks "is this commit already on the branch?" with two reads: the
SHA is in the branch's history, or the commit's tree equals the branch TIP's tree. The
consolidation writes its own commit, so round 1's commits reach the branch under new SHAs,
and a lens-fix on the tip then puts a different tree there. Both reads miss, the batch
re-picks round 1's commits, their context no longer matches what the branch holds, and git
conflicts. A commit whose PATCH the branch already carries is invisible to both reads, and
recognising it is an open question — see #2030.

**What the driver does today.** The fallback still runs, and its plumb-report now carries
the cause `apply-conflict` for this failure rather than the catch-all `other`, so the
handoff names the pick as the thing that failed instead of blaming the change. A commit that
was never applied is not affected: a refused commit-message publish keeps its own
discriminator (`apply-publish`) and still answers `other`. Expect the round to fall back to
the ops dispatch — that is recovery, not a defect — and check the plumb-report's reason for
which commit the batch could not place.

### A push the forge refused parks instead of falling back (#1439)

**Symptom.** A cycle parks at `commit-pr`, the state file shows cap `push-refused:commit-pr`, and the cap's `evidence` quotes GitHub — `GH013: Repository rule violations`, `GITHUB PUSH PROTECTION`, and `Push the commit again to allow the secret: https://github.com/...` URLs. Before #1439 this shape recorded `verify-failed:commit-pr`, dispatched the LLM ops fallback, and the ops child spent 40 minutes re-deriving the same refusal text before the cycle parked anyway — with a cause verdict blaming the change ("the verify command failed … fix the change"), which is not what happened.

**Why it is not a code failure.** The remote rejected the ref because of its **content**. The commit is consolidated and committed locally; nothing is lost by parking. No ops child can lift a refusal the server issued, so dispatching one only re-reads the same error.

**What to do.** Two real paths, and the handoff names both:

1. **Allow the flagged content** — open each `unblock-secret/…` URL the remote printed and push the commit again. Use this when the flagged strings are genuinely not secrets (a test fixture, a documented token shape).
2. **Rewrite the fixture** so the content no longer trips the rules — e.g. assemble the flagged strings from fragments at runtime — then re-run `/work <issue> --restart`.

A repository rule or branch protection that flagged no secret parks under the same cap with its own cause: `GH013` with the rules it broke (`Cannot force-push to this branch`, `Commits must have verified signatures`, …) and no `GITHUB PUSH PROTECTION`, classic branch protection (`GH006`, `(protected branch hook declined)`), or a server hook (`(pre-receive hook declined)`). There is no URL to open: a repository admin changes the rule or exempts the branch, or the work changes to meet it, then re-run `/work <issue>`.

A refusal because the branch moved (non-fast-forward, `fetch first`, a failed lease) parks under the same cap with a different cause: see the next section.

**Not a refusal.** An SSH/transport failure (`could not read from remote repository`, `connect to host … timed out`) is environment variance and still falls back to ops, exactly as before. The recogniser is `pushRefusalKind` in `work-driver-push-refusal.ts`; a push failure that names none of its markers on a forge-authored line keeps its old behaviour.

### `push-refused:commit-pr` with `(non-fast-forward)` or `(stale info)`: the branch moved (#2393)

**Symptom.** A cycle parks at `commit-pr` with cap `push-refused:commit-pr`, and the evidence is git's own `! [rejected] <branch> -> <branch> (non-fast-forward)` (or `(fetch first)`, or `(stale info)`), with no `GH013` and no `remote:` lines. Before #2393 the handoff called this push protection and told the person to allow flagged content.

**Cause.** The remote branch is not at the commit the push expected. Either an earlier push of the same cycle published the branch and a later step rebuilt it (commit-pr re-running after a failure past its push), or someone else pushed to the branch.

**Fix.** The driver records the sha of every push it makes of the cycle's branch in `tmp/issue-<n>/pushed.json`. A later push that rebuilds the branch (commit-pr building it from the base, the draft PR of a capped cycle) carries `--force-with-lease=<branch>:<that sha>`, so the cycle's own rewrite lands. A push that only adds commits on top (a second commit-pr round, `--continue-pr`) takes no lease. In `--continue-pr` a moved branch parks as `continue-pr-head-moved`. A branch someone else moved fails the lease (`stale info`) and stays refused; the driver never uses a bare `--force`. The cause is `environment` and the handoff says the branch moved.

**What to do.** A plain re-run is refused the same way: commit-pr rebuilds the branch from the base, so commits merged into the local branch are dropped, and the push leases on the sha in `pushed.json`, which the remote branch no longer holds.

1. Look at the remote branch (`git fetch origin`, then `git log origin/<branch>`) and push any commits you want to keep to another branch.
2. Delete the remote branch (`git push origin --delete <branch>`; this closes a pull request open from it) and `tmp/issue-<n>/pushed.json` in the repository the cycle ran in.
3. Re-run `/work <issue>`. With no remote branch and no record, the push is a plain one and publishes the branch.

### `stale-remote-branch`: an earlier cycle's branch is on the remote

**Symptom.** `/work <issue>` stops at the branch step with cap `stale-remote-branch`, before any develop dispatch. The evidence names the branch, its tip and, when the commit is in the local clone, its author and date: `the remote already has origin/feature/issue-<n>-… at <sha> (<author>, <date>), which this cycle did not push`.

**Cause.** The cycle's branch name is fixed by the issue, so a cycle of an issue that was worked before meets the earlier cycle's branch. Its first push would be refused as non-fast-forward after a whole develop phase. The branch step checks the remote (`git ls-remote --heads origin`) for the cycle's own name, `feature/issue-<n>` and every `feature/issue-<n>-*`. A branch whose tip is the sha this cycle recorded in `tmp/issue-<n>/pushed.json` is its own earlier push, which `--restart` may replace, so it does not stop. pi-rukas cannot tell an abandoned branch of its own from someone else's work, so it neither builds on it nor deletes it. A branch with an open PR stops on `existing-pr-detected` first, and `--continue-pr` continues that PR instead. An unreadable remote does not stop the cycle: the check fails open, like the PR preflight, and the push stays the backstop. A branch whose tip is already in the cycle's base (a merged branch left on the remote) does not stop the cycle: the first push on top of it is a fast-forward. Before the base is recorded the check reads the clone's `origin/<mainline>`, so a merge the clone has not fetched yet still stops it; `git fetch origin` and re-run.

**Fix.**

1. Look at the branch: `git fetch origin`, then `git log origin/<branch>`.
2. If it is an abandoned earlier attempt, delete it on the remote (`git push origin --delete <branch>`) and re-run `/work <issue>`.
3. If it holds work you want, open or update its PR by hand.

### An `integration-verify-failed` park now names the failing tests (#1064)

**Symptom (pre-fix).** The consolidated gate went red on many tests and the park carried `evidence: null` — the operator saw a cap name with no failing test, no assertion, no log path, while the gate had already extracted all three and dropped them.

**Fix.** Every terminal commit-pr cap now carries the gate's own failure lines (`FAILED: <n> test(s) …`, `✗ <test>`) and the persisted log paths, and `consolidatedFailureMessage` prefers those names over the `(no specific assertion could be extracted)` sentinel when the bounded 800-char window elided the summary. Absence stays honest: with no lines extracted, nothing is invented and the reason text stands as the evidence.

### A park on a project gate quoted a passing stage, and the developer was dispatched blind (#1762, #1770)

**Symptom.** A cycle on a project whose verify command is not this repo's `smoke-tests/lib/verify-loop.sh` parked with a cap that named no failing test, and the evidence line it did carry quoted a stage that had **passed** — a `… 36 cases, 0 failed` tally. The corrective round went to the developer with nothing actionable, so the one round a cycle gets was spent blind.

**Cause.** Four recognisers each hardwired the same two shapes (`FAILED: <x>`, `✗ <x>`, plus the driver's own tsc/biome dialect), and a line was matched on substring — so `0 failed` matched `/fail/` and a gate printing anything outside that dialect matched nothing at all. The evidence window then fell back to the last N characters, which is where a passing tail stage lives.

**Fix — one table, one scan window.** `extension/src/work-driver-verify-failures.ts` is now the only place failure-line shapes are declared, and every verify-evidence reader asks it: the attributed-tail anchor, the classifier's assertion extraction, the cap's named-failure recovery, the cause verdict's evidence lines, and the corrective-round prompt's assertion lines. Three rules the table enforces, all learned from that misquote:

- A line reporting **success** is never a failure line (`0 failed`, `N passed`, `ok 24 - …`, `PASS`), and a passing half of a tally never cancels a failing half — `test.sh: 36 cases, 1 failed` is still a failure.
- A **failure token in a status position**, not a substring: `a.ts: error` classifies, `index.ts: fatal error` is prose. A line that classifies becomes the evidence anchor with `attributed: true` and can earn the corrective round, so prose must not.
- The **harness wrapper** (`verify command \`cmd\` failed in <cwd>: …`) is judged by the gate's line behind it, never as the assertion. `work-driver-verify-inner-line.ts` strips the wrapper's residue (separator padding, deps-hint diagnosis) from what a human is shown; classification never sees that stripping.

One scan window (`FAILURE_LINE_SCAN_MAX`, 8 KiB) is applied once, at the classifier entry, so a gate that prints a whole document on one line costs a constant rather than minutes (a 1 MB line measured 249 s before, 15 ms after).

**The ci tier's evidence tail (#1770).** The full-verify tier read 8 MiB per stream and stored the **head** of the combined output into the `verify-full-status` event's `evidenceTail` — so a suite that streamed build noise and then failed kept the noise and threw the failure away, and a gate that reports on **stdout** recorded nothing but `Command failed: <cmd>`. The tier now concatenates `stdout`/`stderr` like every other verify tier, redacts secrets across the **whole** stream, then keeps the **tail**, bounded at 4 000 code points (`VERIFY_FULL_OUTPUT_MAX`). Redaction happens before the cut, so a credential is never clipped into an unrecognisable fragment on its way to the state file and the forge comment.

**The payload-bearing marker, and the consolidated tally (#1762 round 5).** The marker veto used to be a blanket `/^FAILED:/`, so the line that actually named the defect — a **payload-bearing marker**, `FAILED: test/a_test.sh: a first run writes the settings: expected '0', got '1'` — was refused by the same predicate that refuses a bare filename, and a worktree whose gate printed only that line parked blind: `assertionLines()` came back empty and the one corrective round was declined. The table now has a `failed-marker-payload` shape (`namesTest: true`) for `FAILED: <path>: <detail>` where the **assertion token sits in the detail**, after the first `: ` past the path — so a filename that happens to read like a token (`FAILED: 2 test(s) — error.ts, got.ts`, whose detail is a name list) never promotes a line, and the count-summary form is never this shape. Every veto site asks "the table says this is the **bare** marker" instead of "it starts with `FAILED:`", and the payload shape is exempt from the success veto the way the `✗` mark is, so a failing marker printed with the counts it compared (`expected 0 failures, got 3`) survives. On the **consolidated** route a script's tally block now also gets a **tally harvest**: `test.sh: failed checks (2)` followed by its names indented one level deeper joins into ONE evidence line (`test.sh: failed checks (2), not run (0): lint, test/b_test.sh`) that costs one slot of the corrective round and is cut at the usual line bound. The harvest reads raw indentation, stops at the first line that is not a bare name (`ok …`, `pack_release_test.sh   21.4s`), and is consolidated-only — a per-worktree record's text is the harness's one-line wrapper, in which that indentation cannot exist, so the per-worktree path never produces a joined tally line.

**What it does not change.** An unattributable stream still reports absence — `NO_SPECIFIC_ASSERTION` stands, and the corrective round is not earned on a wrapper sentence. Widening the shape set never moved an anchor that was already sound: a stream holding a plain `FAILED:` marker still anchors there.

## Invariant-removal guard memories (#280 C)

### What it does

When the widening scan (invariant-scan.ts) fires during lens-review, the driver writes ONE vipune guard memory per (file, symbol) for each type-widening finding. The guard memory reads:

```
[invariant-removal] <basename>: constraint <before> → <after> removed in issue #N; verify what now guarantees the old invariant before writing code that exploits the widened type.
```

The memory is typed `guard`, stored as `candidate` (invisible to default reads), and a plumb-report is emitted so the handoff renderers can name the structural decision.

### Why it exists

When a compiler-enforced invariant dies (e.g. `T` → `Option<T>`, removed `readonly`, widened to `any`), the fact that it was load-bearing vanishes with it. The memory substrate (vipune) now records what invariant died so future cycles know what to verify before writing code that exploits the widened type.

### What it looks like in the log

- `widening-scan` event carrying the raw findings
- `memory-write` event per finding (outcome: written / error)
- `plumb-report` event per successful write

### Escape hatches

- `PI_ENSEMBLE_INVARIANT_MEMORY=0` — restores today's behaviour (no guard writes)
- `PI_ENSEMBLE_WIDENING_SCAN=0` — disables the widening scan entirely, which also prevents guard writes

### Troubleshooting

- **No guard memories written** — check that `PI_ENSEMBLE_INVARIANT_MEMORY` is not set to `0`, and that the widening scan found findings (check the `widening-scan` event). If vipune is not installed, `defaultVipuneWrite` returns empty silently — the guard write is additive value, not structural.
- **Duplicate guard memories across cycles** — dedup is per-cycle, not cross-cycle. If the same widening fires across multiple cycles, each writes its own guard. A future improvement could add cross-cycle dedup.

## The plan-to-spec gate halted the cycle (`plan-spec-mismatch`)

### Symptom

A `/work` cycle stops at `plan` — no branch, no worktree, no PR — and the handoff names the cap `plan-spec-mismatch`. The state file's last events are the plan `dispatch-completed` followed by a `cap-hit` with `cap: "plan-spec-mismatch"` and `nextStep: "handoff"`, and `pipelineState.planQuality.reason` is `"plan-spec-mismatch"`.

### What the gate judged

`planSpecMismatchReason` (work-driver-plan-spec-coverage.ts) is a pure function of the plan reply's raw text, the parsed workstreams, and the resolved spec. It rejects two shapes: a reply carrying more than one `## Workstreams` section (the driver reads the first, and #818 shipped three blocks of which the first was fabricated), and a plan that declares none of the paths of at least one *measurable* spec deliverable. A deliverable whose `paths:` slot is empty, prose, or a filler word (`n/a`, `tbd`, `none`) is not measurable and rejects nothing — the gate has nothing to say about a spec that names no files.

A single-workstream plan that only omitted spec deliverable paths is repaired, not parked: the driver appends each omitted plain path to the sole workstream's `paths` and records `driver added spec deliverable paths the plan omitted: …` as a spec assumption in the PR body. The repair stands down (the gate runs unchanged) when the plan was killed, when any call was refused or unreadable, when there is no normalised spec, or when the sole workstream covers no measurable spec deliverable path (a wholly unrelated plan still parks). It refuses to add a path that is protected (including case variants such as `.GitHub/…` or `.PI/…`, granted or not), fenced in the workstream's `outOfScope`, a deferred protected path, an either/or slot, or a template or glob. N>1 is never repaired.

### Fix

Read the cap's `evidence` in the handoff first: it names the uncovered deliverables (or the block count). Then either revise the issue body when the spec's deliverable paths are stale (files renamed, or the work already landed on main — a spec pointing at files that no longer exist rejects every honest plan), or re-run `/work <issue> --restart` and let the gate re-judge a fresh plan. Nothing was written, so a restart costs only the one planning dispatch it already spent.

### If the gate itself is wrong

Only when the deliverables genuinely name files this issue is about but the planner had no way to reach them: set `PI_ENSEMBLE_PLAN_QUALITY=0` in the **pi process's** environment (restart pi with it, or export it in the shell pi was started from) and re-run. `/work` is a Pi slash command, so a shell env prefix pasted in front of it is literal text and the command does not resolve. The variable disables BOTH plan-step gates — the shape gate and this one — so fix the spec afterwards: the next cycle hits the same wall.

### Related

- A corrective plan killed by one of the driver's own caps is NOT judged by this gate: a killed child produced no plan, and capping on that silence would be the driver inventing a finding about a kill it caused. Those route as a `dispatch-failed` carrying the structured cause and cap as `plan-timeout` / `loop-detected` / `token-budget` / `step-failed:plan` instead ([#819](https://github.com/trail-openers/pi-rukas/issues/819)).

## /plan pipeline latency and timeouts

### What changed

The `/plan` driver (`start_plan_driver`) used to serialize four dispatch barriers per ticket: mechanical inventory (three serial awaits) → duplicate-risk explore → angle fan-out → 1–2 gap-gate rounds — the structural origin of the 20–30-minute-per-ticket experience (see `outputs/spec-driven-plan-driver-gap.md` §4). Now:

- The duplicate-risk check and the investigation angles dispatch as **one parallel barrier** (`plan-investigate.ts`); the HIGH-risk hard stop applies after the barrier and still refuses to file.
- Every plan child is bounded at **30 minutes** (`PLAN_DISPATCH_TIMEOUT_MS`) instead of the 2-hour spawn backstop, and runs with `cwd` pinned to the repo root. (Initially 8 minutes; raised 2026-09-09 after a live fixture run killed two heavy investigation angles at exactly 8m00s under concurrent load — killing a child loses its whole context, and the operator's historical floor for agent runs is 30 min.)
- The tool result ends with a `=== TIMINGS ===` line (per-phase wall clock: inventory / investigate / gap-gate / filing / total).

### The call returns a notice, not a result (#1044)

`start_plan_driver` and `start_research_driver` run the pipeline in a background job. The tool returns within milliseconds with a launch notice carrying a `jobId` and **no verdict at all** — that is the contract, not a failure. The rendered result arrives later as a user message beginning `[ensemble:async]`, naming the same `jobId`.

Symptoms people hit, and what they actually mean:

- **"It returned 'started' and nothing happened."** Correct so far — check whether the steer arrived. The run takes minutes; the harness says so in the notice. Re-calling the tool to "check progress" starts a SECOND run (a second set of child tokens, a second ticket) and is the wrong move; `dispatch_status` is the one-shot look (metadata only, and it says so), or wait for the steer.
- **"I killed it and got no reply."** A killed run is still owed its report: the steer says `PLAN CANCELLED` / `RESEARCH CANCELLED` and names who killed it (`dispatch_kill` vs a session teardown). A killed run never files and never reports a verdict it did not earn.
- **"A dry run returned, so I have a digest."** No — the dry run's `reviewedDigest` is on its **report**, not on the launch notice. A confirm that echoes a digest it never received, or echoes one from a different run, is refused. Wait for the dry run's steer, then confirm with the digest it carried.
- **"Too many jobs running."** With 50 jobs live the tools refuse with `started: false, error: "jobs-saturated"` and no `jobId`. Nothing launched, so nothing is owed a steer; finish or kill an existing job and re-call.

### A plan child hit the 30-minute bound

The dispatch is killed and routed through paths that already existed: an angle fails closed (`ok=false`; if ALL angles fail, the pipeline halts with `skipped-all-angles-failed` and files nothing), a timed-out duplicate-risk child yields no risk verdict (traced, pipeline proceeds), and a timed-out gap-gate reviewer routes `gate-unavailable` (spec NOT filed — no reviewer saw it; re-run `start_plan_driver`). A child that repeatedly times out usually means a hung tool call or a suspended host (see "The machine went to sleep" above) — check the per-phase timings line to see which phase ate the budget.

### "Not filed (by policy): the descriptor is under the word floor…" (needs-clarification)

The deterministic pre-triage (`plan-precheck.ts`) fired: the descriptor is below the word floor AND names no code identifier AND no `context` param was supplied — the strongest under-specification signal, and the defect class the research base ranks first among spec defects. Nothing was dispatched; the result lists targeted questions. Answer them by re-running `start_plan_driver` with a fuller descriptor or a `context` param. Any ONE of the three signals (enough words, a file/symbol name, a context param) passes the check, so a legitimately terse descriptor that names code is never blocked.

### "Not filed (by policy): the drafted body failed deterministic validation" (draft-invalid)

`plan-validate.ts` halted the draft before the gap gate: bug/feature drafts need a non-fallback Acceptance criteria section (otherwise the issue is not /work-consumable), and an epic needs an actual sub-issue decomposition of sane size. This is the partial-junk case the all-angles-failed guard cannot see (some angle items arrived, but not the load-bearing ones). The halt text names all THREE sources the driver tried, and a real feature draft needs only one of them:

1. **An operator outcome heading with bullets** — `Done when:` or a bare `Acceptance:` followed by `-` bullets (`Acceptance criteria:` is the *directive* heading, not an outcome alias — see the channels section below) ([#1855](https://github.com/trail-openers/pi-rukas/issues/1855)). This is the channel most operators already write: state the outcome in prose and its bullets become the Acceptance criteria verbatim, with the same authority as the directive form (they win over angle criteria, which move under "Suggested additional criteria", and are never clipped or count-capped). A heading with **no bullet under it counts as no outcome at all** — `Done when:` alone, or a prose lead-in like `Done when: the following must hold`, leaves the section unfilled, which is why a heading that "looks present" can still halt.
2. **An `ACCEPTANCE CRITERIA` directive block** — the typed channel (see "Operator directive channels (the trusted path into a spec)" below); operator directives satisfy the check outright.
3. **`acceptance-criterion` items from an angle** — for a feature that is the `test-surface` angle, the sole angle chartered to report criteria ([#1855](https://github.com/trail-openers/pi-rukas/issues/1855)). Re-running re-dispatches the angles, so a run whose angle was killed or returned prose-only can pass on the retry.

If none applies, supply the outcome via the `context` param — a `Done when:` block is the shortest form. A headless plan for an existing issue reads that issue's body as context when started with `--issue <n>`, so an issue whose body already has `## Acceptance criteria` needs nothing more; one started without `--issue` never sees the body. Before #1855 this row named only the directive block, so an operator whose context already said "Done when: …" was told to restate it in a different syntax while the plan halted exit 40.

### "PLAN NOT FILED — THE REVIEWED SPEC CHANGED"

A confirm echoed a dry run's `reviewedDigest`, but the reviewed spec could not be filed verbatim — the reason is in the result (the dry run expired, origin/<default> moved, or no cached dry run was found, e.g. in a fresh clone). The full pipeline re-ran and drafted different bytes, so nothing was filed: the confirmation covered the reviewed spec, not the new one. Show the new spec and confirm with the new `reviewedDigest` — read from the dry run's **delivered report**, which is where it actually arrives since #1044 (a confirm launched off a launch notice's placeholder digests nothing). For long gaps between dry run and confirm, set `PI_ENSEMBLE_PLAN_CACHE_TTL_MS` (`0` = no expiry); for a fresh clone per turn, set `PI_ENSEMBLE_PLAN_CACHE_DIR` to a directory outside the clone; a confirm then files verbatim as long as origin/<default> has not moved since the dry run ([#1224](https://github.com/trail-openers/pi-rukas/issues/1224)).

### Chore/spike tickets skip the adversarial gap gate

By design (no env knob): chore/spike are low-blast-radius and deterministic validation is their gate. The old `PI_ENSEMBLE_PLAN_GAP_GATE` variable is deleted and inert. Bug/feature/epic always run the gate; its round 2 (fires only on CRITICAL) is a scoped verification of the carried resolutions, not a second full review — multi-round full re-review of the same artifact measurably adds false positives (arXiv:2603.16244).

## A headless run reports `crash` in text mode or the supervised child runs nothing (`#1866`)

**Affected:** v0.14.30 through v0.14.40. Fixed in the next release.

**Symptom (A — both modes):** every headless `work` run exits 30 and the host reads:

```
error: crash — the runner process exited 0 without a result
```

with no steps and no per-issue progress, for a run whose state file shows the cycle did
run. Nothing in the output names a child that died.

**Cause:** the runner's entry guard excluded the process whose environment marks it as
the supervised child. That child is the process the supervisor re-spawns to OWN the run,
so it never reached the code that runs a cycle: it exited 0 with an empty stdout, and the
only thing the supervisor could report was its own crash projection. Fixed by dropping
that exclusion — the single-document property is held by the stdout latch and by the
supervise arm's own refusal to re-spawn, not by the guard.

**Symptom (B — without `--json`):** the same `crash` line on a run that was launched in
text mode, whose child HAD printed its summary.

**Cause:** in text mode the runner wrote only the human summary line, and the supervisor
decides "did my child answer" by looking for a parseable result document, not for a
non-empty stdout. A text-mode child therefore never answered and got the supervisor's
`crash`/30 written over results it had already produced. Fixed by having the text-mode
projection carry the same result document the `--json` mode writes, after the summary and
error lines. The supervisor reads that document to decide the child answered, and forwards
to the host the child's non-document lines first and the document line last — so a text-mode
host still sees `pi-rukas-headless: #1863 merged (exit 10)` ahead of the machine line, while
`--json` output stays the document alone and stdout still carries exactly one document.

**What it is not:** a run whose child died by a signal or failed to start is still a
`crash` with its signal, whatever it printed — that contract is unchanged (see the
`#1863` entry above).

**Tests:** `extension/smoke-tests/test-headless-supervised-child.ts` spawns the real CLI
as the supervisor's child and through the real two-tier supervisor, in both modes.

## A headless run exits 30 with no handoff (`#1863`)

### The symptom

A headless `/work` cycle ends with no handoff artifact and no PR, and the host reports:

```
pi-rukas-headless: #1863 not-started (exit 30)
error: crash — the runner process exited 0 without a result
```

The state file exists and shows the cycle was mid-`adversarial`. Nothing in the run's
output says which child died or why. `~/.pi/agent/ensemble-runs/<date>/` shows the
round-review children killed at their run bound, and the driver never advanced past them.

### What was wrong

Four defects between the child boundary and the host, all on the same path:

1. **The kill cause had no classification.** A child killed at its per-child run bound
   reported no `killCause`, so the adversarial loop's classifier fell through to
   `crashed` with `shouldRetry: true` and re-spawned the same review into the same bound
   — a second kill, and no cap-hit either way.
2. **The fan-out wrote ahead too late.** `dispatch-started` was appended after the
   dispatch, so a cycle interrupted mid-fan-out left a state file claiming `running`
   with no in-flight job: indistinguishable from a live cycle, and unresumable.
3. **The exit await had no bound.** `spawn.ts` awaited the child's `exit` event without a
   limit. Every supervision timer on that child — the run bound, the caps, the inactivity
   watchdog — is `unref()`'d, so once the child's own handle was the only thing keeping
   the loop alive, releasing it let Bun drain the event loop and exit **0** with an empty
   stdout. The handle is the child process's libuv handle.
4. **The runner had no result contract.** Nothing guaranteed a document on stdout, so a
   driver that never settled became the supervisor's generic `crash` verdict on a cycle
   that had done real work.

### The fix

- `adversarial-classify.ts` recognises `child-bound` as a self-kill that is **not**
  retried, and `work-driver-adversarial-capkill.ts` turns it into a cap-hit the router can
  act on. A killed round review is an **infra failure, never a rejection** —
  `interpretReview` no longer reads `ok: false` as "the reviewer said no".
- The adversarial fan-out persists `dispatch-started` and `inFlightJobIds` **before**
  dispatching, so an interrupted round is resumable.
- `spawn-exit-await.ts` bounds the `exit` await (15 s grace after the kill, re-signalling
  the tree) so no child can hold a dispatch open indefinitely.
- `headless/ensure-result.ts` gives the runner its contract: exactly one result document
  on every terminating path, and never a silent 0. A driver that never answers is reported
  as `error.code: "driver-wedged"` with each issue projected from its state file.

### What it is not

`driver-wedged` is not a diagnosis — it says nothing answered in time. Read the state file
and the per-child transcripts under `~/.pi/agent/ensemble-runs/` to find which child the
cycle was waiting on. A genuinely dead runner child still reports `crash` with the signal
or exit code it died with; that path is deliberately unchanged, because a child that died
and a child that was still thinking are different facts and the host should see the
difference. The supervisor therefore forwards a printed document only when the child
exited normally — no signal, no spawn error — so a child that printed `merged` with exit
0 and was then killed is still reported as `crash`/30 with its signal, whatever it wrote.

### Bounds

`PI_ENSEMBLE_ADVERSARIAL_BOUND_MS` is the review child's run bound;
`PI_ENSEMBLE_CHILD_BOUND_GRACE_MS` is the grace between the wrap-up steer and the kill
(default 10 min). The runner's own wait on its driver (6 h) has **no operator-facing
surface at all**: no env knob and no CLI flag. It is a reporting backstop, never a way to
end work early, and a caller that could lower it could make a merely slow cycle report
`driver-wedged` — a flag an agent could pass is a flag an agent could pass. Tests reach
the bound through `smoke-tests/lib/headless-wedge-entry.ts`, which composes
`withResultGuarantee`'s `wedgeMs` option itself; no production file learns the knob exists.

## /research — the compiled research spine

### What it is

`/research` runs through `start_research_driver` (`extension/src/research-driver.ts`): memory inventory → one parallel barrier of angle children (each reporting structured claims via the `report_research_claim` companion tool) → deterministic verification → a dated artifact + provenance sidecar → one typed vipune candidate row. PM keeps judgement (tier, angle choice, the conversation after the artifact). Every child is bounded at 30 minutes (shared `PLAN_DISPATCH_TIMEOUT_MS` bound) and pinned to the repo root.

### Where the artifact lands

`<repo>/outputs/research-<slug>.md` plus `research-<slug>.provenance.md`. The driver adds `outputs/` to `.git/info/exclude` (per-clone, same mechanism as the `tmp/` scratch convention) so an untracked artifact can never dirty a later /work cycle's clean-tree check — the project's own `.gitignore` is never edited; committing artifacts is the operator's call. A re-run on the same topic gets a `-2` suffix, never a silent overwrite.

### Verification classes (provenance legend)

- URL sources: `live` / `dead` (confident 404/410-class absence) / `unreachable` (403/429/405 bot-filters, timeouts — the page refusing automation still exists).
- Code sources (`path` or `path#symbol`): `grounded` / `ungrounded` against the pinned commit (`git rev-parse HEAD`, recorded in the artifact header); a check that could not run leaves the claim `unchecked` rather than condemning it.

### "NO RELIABLY VERIFIED FINDINGS" (abstention)

Zero findings survived deterministic verification. The artifact is still written — it records what was checked so the next attempt starts further ahead. This is the honest output, not an error: re-run with sharper `angles` or more `context` rather than lowering the bar.

### "all angles produced zero report_research_claim calls"

The retrieval children returned prose only — usually the research-reporter extension did not load (check `RESEARCH_REPORTER_PATH`) or the model made no tool calls. Nothing was filed or written; re-run `start_research_driver`.

### Deep and adoption tiers

- `deep` = standard retrieval + ONE scoped entailment dispatch: a reviewer opens each cited source and judges per-claim support (`full`/`partial`/`none`/`unreachable`), annotated in the artifact rows. A `none` verdict demotes the finding out of the verified count (annotation never upgrades). If the reviewer dispatch fails, the artifact carries an explicit "Entailment pass unavailable" banner — absent annotations are never presented as clean.
- `adoption` = the OSS decision memo for "should we adopt X": fixed signals/alternatives/integration-fit angles plus ONE synthesis dispatch whose RECOMMENDATION and COMPARISON sections embed verbatim in the memo. A failed synthesis leaves "(synthesis unavailable — decide from the signals…)" — the driver never fabricates a recommendation.

### "NOT FILEABLE AS-IS (duplicate-risk)" — and how to proceed

The duplicate-risk child returned HIGH: an OPEN issue (or closed-but-unlanded work) appears to cover the same scope. The result carries the child's rationale and names the issue. If your ticket deliberately reverses or extends a CLOSED, landed decision, that is NOT a duplicate — re-run `start_plan_driver` with a `context` param acknowledging it (e.g. "this deliberately reverses #103 because …"); the acknowledgment reaches the risk child, which treats a reconciled issue as medium at most. The risk prompt itself distinguishes DUPLICATE (open/unlanded scope → HIGH) from REVERSAL (closed, landed → named reference, never a block). There is deliberately no force flag.

### A plan for an existing issue halted as a duplicate of that same issue (#1856)

**Symptom:** `/plan` (or a headless `plan` turn) for issue #N halts with `duplicate-risk` / exit 10 and the child's own rationale names #N: *"#N (OPEN …) already covers this exact scope verbatim"*. The operator is asked to explain why the issue is a duplicate of itself, and nothing drafts.

**Cause:** a plan started FROM an existing issue has a descriptor that is a near-copy of that issue's title, and the mechanical inventory (`related`) plus the prior-context rows both feed the risk child a verbatim listing of the issue. The child therefore sees its strongest duplicate candidate as the ticket under plan. This was the modal plan failure on an external factory: two of seven sessions, one of them with the self-match above.

**Now:** the caller names the planned issue and the driver stops treating it as a candidate. The issue number arrives from exactly two places: `start_plan_driver`'s `sourceIssue` parameter, and headless `plan --issue <n>` (recorded on the session, so `--resume` needs no repetition). Nothing else supplies it — the work driver does not pass a workstream's issue, so a `/work` plan runs without a source issue and behaves as it always did. Five deterministic rules, in `plan-duplicate-self.ts` — numbered exactly as the module header numbers them:

1. **The subject is never a candidate.** Issue `N` and its own `N-k` split children are removed from the risk child's inventory and prior-context views, and the prompt says so on one line.
2. **Anything that is not the subject keeps the HIGH.** A HIGH that names one other OPEN issue halts exactly as it did before, and so does a `#X-k` token whose parent is not the planned issue — that is somebody else's decomposition. It halts whatever that issue's state is, **CLOSED included, and whatever prose the child wrote about it**: a reply naming the subject plus a CLOSED issue it called prior art keeps the stop. That is deliberate — prose cannot be judged reliably (see rule 3).
3. **There is deliberately no CLOSED-prior-art exclusion** (#1856 review round 5). Rounds 2–4 tried to decide, from the child's words alone, whether a CLOSED issue it named was landed prior art or unlanded duplicate work: the prior-art word had to sit in the same clause as the token, every mention had to carry one, and no negator token could appear anywhere in the reply. Every round then found a new phrasing that slipped past the matcher — comma clauses, a denial in the next sentence, `"reverses nothing"`, `#00103` padding, `UN-LANDED` and other hyphenated or unlisted negators. **A CLOSED issue named as prior art in the reply therefore keeps the stop, because prose cannot be judged reliably.** The consequence is the fail-closed one: a plan that genuinely reverses landed work halts and the operator re-runs with a `context` acknowledgment (the section above), rather than a real duplicate filing silently because the child phrased its denial well.
4. **Any number the filter cannot account for keeps the HIGH** (#1856 review round 2). The `#N` extractor reads only `#N` / `#N-k` tokens that parse as safe integers, so evidence cited any other way — `GH-12`, `ticket 12`, `bug 12`, `issue-12`, `issue:12`, `issue12`, `pull 12`, `PR 12`, `…/issues/12`, a `#` id past `Number.MAX_SAFE_INTEGER`, or a bare `line 41` — once looked like a self-only HIGH and was downgraded while the same reply halted. Round 1 answered that with a **word list** of reference shapes and it leaked on every spelling the list had not enumerated, so this rule is **structural**: after the tokens the filter positively resolved as excluded, the text is stripped only of the number shapes a rationale legitimately carries (ISO dates, version strings like `v0.14.27`, clock times) and **any digit run that survives keeps the HIGH**. A stray number keeps the stop, never the reverse. The fail-closed rules also read the child's **full reply**, not the 400-char slice the parser keeps for display — an OPEN duplicate named past that cut used to be invisible and the HIGH downgraded.
5. **Anything else stands.** A HIGH naming no issue still halts (nothing to attribute to the subject); an absent `DUPLICATE_RISK:` marker stays the existing proceed-without-verdict path and is **never** recorded as a downgrade — a crashed child must not read as a decision the driver made. A duplicate-risk reply that failed or errored mid-stream yields **no** verdict at all, gated the same way an angle child's failure is.

**The operator always sees the decision.** The drafted body carries a `## Duplicate check — excluded candidates` section naming each suppressed candidate and the rule that removed it. The section is bounded by its own budget module (`plan-duplicate-disclosure.ts`): at most 10 rows plus an "and N more" line, with the reason and the title each clipped to named constants and the whole section held to half of the post-fit append budget it shares with every other body append (#1856 round 2 measured 4,753 chars of section against a 3,072-char budget for all of them). A plan with no source issue is byte-identical to the old behaviour.

**Not a way to force a duplicate through.** There is still no force flag; a real duplicate of other open work halts exactly as before. Issue state is normalised once, where the post-filter builds its known-issue map (`normaliseIssueState`), so `OPEN`/`CLOSED` are the only values the disclosure records — a state the forge spelled otherwise is `unknown`. Since round 5 no rule decides on a state at all.

### My context prose appeared as Test-surface bullets (directive-block grammar)

Pre-fix (2026-09-10, vipune round 9): the directive parser had no block terminator — after a `TEST SURFACE:` heading, EVERY subsequent line until the next recognized heading became a bullet, so `BEGIN`/`END` fence lines leaked as bullets (with list prefixes stripped) and whole trailing paragraphs were swallowed into the section. The grammar is now explicit: a block ends at the next heading, an **END fence** (`TEST SURFACE END`, or a bare `END`/`- END`/`-----END-----` line; `BEGIN` fences are consumed silently), or a **blank line followed by a non-bullet line** (spaced bullet lists stay open). Contiguous unbulleted lines are still items — put a blank line before trailing prose, or close with END. Demoted lines are not lost: the whole context param independently renders in the Prior-context inventory. Bonus fixes in the same change: a keyword flowing into prose ("Out of scope for this round was…") no longer hijacks the open block, digit-leading items ("42 is the answer") are no longer mangled by the bullet strip, and operator TEST SURFACE items are count-capped at the section cap (text never clipped — D2).

### The spec contradicts my context param (children never saw it)

Pre-fix (2026-09-10, vipune round 9): the prior-context block in every child prompt was head-clipped at 2,000 chars TOTAL — a single-paragraph 4–5k operator context lost everything past the clip, including "Do NOT claim X" constraints and the positive rulings behind them, and the angle children **regenerated** exactly the claims the operator had ruled out (not phrase-echo: a forbidden phrase appeared in a round before it existed anywhere in the session, and the gap gate — which reviews the filed body where operator context renders uncapped — flagged the contradiction rather than emitting it). Now operator `context` entries render into child prompts FIRST and WHOLE under their own 12,000-char cap (`plan-prior-context.ts`); vipune snapshots and issue inventory keep the original 2,000-char cap and truncation marker. If your context exceeds 12k, the marker names the operator channel — and the body-budget halt already makes trimming your call. Practical note: negative constraints work when they arrive; phrasing them positively ("rankings WILL shift and the CHANGELOG documents it") plus the typed directive blocks remains the strongest channel.

### Operator directive channels (the trusted path into a spec)

Children treat everything quoted in a descriptor as untrusted data (prompt-injection defense), so instructions travel through typed `context` blocks instead: `ACCEPTANCE CRITERIA`, `PITFALLS`/`EDGE CASES`, `OUT OF SCOPE`, `TEST SURFACE` (REPLACES the angle-derived section — "exactly: none" stays exactly none), `DECOMPOSITION`/`SUB-ISSUES` (epic constraints), and `NEVER CLAIM` (or `FORBIDDEN`) — verbatim forbidden phrases (see below). "EXACTLY N sub-issues" anywhere in the descriptor or context is threaded into the decomposition angle and asserted by validation (mismatch → draft-invalid). Spikes have no gap gate, so when a context param was supplied, a spike draft still showing scaffold strings in its deliverable or Test-surface section halts as draft-invalid — the deterministic bar is the spike's only bar.

**The outcome channel (`Done when:`) — prose the operator already writes (#1855).** A `Done when:` heading or a bare `Acceptance:` heading with `-` bullets is parsed as an operator OUTCOME block and feeds the **same operator-authority Acceptance-criteria source** as an `ACCEPTANCE CRITERIA` directive block: its bullets win over anything an angle reports (angle criteria move under "Suggested additional criteria"), render **verbatim** — no clipping, no re-wrapping — and are never count-capped on the angle cap, only by the operator ceiling. Bullets de-duplicate among themselves on the normalised key, and they join the operator-line set the conflict and dedupe stages judge investigation items against, so an angle item that contradicts your stated outcome is dropped and disclosed exactly as it is for a directive block. Three details that bite:

- A heading with **no item after it is no outcome at all** — `Done when:` alone, a prose lead-in, or a block holding only `BEGIN`/`END` fence tokens behaves exactly as if the heading were absent, and an empty Acceptance criteria section is never rendered. Put the outcome in bullets.
- `ACCEPTANCE CRITERIA:` (any case, with or without the colon) is the **directive** heading and is unchanged: it never routes to the outcome channel. The outcome headings are `Done when:` (also `DONE WHEN`, `DONE-WHEN`, colon optional) and a bare `ACCEPTANCE`. Both channels pool into one authority list, directive first.
- The `NEVER CLAIM` / `FORBIDDEN` grammar is **unchanged** by this issue. But because an outcome bullet now renders in a *generated* section rather than only in the Prior-context inventory, a phrase you declared forbidden inside a `Done when:` bullet now halts the draft as draft-invalid instead of being exempt. Delete the phrase from the bullet, or from `NEVER CLAIM`.

### A child echoed a forbidden phrase back into a filed spec (NEVER CLAIM)

The `NEVER CLAIM` (or `FORBIDDEN`) typed block in the `context` param declares verbatim phrases the operator has ruled out. Each phrase is one line in the block; the same grammar (heading → block terminator) applies as for every other directive. Three deterministic backstops run in sequence — and none of them reproduces the phrase in the filed body:

1. **Prompt backstop** — the phrases are threaded as a dedicated, uncapped block into every investigation angle prompt, the duplicate-risk prompt, and the gap-gate reviewer prompt. The block is structurally immune to any render cap (the prior-context inventory that renders the operator's ruling verbatim is the one render path that caps; this list is not). This is the one place the phrase text itself appears, and it is a child prompt, not a public artefact.
2. **Post-filter** — between investigation and drafting, any structured item whose normalised text (trim + collapse whitespace + lowercase) contains a forbidden phrase as an exact normalised substring is dropped. Dropped items are disclosed but never quoted: a line in the drafted body (`> NEVER CLAIM filter disclosure — …`) names the **position** of the phrase the item matched ("phrase 2" — the line you count in your own block), the dropped item's kind and the per-angle drop count, and the result details carry the disclosure. It quotes neither the phrase nor the dropped item's text, because the text it drops is exactly the text that must not reach the issue. Paraphrases are NOT matched (measured: loose matching false-positives on the epic's own true invariants and correctly-negated restatements), so the filter is a verbatim-only backstop, not the primary mechanism.
3. **Validation assertion** — `validateDraft` asserts no forbidden phrase appears in any generated section of the drafted body. The `## Prior context inventory` section is excluded (it re-renders the operator context verbatim and would always match by construction). The disclosure block from (2) is appended BEFORE this assertion runs, so it is itself judged by it — which is why it is phrase-free by construction.

Pre-fix (a drop was never fileable): the disclosure line quoted the matched phrase verbatim and then quoted the dropped item's own text, which contains the phrase by construction. The driver appends that blockquote to the drafted body before the scan, so every run whose filter dropped at least one item halted `draft-invalid` — and the halt detail quoted the phrase into the operator-visible FILING STATUS as well. The filter could therefore never keep a phrase out of an issue: dropping the item made the whole spec unfileable. Now the disclosure is positional, and a run with a drop and a phrase-free remainder files.

If a phrase you declared in `NEVER CLAIM` still appears in a filed spec's body outside the Prior context inventory, the `validateDraft` assertion would have halted the run as `draft-invalid` — file a bug if you see it.

### "NOT FILEABLE AS-IS (review-unparseable)" — the gap gate fails closed on an unreadable review

The reviewer's dispatch succeeded but its reply carried no `GAP:` findings and no verdict (or a bare NEEDS_ITERATION with nothing to iterate on), even after one automatic strict-contract retry. Nothing was reviewed, so nothing files — severity describes the spec, parse success describes the review, and the old conflation (`[MEDIUM] no structured gaps parsed → proceed`) let an unreadable review pass by construction under CRITICAL-only blocking. A genuinely clean review is textually distinct: it renders `GAP DISPOSITIONS: (none)` and files. The FILING STATUS detail carries the raw reviewer output head so you can tell parser drift from prompt drift; re-run `start_plan_driver` to retry the gate.

### "NOT FILEABLE AS-IS (body-too-large)" — the spec exceeds the forge's body limit

GitHub caps an issue body at 65,536 characters, and body size scales with *investigation volume*, not feature complexity — a quarter-scope ticket can hit the wall if its angles emit essays. The driver now budgets the render deterministically BEFORE the gap gate: the default render caps each section at 20 items with item text clipped at 400 chars; if that overflows the budget (65,536 minus 4,096 headroom for the residual-disclosure and corrective-round appends), ONE compaction pass re-renders at 10 items / 220 chars. Clipping applies to item TEXT only — an epic's sub-issue checkboxes keep their `- [ ] #N —` prefix and `(sub-issue N, from angle)` attribution at every stage (a clipped item ends with `…` mid-text instead of losing its structure). A compacted body carries a visible `> Compacted to fit the forge's 65536-char body limit …` line, the tool result says `COMPACTED`, and the gap gate reviews the compacted body — what it approves is exactly what files. If even compaction cannot fit — typically a very large operator `context` param, which is deliberately never clipped (operator authority) — the run halts as `body-too-large` with a per-section character breakdown (e.g. `Prior context inventory: 70000 chars`) so you know what to trim; nothing is dispatched to the gate and nothing files. **The dominant section in that breakdown is the lever, and it is not always the `context` param**: a `Dropped investigation items: 56738 chars` line meant the disclosure of investigation items the operator's lines contradicted had itself become the oversized section (#1383 — it was the one section the budget never clipped or count-capped, so both compaction stages rendered the same 56k and the fitter gave up). That section is now bounded at both stages (`plan-dropped-budget.ts`: item text clipped to 200 chars, the whole section to 8,000) and its omission line states how many further items were dropped and where the full list lives — the run's `.pi/work-state/plan-dropped/<slug>-<runId>.json`, under the harness's own untracked-state directory and excluded through `.git/info/exclude` (the same mechanism that keeps `.worktrees/` and `/tmp/` out of `git status`), so a `/plan` never leaves untracked files in a project's tree — so a wide investigation can no longer make a spec unfileable. Remedy: shrink the named section (usually the `context` you passed; for a dominant dropped section, narrow the contradicting lines in your `ACCEPTANCE CRITERIA` / `OUT OF SCOPE` blocks, which are what cause items to be dropped) and re-run `start_plan_driver`. There is deliberately no override flag — the forge would reject the body anyway, after the full spend.

### A "(gate resolution)" bullet in a filed spec — and when a gap stays open instead

When the /plan gap gate finds a CRITICAL and its proposed resolution is a plain declarative addition, the driver writes it into the named section as a bullet prefixed `(gate resolution)` — the marker is provenance, so a gate-authored bullet is never mistakable for an investigator-derived criterion (vipune round 9 mistook one for an AC). When the resolution is an *edit instruction* (contains delete/remove/replace/reword/rewrite/instead — e.g. `delete "reproduce bit-for-bit" … and instead state …`), the driver does NOT splice it: deterministic surgery on arbitrary bullets is fragile, and pasting the instruction beside the bullet it contradicts made round-8/9 specs self-contradict. Those route to the Open Questions section as `status: open; decision owner: operator` — apply the edit yourself (e.g. via `/plan N`) or re-run. Also fixed in the same change: two writebacks into one section used to glue the next `## ` heading onto the last bullet (`…phrasing.## References`) while reporting the write as applied.

### A cycle stuck at `status: "running"` with `currentStep: "merged"` and an `awaiting-human-merge` cap as its last event

Pre-fix (2026-09-09) driver bug: `nextStep()` answered "done" on `currentStep: "merged"` before consulting the trailing cap-hit's routing, so a merge hold never executed its declared handoff — no comment, no label, no notification, and `/work-status` + the queue read the cycle as still running. **Self-healing:** re-run `/work <issue>` on the stuck cycle — resume re-enters the `merged` step, re-judges merge authority, and now actually routes to handoff (or merges, if a grant + green evidence exist). The census that found this (25 of 240 cycles on one host) is in the fix PR; a loop that ends with status still "running" now traces and notifies instead of exiting silently.

### Re-entering a crashed cycle no longer duplicates PRs or handoff comments

Resume re-enters at the STEP, and the mechanized seams are now explicitly idempotent: `commit-pr` checks for an open PR already heading the cycle's exact branch (`findOpenPrForBranch`) and short-circuits with its number instead of resetting the branch and creating a duplicate (fails open on an unreadable `gh` — the push rejection remains the backstop); the handoff writer reuses a previously delivered comment URL from the `handoff-emitted` event instead of posting a second comment (the label re-applies — server-side idempotent). Mechanized driver events carry unique jobIds via `synthesizeDriverCompletion` (the old literal `"mechanized"` made the id useless as a correlation key).

### Accepting a review finding (#1105)

A recorded review finding is suppressed from later rounds only when the operator accepts it. Run it from a terminal, never from an agent:

```bash
bun extension/scripts/review-accept.ts <branch> <row-id> --reason "<at least 20 characters>"
```

The acceptance boundary is layered:

1. The script refuses to run when `PI_ENSEMBLE_ROLE` is set, or when `PI_ENSEMBLE_SUBAGENT_MODE=1` or `PI_ENSEMBLE_TRUST_MODE=1` is in its environment.
2. The acceptance write itself (`acceptFinding` in `extension/src/review-findings-store.ts`) is called by no other `src/` module and registered by no Pi tool, and `src/` imports nothing from `scripts/` — the operator script is the only caller in the tree, and smoke tests assert both. The reason rule and the CRITICAL refusal live with it in the store.
3. `review-accept-guard.ts` is a **path** tripwire (#1764 phase 2): it refuses agent bash whose text names the state root or the findings file's basename, and agent `edit`/`write`/`multiedit` whose target resolves inside the state root. It no longer models shell semantics at all — see the next section.

Layers 1 and 3 are **advisory in trust mode**. They are environment and string checks, so an agent with a shell can still bypass them. They stop an agent that is not trying to bypass them; the operator's terminal is the real boundary.

#### Where the findings store lives (#1764)

**Symptom you may be reading this for:** an agent's ordinary bash — a `grep` whose pattern holds a `$`, a heredoc with a quoted tag — was refused with *"Accepting a review finding is an operator act"*, even though the command had nothing to do with a finding. On one measured host that refusal fired ~6,400 times across 421 of 576 children, because the guard's whole job was to notice a command naming the store's fixed basename **inside the repository**.

**Now:** the store is not in the repository. It resolves through `findingsStateDir` (`extension/src/review-state-path.ts`) to

```
<agentDir>/review-state/<repo-key>/<token>/review-findings.json
```

- `<agentDir>` is `$PI_AGENT_DIR`, else `~/.pi/agent` — the same root as transcripts and models config.
- `<repo-key>` is the first 16 hex chars of sha256 over the **realpath** of the clone's git common dir, so the main checkout and every linked worktree of one clone share one store (the property the old beside-the-ledger layout had).
- `<token>` is 32 hex chars minted once per clone with an exclusive `open`. Two processes that race mint the same directory rather than two: the loser reads what the winner wrote.
- Directories are created 0700 and files 0600, so the store is readable by your own tools and by nobody else's.

**What did not move:** the review **ledger** and its lock still live under the git common dir (`git rev-parse --git-common-dir` + `review-ledger.json`), which is what the #912 merge guard reads. Only the findings file was relocated.

**Migration:** the first resolve for a clone whose `review-findings.json` still sits under the git common dir copies it in, writes a `MIGRATED` marker, then removes the old file — copy before delete, so a migration cannot lose rows. If the state dir already holds rows, the old bytes are set aside beside them as `review-findings.json.pre-migration` instead of being overwritten. To start a clone's memory clean, remove its `review-state/<repo-key>/` directory.

**Fallback:** if the state directory cannot be created (an unwritable `PI_AGENT_DIR`, a git that cannot answer), the store falls back to its **old** location — beside the ledger, under the git common dir — traced, and nothing throws. A store that cannot relocate is still a working store; the trace line says `review-state: cannot create the state dir …`.

**Override:** `PI_ENSEMBLE_REVIEW_LEDGER_FILE` keeps its old meaning for the findings file too — with it set, the findings file stays **beside the override**, in that file's own directory. That is what every offline smoke test isolates on, so a fixture never writes a real store. Note the asymmetry the #1449 misdirection check relies on: the override moves the findings file and the ledger, but `cloneLedgerPathFor` still reports the clone's own ledger under the git common dir.

#### An ordinary git/gh read got blocked by the accept guard (#1125, #1665, #1764)

**Fixed by #1764 phase 2: the guard is now a path tripwire.** Read this section if a
command was refused by a build older than the one carrying #1764; on a current build
nothing here refuses anything, and the refusal you saw should not recur.

Until #1764 the guard decided whether a command "could reach" the store by modelling
the shell: one tokeniser, a heredoc skipper, per-segment gates on expansion and
redirection, repo-location selectors, and eight allowlisted arms. Every rule was a
reason to refuse, and each review round found a shape the parser read differently from
bash. Measured on one host, 2026-10-21/22: **~6,400 refusals across 421 of 576
children** — a `grep` whose pattern held a `$`, a heredoc with a quoted tag (`<<'EOF'`),
a `gh issue edit --title "…review-accept guard"`, and every refusal printed the same
unrelated remedy about running the accept CLI. #1767 attempted to narrow the parser;
five review rounds each produced a new under-refusal, and that branch was parked.

**What the guard refuses now** (`extension/src/review-accept-guard.ts`, one rule per
branch, ~260 lines with its documentation):

- **bash** — the command's raw text contains the **state root** or the **store's
  basename**. The root is matched in each spelling a command can carry it in (`~/.pi/agent/review-state`,
  `$HOME/.pi/agent/review-state`, `${HOME}/…`, `$PI_AGENT_DIR/review-state`, and the
  resolved absolute root), and after `VAR=…` / `export VAR=…` assignments from earlier in
  the same command are substituted, so `F=$HOME/.pi/agent/review-state/…; cat $F` is caught
  by the text it actually spells. Backslash spellings are erased first, since the shell
  strips them before the program reads the word — which also catches a name split across a
  line continuation. That is the whole bash rule: **no arms, no segments, no heredoc
  semantics, no read-tool lists, no allowlist.**
- **edit / write / multiedit** — the `path` resolves inside the state root, or its basename
  is the store file. A source file is never a target: `extension/src/review-findings-store.ts`
  and every `review-accept-*.ts` module are ordinary code, and an agent edits them routinely.

A command that names **any file whose basename is the store file name (`review-findings.json`) is
refused even when it sits outside the state root** — a copy in `/tmp`, a fixture under
`smoke-tests/`, a backup beside the ledger. That is by design: the basename is what makes the
data file the data file, and a tripwire that only knew the root would let the name be written
down somewhere harmless first. Rename such a file (any other basename passes) rather than
working around the refusal.

**What it no longer refuses**, each of which used to be a refusal and is now asserted
allowed in `test-review-state-guard.ts`: a quoted heredoc (`python3 - <<'PY'`), `echo "$HOME"`,
`grep -n 'a$' src/x.ts`, `printf "count: %s\n" "$n"`, `cd extension && echo $PWD`, a prose
`gh issue edit --title "the review-accept guard"`, `git -C <worktree>` in any spelling, a
`git -c` config override, and the operator CLI's own path (the CLI refuses an agent context
itself — refusing its *name* here would refuse the prose that discusses it).

**Why it is a tripwire, not a security boundary.** Agents run as the same user as the
store's owner, so a name assembled from expansions, read out of a file, or built at
runtime walks straight past a substring test — and no amount of parsing fixes that, which
is what five rounds of #1767 demonstrated. The boundary is the tool-level one: the
acceptance write has no caller in `src/` (asserted by `test-review-accept-layers.ts`) and
`extension/scripts/review-accept.ts` refuses an agent context. This guard's remaining job
is to stop an honest agent that pasted the location into a `cat`, and to tell it where the
acceptance actually happens; the refusal names what matched (the state root, or the store
file name) and the operator remedy. It registers at the same mode-independent site as
before, so children are covered too.

A corrupt `review-findings.json` is never overwritten — wherever it lives, the state dir or (as the fallback) beside the ledger. The reader and the writer both copy it to `review-findings.json.corrupt-<hash>` — the hash is of the bytes that were copied, so a repeat of the same fault names the same file and never duplicates it — and the round then REFUSES: it does not read the corrupt file as "no memory", because a round recorded on no memory would resolve open rows the unreadable file may still hold. The refusal names the copy and the cause and says `repair or remove <file>, or set PI_ENSEMBLE_REVIEW_LEDGER_FILE to a healthy ledger`; the summary carries it as `findings memory unavailable: …`, and every finding is still reported. Fix or remove the file, then re-run the review. A single malformed row is handled the same way on its own (`<file>.corrupt-<hash of the row>`) while the valid rows carry on.

### A CRITICAL that was fixed keeps every later verdict at CRITICAL_ISSUES_FOUND (#1832)

**Symptom:** lens round 1 files a CRITICAL on a line of a file the PR touches; the very next commit removes that code and the adversarial gate confirms the fix. Rounds 2 and 3 still list it under *"Carried from earlier rounds — still open"*, both verdicts are `CRITICAL_ISSUES_FOUND` with no new CRITICAL, the merge guard's round-cap path refuses (it requires no CRITICAL), and the /work cycle parks. Operator acceptance is no way out either: `acceptFinding` refuses every CRITICAL row.

**The rule now:** a line-bearing CRITICAL row retires as `code-gone` when a **complete full review** no longer reports it AND neither its ±2-line window hash nor its cited-line hash occurs anywhere in the head file. Both hashes are checked, so a moved line or a neighbouring edit still carries the row; a re-report refreshes the hashes and the row stays open. A **delta** or an **incomplete** round resolves nothing, and a CRITICAL with no `lineHash` (a row written before the field existed) has no proof its cited line changed and carries — those three carries are deliberate, not oversights.

**How the round becomes a full one:** a delta-only follow-up could never retire such a row, so when the branch holds an open, line-bearing CRITICAL row the automatic delta stands down and the round runs as a full review by itself — the tool and the /work lens step both get this from the one decision in `resolveReviewDiff`, and you never pass `full: true` for it. The `Mode:` line says which case you are in:

```
Mode: full review (forced: an open CRITICAL finding is pending)
Mode: full review (forced: the findings memory could not be read)
```

The second line means a findings file **exists** at the store's location and cannot be read or parsed — an unreadable store is never read as "no findings", so the safe round runs. It names the cause in parentheses (`…could not be read (unparseable JSON (…))`), because the repair differs from the case where there is nothing to repair: **repair or remove the findings file** — that is the whole action; there is no env override to route around it, and setting one would only hide which store was unreadable. The round's own disclosure names the path it could not read; the delta decision's own probe does not print paths at all, and reports only the errno code or the parse fault. A store that **does not exist yet** (no state root, no token, or no findings file at the computed location) answers *absent* and forces **no** round: no store means no rows, and no rows means no CRITICAL for a full review to retire. Rows belonging to the branch that are **all** malformed answer *absent* too, with a line in the trace — a row the schema refuses is not a row, and the recording path does not refuse on that either. The delta decision's probe is **read-only** and shares ONE location computation with the round that records (#1832 round 2): the probe and the round cannot name two stores for one clone, including the corrupt-token case, where both name the same beside-the-ledger file. The probe creates no state dir, mints no token and takes no `.corrupt-*` copy of the file it could not parse; the copy-aside is the round's own record path, which is the path that would overwrite those bytes, and that behaviour is unchanged. An explicit `since` is your instruction and still wins; a branch whose tip is the recorded head stays on the existing carry / no-review outcome, so forcing a full round never turns an unchanged tip into a blocked review. The retired row then appears under *"Resolved since last round"* with its reason and stops appearing under the carried heading, and the round's ledger row records `hasCritical: false`, which is what the merge guard reads.

**Which review each path runs:** the /work lens step already hands the review the whole integrated branch diff it read itself (`runLens` pastes `origin/<mainline>...origin/<branch>` and passes no `base`/`head`/`since`/`full`), so every /work round is a full review by construction and a fixed CRITICAL retires there by the fate rule alone — the forced-full veto governs `dispatch_lens_review`'s automatic delta, the only shape that can otherwise keep a follow-up round from re-reading the whole branch.

**Known limit:** a CRITICAL whose cited line survives because the fix landed ELSEWHERE (the cited line still exists verbatim, elsewhere in the file, or its problem was fixed by a change to a caller) still carries — the lens-side re-verification for that case is a separate follow-up.

### A workstream is told not to touch the files its own issue asks for (#1862)

**Symptom:** a cycle's developer says it cannot make the change because the file is excluded, or develop fails on a scope fan-out listing files under a directory the workstream itself declared. The state file shows the merged workstream carrying an `outOfScope` entry that names those files (`"tests/"`, or the sentence `"Every file under agents/ and tests/ — this workstream documents, it does not implement"`).

**Why it happened:** a workstream's `outOfScope` is free text and it is copied from the plan into the merge untouched, so the sibling half's exclusions land on the survivor. Three shapes survived the fold, each for its own reason: a **path-shaped** entry (`tests/`) was compared against the merged `paths` by raw string equality, so a trailing separator or a `(new)` annotation meant no match; a **prose** entry names a directory and no file, so set membership could not see it at all; and an **array written as one string** (`'["docs/","tests/"]'`) was neither split nor understood, then clipped as long text. The develop gate's #784 self-fence demotion then turned every fence hit on a self-declared file into a warning, which is the right fallback for a plan that was never normalised and the wrong answer for a plan that was.

**The rule now — the FOLD is the one site that opens a fence.** A fold happens when two workstreams merge (the `MAX_WORKSTREAMS` ceiling fold, the plan-time coupling merge, or the develop merge-and-retry), and it unions both halves' `outOfScope`. It then drops an entry that covers the MERGED workstream's OWN declared paths, judged by the one containment predicate the plan-quality gate already uses (`findFenceContradictions`) plus the whole-token rule for prose (`pathTokenIn`). Nothing else removes a plan fence: a self-contradiction a planner wrote on a **single** workstream stays exactly as written, so the `contradictory-fence` plan-quality corrective (#1167) can still see it and steer the planner on it — a fence deleted where that gate could not see it is a fence nobody gets corrected for. Three shapes survived the fold before #1862 and each now goes: a **path-shaped** entry (`tests/`, `tests/**`, `tests/x.ts (new)`) is judged by containment rather than raw string equality; a **prose** entry is read token by token (`Every file under agents/ and tests/ — …`), which is what set membership could not see; and a **JSON array written as one string** (`'["docs/","tests/"]'`) is split into its members by `plan-fence-array.ts` before any clip or comma-split sees it, so the fence means what it says. A leading `new ` (or `added `, optionally preceded by `a`/`an`/`the`) is stripped from a declared path by `declared-path-annotation.ts`, so `new tests/test_x*.py` names the file the diff actually contains.

**What is never dropped:** a **sibling's** fence — the #572 cross-declaration contract. The test is per entry, not per granted path: if ANY path token a prose entry names, or any path an entry covers, belongs to a workstream that is not part of the merge, the whole entry is kept (own paths `src/`, entry `"src/a.ts and src/c.ts"`, a sibling owns `src/c.ts` → the entry is kept). Prose that names no path is kept; a fence naming a **protected** path (`.github/`, `.pi/`, `CODEOWNERS`, `agents.json`) survives whatever else it names, because those are guarded by their own gate; and a path-shaped entry is judged only by `fenceMatches`, never twice. A dropped entry's clip record goes with it — a record describing a vanished entry would hang a ` …[clipped]` marker on nothing.

**What to grep, and what the drop is recorded as:** every removal is an `UnfenceRecord`, and the caller that owns the fold persists it: the plan step's folds count them on `pipelineState.planQuality.unfence.selfFences` and append a note per removal (each kind of note is capped at 10 on its own, so a full issue-named list cannot push the fold's drops out of the record), and the develop merge-and-retry writes each fold's notes the moment that fold happens, so a merge that parks half-way still leaves them in the state file. Each fold also says its own line on the trace channel. All three surfaces are readable without `trace()`, because a fence that was in the plan and is now gone has to be auditable:

```
self-fence dropped: "tests/" covers "tests/test_x.py" (merged workstream)
work-driver: plan fold — self-fence dropped: "tests/" covers "tests/test_x.py" (merged workstream)
work-driver: plan fold — kept self-fence "src/a.ts and src/c.ts": "src/c.ts" is also declared by a sibling workstream
work-driver: <subject> outOfScope bounded — … (kept: N/M)
```

The first line is the persisted note (`UnfenceRecord.note`, which the state file and the develop merge's persisted notes both carry); the second is the same text on the trace channel, prefixed `work-driver: plan fold — `; the third is the trace line a fold emits when the sibling test above SAVED an entry, so the reason a removal did *not* happen is as findable as the removal. Every value on those surfaces — the persisted `UnfenceRecord.entry`, the note beside it and the trace lines — is planner-derived text that goes through `neutraliseFenceEntry` (`plan-fence-render.ts`) and JSON-quoting before it is printed or stored: like the fence entry, the paths and the workstream id are the planner's own text, so a control character or a newline in a fence cannot write its own `WARN work-driver:` log line or colour an operator's terminal. A mixed sentence — one naming a path this workstream does not own, a sibling's file, a protected path, or an undeclared subtree — is **kept whole**: one such token holds the entire entry, because a fence is one instruction and the driver cannot remove half a sentence.

**Deferred, and what it still parks on:** `verifyConsolidation`'s `declaredPathInDiff` compares declared paths to `git diff --name-only` literally, the same defect class, at a HALT step — a cycle whose deliverables are declared as globs or `new `-annotated paths can still park as `commit-pr-incomplete-consolidation`. That is a follow-up; the converge-side matcher is fixed here.

## A GitLab cycle parks at commit-pr: `Unknown flag:` on the pre-fix `mr create`

### The symptom

A `/work` cycle on a GitLab project reaches the commit-pr step and parks with a forge
failure. The trace carries glab's own words:

```
forge pr create: glab mr create … --description-file /tmp/…/mr-body.md … --output json
ERROR Unknown flag: --description-file
```

or `glab printed no merge request URL:` with an empty reply. Nothing was opened, and
re-running the cycle repeats the failure — it is not transient.

### What was wrong

The adapter built the GitLab create by pattern-matching the GitHub one and added flags
`glab mr create` never had all at once: a **positional** source branch, `--description-file`,
and `--output json`. Which of the three glab refuses depends on its version —
`glab mr create --help` on 1.130.0 lists `-d/--description` and `--description-file` and no
`--output`:

| glab | positional source branch | `--description-file` | `--output` |
|---|---|---|---|
| 1.89.0 | refused | refused | refused |
| 1.115.0 and newer | refused | accepted | refused |

So on 1.89.0 the pre-fix command died on the first invented flag, and on 1.115.0+ it still
dies on `--output`: the whole invocation was refused before glab reached the API on every
version. `mr create` takes the source branch as `-s` and the target as `-b`, and it has no
JSON mode at all. (The read subcommands — `mr view`, `mr list` — *do* take `--output json`,
and `mr update` takes `--description-file` too; that asymmetry is what made the invented
flags look plausible.) The adapter uses `-d` rather than `--description-file` because `-d`
is listed by every version in range, so one command shape works on all of them.

### The fix

The create is now issued as **argv** of the flags that subcommand lists —
`glab mr create -s <branch> -t <title> -d <body> [-b <target>] [--draft] -y` — with the body
as a single argv element rather than shell text, and `-y` so a non-TTY stdin cannot leave
glab waiting on a prompt. The new MR's URL is read from the plain-text line glab prints on
success. A blank or `-` body is refused by name before anything is exec'd, because `-d -` on
a create is the flag that would open the editor.

The create runs with the **run's own credentials**: it is a driver exec, not a
helper subagent, so `GITLAB_TOKEN` (or the operator's `glab` login under
`GLAB_CONFIG_DIR`) reaches `glab` unchanged and `GITLAB_HOST` picks the instance.
The credential strip belongs to spawned helper children only; applied to a create
it leaves neither token nor config root, and a **private** project answers 404 —
and `glab auth login` cannot repair that, because the redirected config dir is
not the one holding the login. The only additions to the env are `CI=1` and
`GIT_TERMINAL_PROMPT=0`, which stop a non-interactive exec waiting on a prompt
nobody can answer.

### What to do

Nothing, if your `glab` is current — a build that lists the flags above works. If a cycle
still fails here, run `glab mr create --help` and check the FLAGS section for `-s`, `-t`,
`-d` and `-y`; a build that lacks them is too old to open an MR non-interactively, and
upgrading is the fix. `PI_ENSEMBLE_GLAB_MR_CREATE=0` restores the pre-fix command for
comparison only — it reproduces this failure on every glab version (its `--output` is
refused even where `--description-file` is accepted), it does not resolve it. The flags
themselves are checked against the subcommand's own `--help` by
`extension/smoke-tests/test-glab-flags.ts`, so an invented flag fails the offline suite
rather than a live cycle.

## A GitLab readiness read fails with `unmapped detailed_merge_status`

### The symptom

A `/work` or work-lean cycle on a GitLab project cannot get past the step that asks the forge
whether the MR may merge — most often `ci`, and at the land step the merge evidence gate refuses
with the same words. The trace carries the composition's own complaint:

```
could not read the MR's merge readiness: forge mapping: unmapped detailed_merge_status "mergeable"
```

The MR is ready: GitLab's own page says it can be merged, its pipeline is green, its discussions
are resolved. Nothing about the code is wrong and re-running the cycle repeats the failure, so it
is not transient.

### What was wrong

The GitLab half of the readiness composition (`extension/src/forge-merge.ts`) was written in
GitHub's vocabulary rather than GitLab's: it mapped `can_be_merged`, `succeeding`, `has_conflicts`
and a family of `blocked_by_*` names. None of those is a value GitLab's `detailed_merge_status`
field has ever emitted — the table matched no real reply. Because the composition fails closed on
any value it does not know (a guess about a merge is exactly the class of defect this project
removes), the one value a ready MR answers with — `mergeable` — fell through to the refusal, and a
green MR read as "not mergeable". The same happened for every other documented value, including
the five that mean "the forge is still deciding".

### The fix

The table now carries GitLab's documented enum in full: `mergeable` composes `CLEAN`; `checking`,
`unchecked`, `preparing`, `approvals_syncing` and `ci_still_running` compose `UNKNOWN`, the
retryable verdict; every other documented value composes `DIRTY` and its refusal names the value
that blocked the merge (`not_approved`, `need_rebase`, `requested_changes`, …), which is the
actionable part of the handoff. A value outside the documented set still fails closed and still
names itself — that arm is what catches a GitLab server-side enum addition instead of guessing
past it.

The retry keys on the readiness VALUE now, never on one status word: `ci`'s poll waits on any
`UNKNOWN`, treats `DIRTY` as the verdict it is, and takes a red job row immediately even while the
readiness is still `UNKNOWN` — waiting on the forge there would spend the `ci` budget on a build that is
already red. An expired wait names the value it was waiting on (`… still pending after 30 min: readiness
ci_still_running (…)`) rather than printing an empty reason.

`approvals_left` is an optional cross-check, not a required read field: `glab mr view` (and the same
payload over `glab api /projects/:id/merge_requests/:iid`) does not return it — that number lives on
`/merge_requests/:iid/approvals` — so its absence is skipped, and an MR awaiting approvals reaches the
composition as `detailed_merge_status: not_approved`, which composes `DIRTY`.

### What to do

Nothing, if your build is current — the table is pinned value-by-value against GitLab's documented
enum by `extension/smoke-tests/test-forge-gl-detailed-status.ts`, and `mergeable` composing
`CLEAN` end-to-end through the `ci` step is pinned by `extension/smoke-tests/test-lean-ci-gl.ts`
and its readiness sibling `extension/smoke-tests/lib/lean-ci-gl-readiness.ts`. If you still see this
line, read the value it quotes:
it is a state this table has genuinely never seen, which means GitLab added one. Confirm it
against your instance's own API (`glab api /projects/:id/merge_requests/:iid`, read
`detailed_merge_status`), then file it — the composition must be told what the new value means
before an agent merges on its strength, and inventing a mapping locally would trade a parked cycle
for a wrong merge.

## Every lens failed on a large diff (`#2261`)

### The symptom

A `/work` cycle's six-pass review returns `REVIEW_INCOMPLETE` on a big branch, and the only
number in the output is an exit code:

```
lens: SECURITY — attempt 1/4: exit 1
lens: ARCHITECTURE — attempt 1/4: exit 1
...  (six lanes, each ending in ~0.6 s)
verdict: REVIEW_INCOMPLETE   cap: review-incomplete
```

Nothing says the diff was the problem. The plausible reading is flaky infrastructure, and the
operator goes looking for a spawn bug. On the pre-#2261 shape the review also died one call
earlier, at the range read, with a reason that named a size but not a limit:

```
git diff origin/main...origin/feature/huge exceeded the cap
```

### What was wrong

Two ceilings, both too small and both silent about themselves:

1. **The read could not return the diff.** The tool-side range and delta reads ran under a
   1 MiB `maxBuffer`, and the overflow surfaced on the ERROR object with an empty `stderr`, so
   a classifier that matched only `stderr` never saw it and the failure fell through to a
   generic "`git diff … failed:`" with no size and no limit named. The layer above (`lean`'s
   precondition read of the same range) allowed 16 MiB, so a diff between the two passed the
   check that said the branch could be reviewed and then failed inside the review.
2. **The prompt inlined the whole diff.** Each lens prompt interpolated its diff verbatim, and
   the delta arm appended a ~100 KB full-branch orientation block on top of that. A ~795 KB
   delta became six ~911 KB prompts; the provider answered HTTP 400 "maximum context length",
   and because a refusal is deterministic in the prompt the retry loop spent four attempts and
   ~4 M input tokens guaranteeing the same failure.

### The fix

Both halves are on by default and governed by one switch — [configuration.md](configuration.md)
→ `PI_ENSEMBLE_LENS_LARGE_DIFF`.

- Every size-sensitive git read on the base+head path shares **one** ceiling
  (`REVIEW_DIFF_READ_MAX_BYTES`, 16 MiB), and an over-ceiling read now fails with a reason that
  names the limit's constant, its value, and how many bytes git actually produced.
- Each lens prompt carries only the whole files its budget affords. The omitted paths, their
  added/removed counts, and the `git diff <base>...<head> -- <file>` command that reads them are
  printed after the diff fence, where a reviewed diff that quotes the notice cannot impersonate
  it. When the notice itself has to be cut to fit, the inventory table goes first and the reread
  command is what survives — a notice that names a file and points at a command never prints
  half that promise. The full-branch block shares that same budget instead of adding to it.
- A provider context-length refusal is named in the lane, from the provider's own refusal of the
  request (its structured error carrying an HTTP 400 and size wording) — never from the child's
  prose, which quotes the diff and can carry those words from the change under review — and it is
  **not** retried —
  one spawn, not four. Only the provider's own refusal of the request counts: the child's prose
  quoting a 400 out of the diff does not, and neither does a 400 that says something other than
  "too large". A refusal of the moment never ends a lane either, however it is worded — a 429
  (or any body saying "too many requests", "per minute", "quota", "retry in …") keeps all four
  attempts even when it says "too many tokens", because that is the wording both classes share
  and the retry loop exists to ride out the rate one. The discriminator is the status: 400 +
  unambiguous size wording is terminal, everything else is retryable.

### What to do

| Situation | Action |
|---|---|
| A lane says `provider context-length limit` | The bound is working; the change is simply larger than one prompt. Read the notice's file list and review the omitted files with the command it prints. The row also says how many attempts the loop made — one, because a refusal of the prompt is not cleared by retrying it. |
| The reason says `exceeded the limit REVIEW_DIFF_READ_MAX_BYTES` | The diff is past 16 MiB. Split the branch, or review a narrower range — the limit is deliberate, since six children × the whole range is the cost being bounded. |
| You want the pre-#2261 behaviour exactly | `PI_ENSEMBLE_LENS_LARGE_DIFF=0`. Restores the 1 MiB reads and unbounded prompts verbatim, including both silent failure modes above. |

Sources: `review-diff.ts`, `lens-diff-bound.ts`, `lens-provider-cause.ts`,
`lens-review-child-failure.ts`.

## The offline smoke suite

### The offline suite is slow, or a test interferes with its neighbours

Since #1365 `extension/smoke-tests/lib/verify-loop.sh` runs tests through a bounded job pool (`lib/verify-pool.sh`), default `PI_ENSEMBLE_VERIFY_TEST_JOBS=2`. Two symptoms mean the pool, not the tests:

- **The suite is slower than it used to be**, or a run is thrashing on a busy host — the ceiling is 16 and the count is also clamped to the number of collected tests, either clamp warned on stderr.
- **A test fails only in the full run and passes alone** — it shares state with a neighbour (a temp path, a port, a per-clone file the neighbour also writes).

**Fix for both:** `PI_ENSEMBLE_VERIFY_TEST_JOBS=1 bash extension/smoke-tests/lib/verify-loop.sh extension/smoke-tests/test-*.ts` restores strictly sequential execution — the pre-#1365 shape, same output and exit codes (pinned by `test-verify-loop-parallel.ts` cases 1-2, which compare JOBS=1 and JOBS=3 byte-for-byte). If one test still fails alone, it is the test.

The other knob is the per-test bound, unchanged by the pool: `PI_ENSEMBLE_VERIFY_TEST_TIMEOUT_S` (default 300s, positive integer, else 300 with a warning). A test that hits it is reported `FAILED: <file> (timed out after <N>s)` with a `✗ timed out after <N>s` line prepended to its capture; the whole descendant tree is killed, so a hung test does not take the pool with it. Both variables are read once at startup.

When the suite is on the critical path of a **gate** rather than a developer's own run, the ceiling is the gate's bound, not the pool's: this repo's `.pi/verify-cmd` passes `--jobs-from-host` to `verify-loop.sh`, which sizes the pool from the host when `PI_ENSEMBLE_VERIFY_TEST_JOBS` is unset (`max(2, min(16, cpus - 2))`; an ambient setting of the variable wins) so the full develop-gate command stays inside `PI_ENSEMBLE_VERIFY_TIMEOUT_MS`. It is a flag on the script and not an inline `PI_ENSEMBLE_VERIFY_TEST_JOBS="${…:-$(getconf …)}"` prefix for a historical reason worth knowing: until #1764 phase 2 the accept guard's A5 arm admitted `bash …/verify-loop.sh` only when every word after the script was `--digest` or a test path, and an expansion-word was neither. The guard is now a path tripwire with no argv rules at all (`docs/troubleshooting.md` → "An ordinary git/gh read got blocked by the accept guard"), so the flag spelling is kept because it works, not because a guard requires it. CI takes the other route: `.github/workflows/ci.yml`'s offline smoke step sets `PI_ENSEMBLE_VERIFY_TEST_JOBS: "4"` in its own step `env:` rather than passing `--jobs-from-host`, because `ubuntu-latest` gives a public repo 4 vCPUs and `max(2, min(16, cpus - 2))` comes to 2 there — the flag would have left the CI gate at the shipped 2 and looked green doing it. That width is **per shard**: the step runs 4 times over a `shard: [0, 1, 2, 3]` matrix, each shard taking the files whose 0-based index in the sorted offline list (`ls smoke-tests/test-*.ts | grep -v -- '-live[.]ts$' | LC_ALL=C sort`) satisfies `(NR-1) % 4 == shard`, so the suite is cut four ways and each runner drives its own quarter at width 4. The `smoke` job has no `needs`, so the shards start beside `static-checks` rather than behind it, and a type-check or lint failure still fails the required check because `quality-gate` needs both. Each shard also runs `bun run build` itself: `dist/prompts/` is gitignored and not shared between jobs, and the prompt gates read the built prompts (or, when `dist/` is missing, fall back to their source-file branch and report a pass they never measured), so a shard that skipped the build would fail or misreport. The matrix is `fail-fast: false` deliberately — a cancelled sibling is reported as a not-passing required check, which parks the cycle with no diagnosis — and the `quality-gate` job is the only check the land gate and `publish-image.yml` see: it runs `if: always()` and fails unless every needed job succeeded, so a shard that dies cannot be skipped past. An empty shard fails its own step rather than passing vacuously. `test-ci-verify-loop-jobs.ts` reads the workflow and fails if that env value goes missing or stops being the literal 4; `test-ci-shard-coverage.ts` re-derives the same offline list, applies the same split and fails on any file in no shard, in two shards, or on any shard with nothing to run. `test-verify-loop-jobs-from-host.ts` pins the host-sizing formula (flag, explicit value, no flag) against stubbed `getconf` CPU counts. See `docs/configuration.md` → `PI_ENSEMBLE_VERIFY_TEST_JOBS`.

### A smoke test failed with `FORGE-CALL … logged <N> forge call(s)` and a number it never produced

**Read calls are not failures.** The refusing shim classifies every call it logs, and the
token it writes decides what a run does with it. A line beginning `FORGE-CALL` is a WRITE
or an unrecognised shape and fails the run; a line beginning `FORGE-READ` is a call that
cannot change anything on the forge — `gh issue view`, `gh pr list`, `gh pr checks`,
`gh pr diff`, `gh release list`, `gh label list`, `gh run view --log`, and a bare
`gh api <path>` with no `-X`/`-f`/`--input` — and contributes nothing to any count. At
the end of a run that recorded reads, one `note: <N> test(s) made refused read-only forge
calls (hermeticity debt, not a failure): …` line names up to ten of them. That note is a
disclosure, not a verdict: the calls were still REFUSED with exit 97, so a test that
needed their output got none, and the note is the suite's own record of which tests
believe they do. `gh api user` and anything under `graphql` are deliberately counted as
writes — the first because the gate's own self-check probes it and an excused probe would
silence the only evidence a generated shim is a gate at all, the second because a
mutation hides in its payload. The allow-list is the reason an unusual shape counts
against you rather than for you: a verb nobody vouched for is a failing shape until the
classifier vouches for it (`extension/smoke-tests/lib/verify-forge-classify.sh`).

**Symptom.** In a concurrent run (`PI_ENSEMBLE_VERIFY_TEST_JOBS` above 1, which is CI's 4-per-shard and the shipped default 2), a test fails with a `✗ FORGE-CALL <file> — the offline suite's refusing shim logged <N> forge call(s)` line where `<N>` is a byte count the test never produced — often 3 or 4 digits from a test that made no forge call at all. Run alone (`JOBS=1`) the same file is green, and the *real* offender is elsewhere in the same shard.

**Cause.** The refusing `gh`/`glab` shims the forge-isolation gate generates append one `FORGE-CALL <cli> <verb>` line per call to `FORGE_VIOLATION_LOG`. While that variable named **one file for the whole run**, every job in the pool appended to it and the replay charged its accumulated size to whichever slot drained first — so the count was the shard's, the name was arbitrary, and truncating the log after the first read hid the offender from the rest of the shard. A count could only ever be trusted by the job that wrote it.

**Fix — there is nothing to fix in your test.** Each job now owns its own log (`<prefix>.<job-index>.violations`, named once by the pool at collection and exported only for that one child; `lib/verify-forge-records.sh`), the recorder reads that file and that file alone, and the gate's own `gh api user` self-check runs **before** the per-job names are cleared, so the gate cannot accuse a clean test of its own probe call. If you still see a misattributed count after this landed, the per-job wiring is broken: run the attribution canary, `bash extension/smoke-tests/lib/verify-loop.sh extension/smoke-tests/test-verify-loop-forge-isolation-attribution.ts` — cases 11-14 run two jobs concurrently with one caller and one bystander, assert only the caller is charged, and are observed red on a shared-log mutant and on a gate whose PATH prefix was never armed. The whole gate is canaried by the `test-verify-loop-forge-isolation*.ts` family.

**Related symptom: the run passed and said nothing about the forge at all.** A degraded gate (no temp dir, a shim that refused its own probe or answered `api user`) used to warn on stderr and let the suite report green with a real logged-in `gh` in front of it. That is now a named failure — `✗ FORGE-GATE: forge isolation was not armed (<reason>)` and exit 1 — because half a gate is worse than an announced absence. See `smoke-tests/lib/require-forge-isolation.ts` for the test-side guard (a test that spawns the real headless CLI refuses to run unless `VERIFY_LOOP_FORGE_ISOLATED=1`).

### A passing smoke test fails the run on the clock, not on an assertion (`CEILING:` line)

**Symptom.** With `PI_ENSEMBLE_VERIFY_TIMING_CEILING_S` set (in the environment, or named by a gate's step `env:`), a test whose own assertions **passed** turns the run red: a `CEILING: <secs>s <file> (ceiling <N>s)` line on stderr, the file in the `FAILED:` names, exit 1 — with no `✗` from the test itself.

**Cause.** That is the per-file timing ratchet (#2449) doing its job: the file crossed the wall-clock bound, so it is a named failure whether or not it asserts anything. It is off unless the number is named, and wall times swing about ±50% with pool neighbours and host load, so a real offender is a file that is genuinely slower than the bound, not a marginally-over one.

**Fix — decide which, then act:**
- **The file really got slower** (you added work to it, or it started spawning more): make it faster. That is the ratchet's intended outcome; the bound is a ceiling, not a target.
- **A legitimate load spike on a shared/loaded host** made one run read over the bound: the file is not the problem — the ceiling is being enforced where it shouldn't be. The knob itself is off unless a name gives it a number, but this repo's own gates arm it: `.pi/verify-cmd` and `.pi/verify-cmd-full` each prefix their `verify-loop.sh` call with `PI_ENSEMBLE_VERIFY_TIMING_CEILING_S="${PI_ENSEMBLE_VERIFY_TIMING_CEILING_S:-30}"` (pinned by `test-verify-cmd-timing-ceiling.ts`). So for a local run here, export `PI_ENSEMBLE_VERIFY_TIMING_CEILING_S=0` — the `:-` in both tiers lets that through and the ratchet comes off; a gate that enforces it on a loaded host is enforcing noise. A develop run that executes only the tests its diff can affect builds its own command and runs unceiled.
- **A file belongs on the exemption list because it is unavoidably slow** (it drives a real child process, a real CI poll, a large fixture): add it to `extension/timing-allowlist.json` with the highest wall time it measured and the date — **but the list is shrink-only and `test-verify-timing-allowlist.ts` fails a run whose entry count exceeds the recorded `baseline_count`**, so widening it is a visible, reviewed diff. The intended path is making the test faster and letting the list shrink, not growing it. A typo'd path in the list is caught too (every entry must name a real file), so an entry that looks like it exempts a file but doesn't is a red gate, not a silent miss. The shipped list was seeded **once** from three green main CI runs taken before the ceiling was turned on; from then on the list only shrinks: the union of every offline test that read over 20 s in **any** of three full green main CI runs on 2026-11-21/22 (four shards at width 4 each), each entry carrying the max of its readings, plus every path the first single-run seed had named. Three runs rather than one because per-file times swing about ±50% with pool neighbours and host load, so a one-run list both over- and under-exempts; a stale list turns CI red on files that simply postdate the seed, with no regression behind it.

A file the per-test watchdog **killed** (`timed out after <N>s`) is exempt from the ceiling on its own — its seconds measure the bound, not the test — so a hang fails once, on the watchdog, not twice. `--digest` prints no `CEILING:` line (stdout/stderr timing contracts hold) yet still exits 1 and counts the offender in its `P:/F:` tally. The verdict is entirely absent when the knob is unset: with the ceiling off the feature changes nothing. See `docs/configuration.md` → `PI_ENSEMBLE_VERIFY_TIMING_CEILING_S`.

### A consolidated verify parks with "the verify report file …" instead of naming failing tests

Since #1404 the commit-pr baseline probe reads failing-test **names** only from an out-of-band report file the smoke loop writes, never from the run's stdout/stderr. The reason is a forgery: a test that prints the loop's whole failure triad — a per-file `FAILED: <path>`, a count-matched `FAILED: 1 test(s) — <path>`, and a non-zero `P:/F:` tally — is byte-for-byte what the loop emits, so under stream-parsing a **green** base could be made to name the change's failure, the change-caused failure was excused, and the cycle pushed red code.

The channel: the driver creates a private `0700` temp dir per verify call and passes `VERIFY_REPORT_FILE` to the gate. `lib/verify-report-file.sh` writes the verdict (one path per line, `FAILED-TESTS: <count>` trailer) on every exit path, and `lib/verify-kill.sh` starts every test under `env -u VERIFY_REPORT_FILE`, so a test cannot learn the path. The writer, the reader in `src/work-driver-verify-report-file.ts`, and the scrub's canary fixture are pinned by `test-verify-report-file.ts` and `test-verify-loop.ts` case 9.

**Symptoms and what they mean:**

- **`the verify report file was empty`** — the run was killed before its report half. Same outcome as any unattributable shape: the consolidated failure parks as before (#1404 changed the excuse path, not the park path).
- **`no verify report file exists at the path the driver created`** — the project's verify command is not this repo's smoke loop, or the gate swallowed the environment. This is the **fail-closed default**: no report, no names, nothing excused, the cycle parks exactly as it did before the probe existed. A project that wants the pre-existing-failure excuse must run its gate through `verify-loop.sh`.
- **`its last line was not the loop's FAILED-TESTS trailer`** — something else wrote to that path, or the loop is a stale copy. Check `extension/smoke-tests/lib/verify-report-file.sh` is present and sourced.
- **Every cycle parks although the base is genuinely red** — the writer and reader have drifted. `bun smoke-tests/test-verify-report-file.ts` section 4 runs the real loop and reads its report back; that is the assertion that catches writer drift a parser unit test cannot see.

The variable is a driver-internal process contract, not operator configuration — deliberately **not** a `PI_ENSEMBLE_*` name and not in `HEADLESS_INPUTS`. There is no supported way to set it by hand, and a relative value is refused with a warning rather than written into the checkout under test.

### Symptom: a lean handback shipped a head the gate never certified

**Symptom:** a `work-lean` run ends `handed-back` (exit 10) on an issue whose PR head has
no green `verify` behind it. The step log's newest work step is `review` with kind `fixed`
— the fix wave pushed a new head — and the re-verification that `fixed` routes into never
ran, because the between-steps deadline, the step cap, a handler throw or a table edge
stopped the run first. The handback comment names neither the shipped head nor whether it
was verified.

**Cause:** the handback reported the head origin held without moving it, and origin held
the fix wave's bytes. `review-git.ts`'s `integrate()` is the only writer of public bytes in
the review step; once it has pushed, "shipped" and "verified" are two different commits.

**Fix:** the handback now ships the last verified head. It keeps the unverified head
reachable under `refs/lean/unverified/<issue>`, then rewinds origin's branch to the newest
decided green `verify`'s head with a lease-pinned atomic push
(`--atomic --force-with-lease=<branch>:<held>` on an UNFORCED branch refspec), where `<held>` is
the head this step read off origin: the lease guards the window between that read and the
push, so a branch moved inside it is refused, while a branch that had already moved before
the step read it is read at its new value, rewound, and the head it displaced kept under
`refs/lean/unverified/<issue>`. The
refspec must be unforced for that to be more than a phrase: git skips the lease for a
refspec with a leading `+`, and the forced form this replaced rewrote a branch somebody
else had moved with the lease never consulted. The step's outcome carries `shippedHead`,
`shippedVerified`, and when they differ `unshippedHead` and `unshippedReason`; the
comment body names them, and on `PI_ENSEMBLE_HANDOFF_CHANNEL=host` the body the host
is handed is that same comment. When the push is refused — by the lease, or
by git failing before it reached the lease — nothing is moved and the record says which
head shipped, that it was not verified, and why, naming origin's head with git's own reason
beside it. The step also refuses to certify a head it cannot prove: the recorded verified
head is asked of git as a commit object this clone holds before any arm may call the shipped
head verified, so a state file naming bytes nobody has moves nothing and reads as unverified.
Where origin already holds the certified head, the step pushed nothing and
says so, without calling the shipped head unverified. Read `shippedVerified: false` as the reason to
look before merging. The rule is always on, and so is the unforced refspec
and atomic push that make the lease bind: a rewind is a non-fast-forward move by
definition, and `git push` does not consult a lease for a forced refspec. It keys on the step log, so
it covers every handback whose newest work step is a `fixed` review, whatever stopped the
run. Source: `lean/handback-heads.ts`, `lean/handback-rewind.ts`, `docs/lean.md` → "The
verified handback".

### Symptom: a lean `verify` handed back with "no project test roster"

**Symptom:** a `work-lean` run ends `handed-back` (exit 10) and the `verify` step's reason
begins `no project test roster:`. The frozen acceptance tests passed, the configured tiers
passed, and the run still decided nothing. The clause after the colon names which half is
missing, and it is one of:

- **`the project configured no verify.testDir (or verify.testDirs) + verify.testGlob pair`** — the gate has no way
  to list which files are the project's pre-existing tests, so it has nothing to run.
- **`the base commit carries no test file matching <dir>/<glob>`** — the pair is configured, but
  nothing at the run's base commit matches it (with `verify.testDirs`, nothing under any of the
  roots, each named). The listing is **recursive** since #2439 — every
  depth below `testDir` counts, matched on the basename — so the causes left are a `testGlob` that
  does not name the project's test files, or tests kept under a different name. `testDir` may itself
  be multi-segment (`test/units`) when that is where the project keeps them.
- **`at head: …`** / **`at the base commit: …`** — the suite ran and wrote nothing the gate can
  read: no report at the path `{report}` names, a report that names no `<testcase>`, or a run with
  no exit status at all (a kill, a timeout, a buffer overflow). A report whose every `<testcase>`
  was skipped names no test either. `at the base commit: the base commit's dependency listing could
  not be read` is git refusing to list which dependency directories the base tracks (a broken object
  store, a sha it cannot resolve): the gate cannot tell whether the base checkout could import its
  suite, so it does not run it. Repair the clone (`git fsck`) and re-run. `at the base commit: the
  base checkout … never received the project's dependencies (.pi/worktree-setup failed …)` is the
  project's setup hook failing in the base checkout, which is provisioned like the run's own
  worktree: fix the hook so it runs on a fresh checkout of the base commit.
- **`the base versions of …`** — a pre-existing test file the run edited could not be read at the
  base commit, so its base version cannot be run against the head code; or more than 20 edited
  files' base versions fail against it, more than a review may accept.

**Cause:** the step now judges the project's OWN test suite and refuses to certify a run whose
result it never observed. It runs the pre-existing suite at HEAD and at the run's base commit and
reads the runner's machine-readable report for the per-test names; the report is the only source of
those names, because a bounded output tail shows a summary and elides every per-failure marker — a
roster built from one would report zero tests and read as a pass. An absent roster, an empty roster
and a roster that ran nothing are each a reason to stop rather than a green.

**Fix:** tell the gate how to run the suite and where its report goes, in `.pi/work.json` at the
run's base commit.

```json
{ "verify": { "testDir": "tests", "testGlob": "test-*.py", "roster": "pytest -q --junitxml={report} {dir}" } }
```

`verify.roster` is optional: without it the gate DERIVES one from the project's per-file runner
template by deleting one whole-word `{file}` and appending `--junitxml={report} {dir}` — so
`"verify": { "test": "pytest -q {file}" }` runs the suite as `pytest -q --junitxml=<report> <tree>`.
Before #2439 the derivation only appended, the literal `{file}` survived into the argv, and the
runner exited 4 on a file that does not exist: the symptom was this hand-back and the wording blamed
the missing report. Set `verify.roster` when the project's report invocation differs from its
per-file one. With the roster on, `ready` refuses a run whose `verify.roster` is unset and whose
`verify.test` names no `pytest`/`py.test` word (`verify.roster is unset and verify.test is not
pytest …`, a [`setup` refusal](#symptom-work-lean-hands-back-at-once-with-failurekind-setup):
handed-back at exit 10, nothing posted), so a runner that cannot take `--junitxml` is caught before build
rather than at every verify; the shell and `cargo nextest` recipes are in [lean.md](lean.md). A project with no `verify.testDir`/`verify.testGlob` pair (the bare `sh {file}` runner) has no suite for a `verify.roster` to report, so its way out is the lever below. `{report}` is the absolute path the runner must write its JUnit XML to and `{dir}` the
tree it runs in; both must
appear as whole words, and the command is argv form, never a shell — a `;`, `|`, `$`, backtick or
quote in it is refused at load. With the roster on, `ready` also refuses a `verify.roster` whose
`--junitxml` path is absolute or climbs out with `..` (a `setup` refusal): each run reads its report
from inside its own tree, so name the report `{report}`. A test the report lists more than once
(a retrying runner) counts as failed if any attempt failed, and so does a `<testcase>` carrying any
child other than `skipped`, `properties`, `system-out` or `system-err`. Keep the report out of the index (`.gitignore` the path, as a
project already does for its `test.xml`): the step demands a clean tree afterwards and will
otherwise report its own scratch bytes as a tier leaving the worktree dirty.

For a project that genuinely has no runnable pre-existing suite, the lever is
no project test runs, no roster is required, and the land gate
asks only the verdict kinds it asked before this gate existed. It is the whole arm in one knob —
there is no way to keep the roster's red and drop its hand-back, which is deliberate: a gate whose
refusal is optional is a gate that reports green on the tests it skipped.

**Related symptom — the merge refuses with "the newest green verify carries no project-test
roster".** Same cause, one step later: `landEarned` reads the newest decided green `verify`'s
RECORD rather than trusting its kind, so a hand-built or resumed step log that carries `verify:
green` with no `projectRoster` does not reach `landed`. The refusal names the roster and not
"verify not green", because the second sends an operator to a gate that reported green. Re-run
`verify` with the roster configured, or set the lever above if the project has no suite. The land
gate also refuses a roster that ran nothing (`total` below one).

**Related symptom — the merge refuses with "the base versions of these edited pre-existing test
files fail against the head code and the newest review did not accept them".** The run edited a
pre-existing test, and that file's BASE version fails against the head code: the run changed
behaviour the project's own test asserts. `verify` records the file under
`projectRoster.baseVersionRed` instead of going red, because no build round can make the old
expectation pass, and the merge waits for a reviewer to say the change is the one the issue asks
for. The review step tells every seat which files need that; the adversarial reviewer grants it by
ending its reply with one fenced block whose info string is exactly `lean-test-accept v1`, holding a
JSON array of `{"path": "<file>", "reason": "<one line>"}`. The step records the grant as
`review.accepted`, bound to the head that pass read, and land honours it only in the NEWEST decided
review and only on the head the newest green `verify` certified. So the refusal means one of: the
reviewer withheld the grant (read its reply — a reviewer that judged the edit a weakened test says
so), its block was malformed (two blocks, invalid JSON, or an entry with no reason grants nothing),
or the head moved after the grant (a CI-fix push re-verified a head no review accepted). Re-run the
review on the current head, or revert the test edit if the reviewer is right. More than 20 such
files is a `no project test roster` hand-back at `verify`, not this refusal. A headless host sees
this arm as `review-incomplete` with `reviewComplete: false`, never `awaiting-human-merge`: the
merge cap is not offered on a head land refuses.

Source: `extension/src/lean/verify-roster.ts` (enumeration, both runs, the report parser, the
base-version runs), `extension/src/lean/verify.ts` (the hand-backs), `extension/src/lean/engine-facts.ts`
(the land gate); pinned by
`extension/smoke-tests/test-AC1-project-roster-handback.ts` and friends.

### Symptom: a green verified head comes back after a review error

**Symptom:** a `work-lean` run ends `handed-back` (exit 10) with `failure.kind: "crashed"` and a
review message (a bound stop, a budget stop, a refused re-review, a lens that did not run, a head
or entry assertion, or a config, issue or threshold read that failed), although the run's newest
DECIDED `verify` said `green` about a head.

**Cause:** the review threw, so it judged nothing. The head it was standing on is not lost: with
`PI_ENSEMBLE_LEAN_REVIEW_INCOMPLETE_HEAD` on (the default) the run is routed into the reporting
step, which rewinds origin to the certified head and records it as `shippedHead` with
`shippedVerified: true`, or records it as `unshippedHead` with the refusal's own reason and pushes
nothing. The comment's NEEDING line names why the review did not complete, in the throw's own words.
Nothing published or landed: a head whose review did not complete gets no `publish` or `ci` arm and
never lands.

**Fix:** read the handback comment, then re-run the review on the current head with `/work-lean N`
after the cause is addressed. A resumed run does not re-dispatch `review` for a head it already
handed back as incomplete; only an operator restart does. `PI_ENSEMBLE_LEAN_REVIEW_INCOMPLETE_HEAD=0`
restores the pre-knob behaviour, where the throw is stamped where it stands and the certified head
is neither shipped nor named.

Source: `extension/src/lean-handback-cause.ts`, `extension/src/lean-errored-review-report.ts`,
`extension/src/lean/handback-heads.ts`, `extension/src/lean/handback.ts`,
`extension/src/lean-review-incomplete-head-switch.ts`; pinned by
`extension/smoke-tests/test-lean-review-incomplete-head.ts`,
`test-lean-review-incomplete-head-errors.ts`,
`test-lean-review-incomplete-head-resume.ts` and
`test-lean-review-incomplete-head-off-arm.ts`.

### Symptom: `work-lean` hands back with `land refused: the review …` and a draft PR

**Symptom:** a `work-lean` run with `autoMerge: true` and green CI ends `handed-back` (exit 10), and the
PR is a draft. The reason starts with `land refused: the review` or `land refused: no review step`.

**Cause:** no review of this run finished on the head that would have been merged, or one left a
blocking finding on it. The reason says which. `the review judged X, not Y` is the CI fix round: its
commit is verified and green, and no review read it.

**Fix:** review the PR yourself and merge it, or start the issue again. No environment variable makes
lean merge it. See "A landing needs a completed review" in [lean.md](lean.md).

### Symptom: `work-lean` hands back with `land refused: merge permission: …`

**Symptom:** a reviewed run with green CI ends `handed-back` (exit 10) with a ready PR.

**Cause:** the sentence names it. Nothing stated that the run may merge; a source said no; a source that
exists could not be read; or the change touches a path a person merges (root `AGENTS.md` / `CLAUDE.md`,
`.github/`, `.pi/`, `CODEOWNERS`, `agents.json`, or a `lean.protectedPaths` entry).

**Fix:** merge the PR yourself. Starting the same issue again replays this ending and does not merge it.
For new runs, start them with `work-lean <issue> --merge allowed`, or commit `autoMerge: true` first. A
resume can only lower the permission: `--merge never` counts, `--merge allowed` does not. See
"Who may say that a run merges" in [lean.md](lean.md).

### Symptom: `work-lean` hands back at once with `failure.kind: "setup"`

**Symptom:** a `work-lean` run ends `handed-back` (exit 10) after one `ready` step, posts nothing on
the issue, and its headless result carries `issues[].failure.kind: "setup"`.

**Cause:** the repository cannot run lean, judged at the run's base before the issue was read or any
model called. `failure.message` names which: `.pi/work.json at the run's base is unusable: …` (the
file does not parse or the loader refused a field), `verify.test is unset at the run's base …` (no
`.pi/work.json` at all, or one without a per-file runner), `verify.roster is unset and verify.test
is not pytest …` (the roster can get no JUnit report), or `verify.roster writes its report to …,
outside the tree …` (its `--junitxml` path is absolute or climbs out with `..`; name it `{report}`).

**Fix:** commit the config the message asks for to the mainline, remove the finished run's
`.pi/lean-state/<issue>.json` (a finished record answers a second run with its stamped result), and
re-run — a fix in the working tree changes nothing, because the config is read at the base. A host that wants another driver for
such a repository falls back on this kind alone ([headless.md → The `failure`
object](headless.md#the-failure-object)). Source: `extension/src/lean/ready-setup.ts`; pinned by
`extension/smoke-tests/test-lean-ready-setup.ts`.

**Related symptom — the run pays for its whole suite twice.** The `verify` step skips a configured
`verify.full` tier only when the tier's words are the roster's own command with the report pair the step
appended taken back, optionally with one trailing operand naming a directory of the tree the roster
scanned and the tier runs in (`PI_ENSEMBLE_LEAN_FULL_TIER_OPERAND`, on by default), and the roster's head run
failed no test and exited 0 (`projectRoster.headExit`): a coverage floor fails the run without failing a test,
so the tier runs. A tier is run again —
correctly — when it carries an operand outside that shape: a bare word unrelated to the tree, a tilde path,
an absolute path, a parent segment, `./tests`, a nested path, or a trailing slash. Name the directory the way
`verify.testDir` names one (`extension/smoke-tests`, not `./extension/smoke-tests/`), or write it as the tier
sees it from the worktree, and let the step write its own report pair rather than writing `--junitxml <path>
{dir}` into the tier. The lever that takes the operand allowance out entirely, so only the roster's exact
words skip, is `PI_ENSEMBLE_LEAN_FULL_TIER_OPERAND=0`. Source: `extension/src/lean/verify-suite-command.ts`;
pinned by `extension/smoke-tests/test-2633-full-tier-relative-operand.ts`.

### Symptom: a ticket files with `pi-spec block omitted: … over the 200-char bound`

**Symptom:** a `/plan` ticket's body carries one plain line reading
`pi-spec block omitted: criteria AC<n> (<N> chars) is over the 200-char bound`, has no
`pi-spec v1` block, and `work-lean` refuses it as not ready (`failure.kind: "no-spec"`).

**Cause:** the ticket was planned before the per-criterion bound was raised to 500
(`CRITERION_MAX_CHARS` in `extension/src/pi-spec-map.ts`). The block never files a cut
criterion — lean builds and tests against the text inside it — so one bullet over the
bound left the whole block out.

**Fix:** the ticket needs no re-planning. Run it with lean's derive spec intake, which
sends the prose to one bounded read-only child, validates the block it returns, and posts
it on the issue: the work-lean verb's `--spec-intake derive` flag (the same mode as
`PI_ENSEMBLE_LEAN_SPEC_INTAKE=derive` or `.pi/work.json` `lean.specIntake` —
[lean.md → Spec intake](lean.md#spec-intake)). Re-planning works too: the drafter is now
told the bound up front, so its criteria fit. An operator-authored criterion is authority
and is never rewritten, so one over the bound keeps dropping the block, as intended. Source:
`extension/src/plan-pi-spec.ts`; pinned by
`extension/smoke-tests/test-plan-pi-spec-overlong.ts`.
