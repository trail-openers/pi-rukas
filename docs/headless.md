# Headless runner

`pi-rukas-headless` runs `/work` cycles without an interactive Pi session. It is invoked as:

```
pi-rukas-headless work-lean <issue> [--json] [--timeout <minutes>]
pi-rukas-headless work-lean <issue> [--timeout <minutes>] [--base <branch>] [--spec-intake <require|derive>] [--merge <allowed|never>] [--unprepared <draft|refuse>] [--verify-full <cmd>] [--verify-test <cmd>] [--verify-roster <cmd>] [--test-dir <dir> --test-glob <glob>] [--json]
pi-rukas-headless work-lean <issue> (--restart | --continue-pr | --adopt <branch-or-commit>) [--json]
pi-rukas-headless plan <descriptor> (--dry-run | --file) [--type <t>] [--context <text>] [--reviewed-digest <d>] [--issue <n>] [--template <file>] [--original <file>] [--json]
pi-rukas-headless plan <descriptor> --start [--type <t>] [--context <text>] [--issue <n>] [--template <file>] [--original <file>] [--json]
pi-rukas-headless plan --resume <session> (--answer <file> | --retry | --confirm) [--json]
pi-rukas-headless research <topic> [--tier quick|standard|deep|adoption] [--context <text>] [--json]
pi-rukas-headless agents-md <create|update|check> [root] [file] [--deep] [--json]
pi-rukas-headless lens-review [--base <ref> --head <ref>] [--since <ref>] [--full] [--context <text>] [--pr <n>] [--json]
pi-rukas-headless merge-check --base <ref> --head <ref> [--pr <n>] [--ticket <file>] [--ci green|red|pending] [--check <cmd>] [--evidence <dir>] [--fix-round <dir> | --recheck <dir>] [--json]
pi-rukas-headless merge-audit --branch <name> --limit <n> [--report] [--json]
pi-rukas-headless merge-audit --branch <name> --limit <n> --from <result.json> --report [--json]
pi-rukas-headless wiki --raw <dir> --out <dir> [--full] [--json]
pi-rukas-headless --capabilities
```

- **`work`** — the lean verb: runs ONE issue through the lean engine, supervised, and answers with the schema-5 result document. Same entry, same flags and same document as `work-lean`, which is a second published key of the same verb. It publishes the lean flag list (`verbs.work.flags` = `WORK_LEAN_FLAGS`), which includes `--restart` and `--continue-pr`; any other flag is unknown to it and exits 40, and more than one positional issue is refused with `error.code: "bad-arguments"` naming the one-issue-per-run rule.
- **The classic driver is deleted (#2950).** Its verb and slash command no longer exist: the lean engine is the only work driver. The flags that belonged to the classic parser (`--restart`, `--continue-pr`, `--merge`, `--allow-protected`) are refused by name by `/work` and the headless `work` / `work-lean` verbs, which say the flag no longer exists and point at the lean call. Exit codes 20 (`aborted`) and 21 (`interrupted`) left the published set with it.
- **`plan`, `research`, `agents-md`, `lens-review`** — run the compiled /plan and /research pipelines, the agents-md verbs and the six-pass review once, on the same headless host. See [Subcommands](#subcommands).
- **`work-lean`** — runs one issue through the lean engine's phase-1 pipeline once and exits with the code that run's own step log stamped. `--spec-intake require|derive` overrides, for this run only, both `PI_ENSEMBLE_LEAN_SPEC_INTAKE` and the repo's committed `lean.specIntake`: `derive` lets an issue with no `pi-spec v1` block in by deriving one; `require` is the shipped default and behaves as every run before the knob did. An invalid value is a bad-arguments refusal (exit 40), never a fallback. See [lean.md → Spec intake](lean.md#spec-intake). `--merge allowed|never` is the caller's word on whether this run may merge and needs no project file; unset is "not stated", another value is exit 40. See [lean.md → Who may say that a run merges](lean.md#who-may-say-that-a-run-merges). `--base <branch>` stacks the run on the branch the caller names instead of the default one: it seeds from the fetched `origin/<branch>` only, review measures against that fetched tip, and the PR opens against that branch — so one run's work lands on the pull request it belongs to. A branch the remote does not hold refuses the start before any step of work, naming it; a name git will not take as a ref is exit 40. `--unprepared draft` runs a repository that has no verify settings as a draft that says it was not verified locally; the default `refuse` is the setup refusal below ([lean.md → A repository with no verify settings](lean.md#a-repository-with-no-verify-settings)). `--verify-full`, `--verify-test`, `--verify-roster`, `--test-dir` and `--test-glob` give the run the test commands the base commit does not state; they never replace a committed one ([lean.md → Test commands from the caller](lean.md#test-commands-from-the-caller)). A repository whose setup cannot run lean (no usable `.pi/work.json`, no `verify.test`, a roster with no report) ends at exit 10 with `issues[].failure.kind: "setup"` before any model call, posting nothing — the signal a host falls back on ([The `failure` object](#the-failure-object)). An issue with no `pi-spec v1` block ends `not-ready` at exit 11 with `issues[].failure.kind: "no-spec"`: lean takes a finished ticket, and the plan driver (`/plan`) writes one. What every unusable ticket ends in is one table: [Bad tickets for hosts](#bad-tickets-for-hosts). See [Subcommands](#subcommands).
- **`merge-check`** — runs the deterministic merge, person, CI, full-check, run and review facts on scratch clones and reports `pass`, `no` or `hold`; it never merges, comments or pushes. See [merge-check](#merge-check).
- **`merge-audit`** — audits the newest first-parent commits with the run, review and tip full-check facts; `--report` files fault and pause issues without merging anything. See [merge-audit](#merge-audit).
- **`wiki`** — brings a product wiki in `--out` up to date with the code in the working directory and the sources in `--raw`. See [Subcommands](#subcommands).
- **`--capabilities`** — prints one versioned JSON object describing what *this* build supports and exits 0. It starts no cycle, reads no project repository, and makes no network call.

A headless caller calls `--capabilities` once per image build and once before each cycle. An unknown name in the object means "not supported"; the caller fails closed on it.

## Subcommands

`work` and `work-lean` (#1883, #2837) are the lean verb — two published keys, one entry, one document — and `plan`, `research`, `agents-md`, `lens-review` (#1021) and `wiki` (#2456) run one pipeline each and exit. They share `work`'s output rules: stderr carries only NDJSON v1 lines (the pipeline's messages as `log` lines, without `issue`), and stdout carries exactly one JSON document, always — `--json` is accepted and changes nothing. Each subcommand's document carries `subcommand` (the lean `work`/`work-lean` answer does not: see [Result document](#the-result-document)), `exitCode`, `buildCommit` and `buildVersion`; bad arguments, including an unknown flag, exit 40 with `error.code: "bad-arguments"`. They use the exit-code values below with these meanings:

| Subcommand | 0 | 10 | 11 | 20 | 30 | 40 |
|---|---|---|---|---|---|---|
| `plan` | dry run (`spec`), or filed (`url`) | `duplicate-risk`, or a `--file` run that filed nothing (the reviewed spec changed) | `needs-clarification`, with `questions`, or a `stub-title` refusal naming the descriptor | | | any other filing failure, with `failure.reason` / `failure.detail` — for `failure.reason: "draft-invalid"` the drafted body failed deterministic validation, and `failure.detail` names every Acceptance-criteria source the driver tried: an operator `ACCEPTANCE CRITERIA` directive block, an operator **outcome heading with bullets** (`Done when:` / a bare `Acceptance:` — `Acceptance criteria:` is the directive heading, #1855), and `acceptance-criterion` items from the feature `test-surface` angle (a heading with no bullet under it counts as no outcome) |
| `research` | artifact written (`artifactPath`), including `"abstained": true` | | | | halted without an artifact (`halt`) | unknown tier (`error.code: "unknown-tier"`) |
| `agents-md` | clean | findings or drift; gated on a human (`"gated": true`) | | | | refused or corrupt (`error`) |
| `lens-review` | `APPROVED`, or no review (`"noReview": true` — an empty delta, not an approval) | `ISSUES_FOUND` | | `CRITICAL_ISSUES_FOUND` | `REVIEW_INCOMPLETE` | the round budget refused the run (`ROUND_CAP_REACHED`) |
| `work` / `work-lean` | the run landed (`state: "landed"`) | the run handed back (`state: "handed-back"`), a setup refusal included (`failure.kind: "setup"`), and an empty `direct` attempt (`failure.kind: "direct-empty"`) | the issue's spec was refused (`state: "not-ready"`), a missing block (`failure.kind: "no-spec"`) and an open question in the issue (`failure.kind: "needs-decision"`) included | | the run threw (`error.code: "crash"`) | bad arguments, more than one positional issue, or a live run already holds this issue's lock (`error.code: "refused"`) |
| `merge-check` | every fact passes or is not needed | any fact failed or unavailable | person hold with no other problem | the verb crashed | bad arguments |
| `merge-audit` | clean | faulty commit | | something could not be checked | the verb crashed | bad arguments |
| `wiki` | written (`status: "written"`) | handed off (`status: "handed-off"`, with `reason`) | | | | bad arguments, or `--raw`, `--out` or `--out/SCHEMA.md` missing |

- **`plan`** files only with `--file`; a dry run reports a `reviewedDigest`, and `--file --reviewed-digest <d>` with the same inputs files that reviewed spec verbatim. The document carries the pipeline's whole result (`spec`, `gaps`, `status`, `mode`). With `--start` or `--resume` it is a planning session instead: see [Planning sessions](#planning-sessions). A bug/feature plan needs a non-fallback Acceptance criteria section to file: supply it in `--context` as an `ACCEPTANCE CRITERIA` directive block or as an outcome heading with bullets (`Done when:`, #1855 — its bullets become the section verbatim, with the same authority as the directive form). For ACCEPTANCE CRITERIA and outcome headings, the heading must start its own line; one criterion per bullet, and semicolons split the colon line (empty parts are ignored). Otherwise the run exits 40 with `failure.reason: "draft-invalid"`. Every filing measures the description in UTF-8 bytes against `PI_ENSEMBLE_PLAN_BODY_BYTES` (integer, default `4000`, scope `cycle`, added in 1.1.0): under it the body is filed whole; over it the description becomes the compact body — the `pi-spec v1` block, the first five acceptance criteria, the scope section and a pointer line — and the full drafted spec becomes the issue's first comment, its spec fence relabelled to a plain text fence (`PI_SPEC_OVERFLOW_INFO` in `extension/src/lean/spec.ts`) so the comment opens no second live block. That is deliberate: lean counts live `pi-spec v1` blocks over the body and the comments and refuses more than one, so the compact body keeps the one live block lean reads. The default sits under the size a proxy in front of a forge has been seen to refuse, so an ordinary filing needs no configuration. A budget too small to hold even the smallest legitimate contract is refused outright — nothing is filed, and the report names both numbers — and a value that is not a positive integer is ignored. The budget is a transport bound and is independent of the forge's own character-counted field limit, which still applies; the full rule: [configuration.md](configuration.md#environment-variables).
Observed field experience for a plan run is **25 to 40 minutes per ticket** (not a guarantee). Headless `plan` has **no overall wall-clock cap** — only per-child bounds. Set the caller's own timeout well above the longest run (for example, **60 minutes**). Concurrent plan runs share the model endpoint and slow each other, so run few at a time or raise the caller timeout accordingly.

The plan document also carries `childDurations`: one row per investigation child and per gap-gate round. Each row has `name` and `kind`, with optional `durationMs`, `model`, `round`, `retry`, and `replayed` fields. `retry: true` marks the strict-format retry; `replayed: true` marks rows read from an earlier cached investigation. Legacy cache entries can omit `durationMs` or `model`; those fields stay absent rather than becoming zero or a guessed model. The same additive fields appear in one-shot and planning-turn result documents.
- **`research`**: a deep run whose entailment pass could not run carries `"entailment": "unavailable"`.
- **`agents-md`** documents carry `verb` (`create` / `update` / `check`), `status` (`clean`, `findings`, `gated`, `refused`), `findings[]` and, for `create` / `update`, `wouldWrite`. `root` defaults to the repository root.
- **`lens-review`** is admitted through the same round budget as `dispatch_lens_review` and writes the review ledger like it. Without `--base` / `--head` it reviews the working tree. A round that reviewed a commit carries `reviewedHead`, the full SHA its ledger row records; an incomplete round, or one with no head to resolve, carries none.
- **`work` / `work-lean`** take exactly one positional issue number; a second is refused at exit 40. `--json` is accepted and changes nothing, as with every other subcommand. `--timeout <minutes>` means what it means to `work` (see `features.cycleDeadlineHandoffAllowance` below): `features.leanDeadline` names a build that honours it, and the same env contract (`PI_ENSEMBLE_CYCLE_DEADLINE`, `PI_ENSEMBLE_CYCLE_BUDGET_MS`) arms the run without the flag. On the order of those three, `features.timeoutFlagPrecedence` is the sentence to read: an explicit `--timeout` outranks a budget the host exported for all its runs, because the flag is the caller's word about THIS one, while `PI_ENSEMBLE_CYCLE_DEADLINE` — an absolute an operator set because they own the clock — outranks both, and a resumed run keeps the arm its first round persisted whatever the flag says now. A run the clock stops starts no new step once its deadline is inside the handoff allowance and ends `state: "handed-back"` at exit **10** with a result document — the same answer `work` gives — with the resolved arm persisted on the run's own state record (`deadlineMs`), which is how a host tells a deadline stop from any other handback, and with the words `cycle deadline` in the reason the document reports. The steps that REPORT a run (`handback`, `decline`) are never stopped by the clock, so a run whose deadline passed mid-flight still delivers its document. A step already running is bounded at arm time: each dispatch's child bound is the smaller of its own `WorkConfig.budgets` row and what the deadline still leaves outside the handoff allowance (`PI_ENSEMBLE_LEAN_STEP_DEADLINE_BOUND`, [configuration.md](configuration.md)), so a child still emitting when the line passes is ended by the deadline's own arithmetic and the handback keeps its allowance. Lean still opens no cycle clock — the bound is derived per dispatch from the deadline the run persisted, never from a clock the spawn clamps against. A handback whose newest work step is a `fixed` `review` ships the last verified head: it names the head it ships in the comment the step writes, which reaches a host as `issues[].handoff.body`. On `PI_ENSEMBLE_HANDOFF_CHANNEL=host` (`features.leanHandoffHost`) neither reporting step posts to the forge: the body it would have sent is published in `issues[].handoff.body` with `handoff.channel: "host"` and `handoff.labelSkipped: "host-channel"`, and the host posts it. `issues[].failure.cause` (`features.leanFailureCause`) is present only where the run recorded a kill it can classify — a step's `minutes` ceiling whose child row reported `ok: false` — and is classified by the same taxonomy `work` uses; a ceiling that is not a kill (`turns`, `tokens`) gets no cause rather than an invented one. With `features.workLeanResultSchema` present its document is the schema-5 result (`schemaVersion`, `issues[]` with one entry) in the same field names `work` uses, so a host reads one reader for both engines; the lean-only field is `issues[].prState`, and `issues[].reviewComplete` rides on the two capped arms (see the `features.workLeanResultSchema` row below). A build without that feature writes lean's own document (`subcommand`, `exitCode`, `issue`, `state`, `summary` (clipped), `steps` (the run's step-log length) and, when the run reached `publish`, `prUrl`). The run's own code is the exit code; the verb adds no policy of its own. `--capabilities` lists its flags under `verbs["work-lean"].flags` and the feature as `features.workLeanResultSchema` (and the verb itself as `features.workLeanVerb`). An agent inside a Pi session starts the same engine with the `start_lean_driver` tool instead ([lean.md → Running it](lean.md#running-it)). Operator guide to the engine itself: [lean.md](lean.md).
- **`wiki`** runs one developer child in the working directory (the product's code, read-only) with the write fence rooted at `--out`, so it can write nowhere else; `--raw` is the host's read-only sources (`head.json`, `tags.json`, `log.jsonl`, `changed.json`, `changelog.md`). `--out/SCHEMA.md` is the contract the child writes to; without `--full` it changes only what the raw sources say changed. The child gets no forge token and is told not to commit, push or use the network. The verdict is read from `--out` before and after the run, never from the child's reply: `pages` lists every file `{path, change}` with `change` one of `added`, `modified`, `removed`. The run is `written` (exit 0) only when the child finished, `log.md` changed and `SCHEMA.md` did not; otherwise it is `handed-off` (exit 10) and `reason` says which. The host validates the rest of the schema.

### merge-check

`merge-check --base <ref> --head <ref>` merges the head into the base in a scratch clone and evaluates six facts: `merge`, `person`, `ci`, `full`, `run` and `review`. The first three run in order. A failed or unavailable first fact stops the remaining facts as `not reached`; a person `hold` does not stop them. `full`, `run` and `review` then run in parallel, each in its own scratch clone. The result is `pass` only when all six facts are present and each is `ok` or `notNeeded`; any failed or unavailable fact gives `no`, and otherwise a person hold gives `hold`.

Use `--pr <n>` to read checks for the exact head from the forge, or `--ci green|red|pending` to supply the caller's status. `--ticket <file>` supplies the ticket text, `--check <cmd>` overrides the project's `verify.full`, and `--evidence <dir>` writes each fact's complete output as `<fact>.log` and `<fact>.json`, plus `result.json`. The verb prints one JSON document and exits **0** for pass, **10** for no, **20** for hold, **30** for a crash and **40** for bad arguments. It does not merge, comment or push.

`run` needs the changed code to have run for real once. When the whole program needs a service that is not there, the script may start at the smallest real entry that reaches the change, and it prints what stayed out of reach; nothing is ever replaced by a stand-in. When no changed line can run without the service, the fact is `unavailable`.

A file that a verify command names asks for a person, because it decides whether a PR merges. The top-level `files` and `include` lists of a JSON file (comment lines allowed) are the exception: when nothing else in the file differs, new entries that name files of the merged tree, and dropped entries of files it deletes, ask nobody. An entry dropped because its file moved, without listing the new place, still asks.

The check runs the change itself, its tests and scripts written by child sessions as ordinary processes: scratch clones keep results apart, they are no security boundary. Run the verb where that code may run, for example in a container without credentials or access to other repositories.

The reviewer is asked once more after its first answer, as somebody who will use the change tomorrow, and a last time for the promise behind a proven check whose claim quotes none; all answers count, and without the second one within 30 minutes the review is `unavailable`. More than 24 findings make the review `unavailable`.

A change that fails on a proven fault gets one fix round, in two more steps. `--fix-round <dir>` reads the evidence of the first check, gives its proven faults to one session and commits the result on top of the merged change; the document's `fix` holds `state` (`fixed`, `none`, or `ticket` when the reviewer doubted the ticket and the session could not fix the fault either, with `why`) and, when fixed, the commit `sha`, which is in the caller's repository without a branch. `--recheck <dir>` with that commit as `--head` runs the whole check again: the head has to be exactly that commit and every earlier proof must now pass. The script of a real run that passed runs again as it was. Nobody reads the fix: the earlier proofs, the real run, the full check and CI decide. A second round for the same evidence is refused.

### merge-audit

`merge-audit --branch <name> --limit <n>` reads the newest `n` first-parent commits, newest first, and audits each non-root commit `C` against its first parent `C^1`. The commit message is the ticket. `run` and `review` run in parallel on separate scratch trees; commits run one after another. The newest commit also gets one `fullFact` run on its tree. A root commit is named in `skipped` and is not audited.

A fact with state `failed` is a fault; `unavailable` is listed separately as `unchecked`, never as clean or as a fault. A tip full check that reports `main is red already` is a fault of the mainline. The JSON result contains the commits, skipped commits, faults, unchecked facts and any report. The verb only prints and records that result: it never merges, comments or pushes.

With `--report`, one issue labelled `merge-fault` is opened per faulty commit unless an open or closed issue already carries `<!-- pi-rukas:merge-fault <sha> -->`. The issue body names the commit sha, the failed fact(s) and their one-line reasons, plus that marker. A commit that only `review` holds something against is labelled `merge-finding` instead: it does not count towards the pause unless somebody changes the label to `merge-fault`. When the number of `merge-fault` issues opened in the last 14 days reaches `.pi/work.json` `mergePauseAt` (1 to 50, default `2`), not counting faults older than the last pause issue, one issue labelled `merge-paused` is opened unless an open pause issue already exists. A person closes the pause issue. `mergePauseAt` is read at the audited tip; with an unreadable or invalid config the first fault pauses, and it is filed in any case. The labels are created when missing. A forge that cannot list issues by label (the tehas backend) cannot report and reads as paused.

`mergingPaused(...)` is the exported fail-closed query used by the lean `land` step immediately before merging: an open `merge-paused` issue, or a forge that cannot be read, means paused, and the PR is left to a person with the reason.

Like `merge-check`, it runs the code of the commits it audits, and reads their messages as tickets, as the calling user: run it only on a branch whose code may run there. On a schedule, run it without `--report` in a container without credentials and save its output; `--from <result.json> --report` then files the faults outside and runs none of that code. Give both calls the same commit id as `--branch` and the same `--limit`: a result that does not cover exactly those commits gives exit **20** and files nothing. The container ran foreign code, so a forged clean result stays possible.

Exit codes are **0** clean, **10** faults, **20** something could not be checked (including an unreadable report forge), **30** crash and **40** bad arguments. `--json` is accepted and changes nothing.

### Planning sessions

A caller that plans without a person at a terminal (#1471) holds the plan as a session over several runs, one turn per run, and asks the operator between them, on an issue for example. The session lives in `PI_ENSEMBLE_PLAN_SESSION_DIR` (absolute), or `<git common dir>/pi-plan-sessions` when it is unset; a caller that makes a fresh clone per turn sets it to a directory it keeps.

| Run | What it does |
|---|---|
| `plan <descriptor> --start [--type <t>] [--context <text>] [--issue <n>] [--template <file>] [--original <file>]` | Starts a session and runs its first turn. `--issue <n>` says the plan is FOR existing issue `n` (see [Planning a session over an existing issue](#planning-a-session-over-an-existing-issue)). `--template <file>` lays the planned body out in the caller's layout; the session keeps the template, so `--resume` takes none (see [A caller's layout for the planned body](#a-callers-layout-for-the-planned-body)). `--original <file>` keeps the person's request verbatim in the body; the session keeps it too (see [The original request in the planned body](#the-original-request-in-the-planned-body)). |
| `plan --resume <session> --answer <file>` | Runs the next turn with the operator's answer, read from `<file>` (at most 20,000 characters). |
| `plan --resume <session> --retry` | Runs the turn again with no new answer, after a failed one. |
| `plan --resume <session> --confirm` | Files the plan the last turn showed. Runs no pipeline stage. |

A turn is a dry run of the /plan pipeline, with the session's descriptor and context and every answer so far, in order, appended to the context. It never files. It ends with one of:

| Exit | `status` | Meaning |
|---|---|---|
| 11 | `question` | The pipeline needs answers before it can draft. `questions` holds them. |
| 11 | `stub-title` | The descriptor produced only a type-word title; nothing was filed. Re-run with a readable descriptor. |
| 12 | `shown` | A plan is drafted: `title`, `spec`, `reviewedDigest`. `questions` holds the open points the gap gate left for the operator (CRITICAL gaps and either/or decisions, with the proposed `resolution`); it can be empty. Answer to change the plan, or confirm. |
| 10 | `duplicate-risk` | The plan looks like a duplicate of open work. Answer to explain, or stop. A plan started with `--issue <n>` is never halted for naming `n` itself — see [Planning a session over an existing issue](#planning-a-session-over-an-existing-issue). |
| 40 | `failed` | The turn failed (`failure.reason`, as for a one-shot run). `--retry` runs it again. |

`--confirm` exits 0 with `status: "filed"`, `url` and `issueNumber`. It files the shown `spec` byte for byte, and only the plan the last turn showed: after an answer, the plan shown before it can no longer be confirmed. A confirm when no plan is shown exits 40 with `error.code: "nothing-to-confirm"`, and an answer after the session filed exits 40 with `"already-filed"`.

A session files once. A second confirm exits 0 with `"alreadyFiled": true` and makes no forge call. The session records that a filing started before it calls the forge, and keeps that record when the call fails, since a failed call may still have created the issue. The next confirm then searches the forge, closed issues included, for issues whose body carries the session's marker (the filed body's last line, `plan-session=<id>`):

- the issue of this plan: it is recorded, and the confirm exits 0 with `"recovered": true`;
- an issue of an earlier plan of the session: exit 40, `error.code: "earlier-plan-filed"` and its `url`; nothing is filed;
- none: the plan is filed;
- the forge cannot be searched or resolved: exit 40, `failure.reason: "filing-unverified"`; nothing is filed and the record stays, so a later confirm checks again.

Every document carries `mode: "turn"`, `status`, `session` (`id`, `turn`) and, after a turn, `text`: one sentence for the operator. Each question is `{ id, question, options, resolution? }`, numbered `q1`, `q2`, …; `options` is empty when the answer is free text. A session that does not exist, or whose record cannot be read, exits 41 with `status: "lost"` and `"lost": true`; it is never replaced by a new one. A run on a session another live run holds exits 40 with `"session-busy"`; a lock left by a run that is gone is taken over (on another host, after two hours). A turn that was killed leaves the session with no result and the earlier plan no longer confirmable; `--retry` runs it again. A session id is a UUID; anything else is a bad argument.

Each turn reads the same inputs as a one-shot run, `PI_ENSEMBLE_EXTRA_IMAGE_DIRS` and `PI_ENSEMBLE_PLAN_ISSUE` included, so a caller passes them on every turn. `--capabilities` lists the flags under `verbs.plan.flags` and the feature as `features.planTurns`.

### Planning a session over an existing issue

A caller that plans FROM an existing issue passes `--issue <n>` on `--start` (the same number the `start_plan_driver` tool takes as `sourceIssue`). The descriptor of such a plan is a near-copy of that issue's own title, and the mechanical inventory and prior-context rows both list that issue verbatim — so without the number, the duplicate-risk child's most confident "duplicate" is the ticket under plan, and the session halts at exit 10 asking the operator to explain a duplicate of their own issue.

With the number, the issue `n` and its own `n-k` split children are never duplicate candidates: they are removed from the risk child's inventory and prior-context views, said so in its prompt, and a HIGH verdict that names nothing but them is downgraded to medium by a deterministic post-filter, so the turn drafts instead of halting. A HIGH that names any other issue still halts at 10 — OPEN or CLOSED, whatever the child's prose said about it — and a plan with no `--issue` behaves exactly as before. The session records the number with the session, so `--resume` needs no repetition, and the drafted body carries a `## Duplicate check — excluded candidates` section naming what was suppressed and on what grounds — the operator always sees what the driver decided, never a silent absence.

The number also brings the issue's text. `--issue <n>` on `--start` and on a one-shot `--dry-run`/`--file` reads issue `n`'s body once and plans from it as operator context, ahead of any `--context`, so the sections it already carries — `## Acceptance criteria`, `Done when:`, `## Out of scope` — hold operator authority in the draft, and an issue that states its criteria does not end `draft-invalid`. A session keeps the body it read at `--start`. A body that cannot be read (no forge, or `gh` fails) refuses the run at exit 40 with `error.code: "issue-unreadable"`, before anything is dispatched.

### A caller's layout for the planned body

`plan --template <file>`, on a one-shot run or on `--start`, lays the planned body out in the caller's layout. Check for `--template` among the plan flags of `--capabilities` before passing it. Without it the default layout applies, byte for byte.

The template is markdown with named slots. A slot is `{{name}}` alone on a line, with a blank line above and below. The slots: `summary`, `size`, `done_when` (`## Acceptance criteria`), `where` (`## References`), `out_of_scope` (`## Out of scope`), `open_questions` (`## Open Questions`), `contract` (the `## Spec (pi-spec v1)` section, **required**), `original` (the `pi-original v1` block of `--original`, bare; empty without it) and `rest` (**required**: every other section the planner writes, in its order, and any named section whose slot the template leaves out). The planner's `> ` notes (the compaction note, the NEVER CLAIM disclosure) go in `rest`, after its sections. A slot with nothing to fill is left out with its line, and a `<details>` fold whose slots are all empty is left out whole. The provenance lines are placed around the whole by the planner: the italic line first and the marker as the last line. The template is filled after the pipeline has drafted and fitted the body, and the final body is checked last: it must hold exactly the live blocks the planner placed, counted both as the contract reader (`parsePiSpec`) and as GitHub reads the body (one `pi-spec v1` block with a contract, none without; one `pi-original v1` block with `--original`, none without), the contract must read back as the one placed and the original whole, or the plan is not shown or filed and the run ends `draft-invalid`. When the planner places no block (an epic, a spike, an omitted contract), its omission line stands in the `contract` slot.

With a contract, the prose follows it, so what a person reads and the folded contract never differ. `done_when` is rendered from the contract's criteria, one bullet each with the same text, its markup escaped as the summary's is; the status notes of the drafted section (its lines that start with `_`, outside fenced code) stay, and drafted criteria the block does not hold are counted, not listed. `summary` is `## Summary` with the contract's `problem` as plain text (its markup escaped, `<` and `&` as entities, in a code span too, where they show as `&lt;` and `&amp;`, so it cannot open a section, hide words in a comment or open or close a fold; every format character, such as bidi controls, zero-width characters and joiners, and the line and paragraph separators are stripped, so an emoji joined by a zero-width joiner shows as its parts) and nothing else: a drafted `## Context & motivation` or `## Summary` is dropped, and the summary is there also when the draft has no context section and the problem is the title. `size` is `Size: small`, `medium` or `large`, from the contract's `S`, `M` or `L`. Without a contract (an epic, a spike, an omitted block) `summary` takes `## Context & motivation`, `done_when` the drafted section, and `size` stays empty. A heading the planner drafted twice is written once, with the repeat's lines under the first, and a heading with nothing under it is left out. Before the prose is read, every CR (a CRLF or a lone CR, which GitHub reads as a line break) becomes LF, and every format character, line or paragraph separator and NUL is stripped from it, fenced code included. In every drafted section, wherever it lands, each `<` outside fenced code blocks is written `&lt;`, code spans included, so the prose forms no HTML: no block, comment, `<details>` fold or tag, and nothing that hides a fence. `&` stays as written, and so do the lines of a fenced block. `<` in a code span, after a backslash or in an indented code block shows as `&lt;`, and an autolink in angle brackets loses its brackets. The planner's `> ` notes are escaped the same way. The fold markup the template carries is not touched. Nor are the machine parts: the `original` block keeps the text exactly as handed and the contract its JSON, neither escaped nor checked as prose; every fence line in the drafted prose whose info string starts with `pi-spec` or `pi-original`, at any depth (in another fence, a quote or a list item, with backticks or tildes, with or without `--original`), is renamed to its `-example` form (`pi-spec v1-example`, `pi-original v1-example`) before the prose is read, so only the planner's blocks carry the live labels. A drafted line that holds, anywhere on it, a run of three or more backticks or tildes followed later on the same line by a backslash `\` or an ampersand `&` is refused, with the line named, wherever the run stands: on a fence line at any depth, after a footnote definition's label (`[^1]: ```pi\-spec v1`, `[^1]: ````pi&#x2d;original v1 …`), or in a sentence. GitHub decodes backslash escapes and entity references in an info string, a footnote's fence included, so such a label (`pi\-spec v1`, `pi&#45;spec v1`) could be live there, and the planner decodes nothing. A code span written with such a run in a sentence (`run ```make && make test``` now`) is refused too; that is accepted by design: write it with one or two backticks. The rule holds inside a fenced code block as well: a line of code there such as `out.write("```\n")` or `echo '```' && make` is refused, because the check does not depend on where a fence begins or ends; build such a run from pieces (a variable, a repeat) or describe it in words. The plan is not shown or filed, and the run ends `draft-invalid`. So is a drafted line that, after the renaming, still holds anywhere on it a run of three or more backticks or tildes followed (after optional spaces) by `pi-spec` or `pi-original` not in the `-example` form: GitHub opens a fence on a footnote definition's own line (`[^1]: ```pi-spec v1`), which the renaming does not take, so such a line is refused, with the line named, and so is a sentence that mentions such a run (`write ```pi-spec v1 blocks`): write the label without the run, or in its `-example` form. The final check counts a fence on a footnote's line as GitHub reads it too. Every fence that is placed is then read by its info string as written, by the planner and by GitHub alike; `rust`, `~~~ text` or `c++` are placed as they are. Before any part is placed, each prose slot is checked for a fence it leaves open, read as GitHub reads it (a backtick fence whose info string holds a backtick opens none, and a closing line carries nothing but spaces and tabs after its run); for an indented fence, such as a list item's, that holds a line indented less or a fence run indented four spaces or more, or whose closing line is indented less than its opening line, which a list can end or close elsewhere; and for a fence run on a list item's or a block quote's line (after `- `, `* `, `+ `, `1. `, `1) ` or `>`) or indented four spaces or more outside a fence, which opens a fence inside that item or quote. Such a plan is not shown or filed, and the run ends `draft-invalid` with the slot named. A fence in a list item is placed when it opens on a line of its own, indented, and its lines and closing line are indented as much. The `&lt;` adds three characters a `<`, which the fitter's reservation does not hold; a body then over the filing budget is filed as any such body is.

The fitter holds the template's whole text back from the body budget, as it does the provenance lines and the block, so the filled body fits the forge's limit. A body that is still over the filing budget is filed as any body is: as the compact description, in the default shape, with the full body in an overflow comment.

The template is an allow-list. After each CRLF becomes LF, every line must be one of these, or the template is refused (exit 40, `bad-arguments`, nothing planned):

- A slot line: `{{name}}` alone, a known slot, with a blank line (or the template's start or end) right above and below it.
- A fold line, whole, with no leading whitespace (trailing spaces are ignored), in lower case: `<details>`, or `<details` with the attributes `data-pi="..."` and `data-id="..."` (each at most once, values of `a-z`, `0-9` and `-`) and `>`; `<summary>text</summary>` with no `<` in the text, inside a fold; or `</details>`. Opens and closes balance and nest.
- A blank line.
- A plain text line: no `<` anywhere, no slot inside it, and not starting, after up to three spaces, with `>`, `#`, ` ``` `, `~~~`, `-`, `*`, `+`, `=`, `|`, or digits and `.` or `)`; nor with four spaces (indented code).

So the template opens no comment, HTML block, fence, quote, heading, list or table that could hide or swallow the slots below it. A lone CR (markdown reads it as a line break), a BOM, and any control or format character (a tab, a bidi control, a zero-width character) are refused anywhere. So is a run of three or more backticks or tildes anywhere on any line, wherever it stands: GitHub opens a fence on a footnote definition's own line (`[^1]: ```pi\-spec v1`) and decodes its label, and a layout needs no fence. Two backticks or two tildes in plain text are fine. The template is also refused when it lacks the `contract` or `rest` slot; names an unknown slot or repeats one; puts a prose slot above `contract` or `original` (the machine parts stand above all prose, and may be folded); has a line that starts as one of the planner's notes (`> Compacted to fit`, `> **NEVER CLAIM filter disclosure**`); or is over 20,000 characters.

The template's SHA-256, over its UTF-8 text with each CRLF as LF (a lone CR is refused, so every line break is LF), is part of the `reviewedDigest`, so `--file --reviewed-digest` with another template does not file the reviewed body.

### The original request in the planned body

`plan --original <file>`, on a one-shot run or on `--start`, hands over the person's request as it was approved. Check for `--original` among the plan flags of `--capabilities` before passing it. Without it nothing changes.

The planned body keeps the text verbatim in a fenced block of its own, above all prose: the info string is `pi-original v1 id=<id> sha256=<hex>`, and the fence is a run of backticks longer than any run of backticks in the text (at least four), so nothing in the text, a pasted `pi-spec v1` fence included, can close it or open a second contract. The planner mints the id (`req-<issue>-1` with `--issue`, else `req-<session>-1` in a session, else `req-<first 12 hex of the hash>-1`; only `a-z`, `0-9` and `-`), never from caller text. The SHA-256 is over the UTF-8 text with every line break as LF (a CRLF and a lone CR are line breaks, as in CommonMark), exactly as handed otherwise; the block's content is that text. The contract names the block: `"original": {"id": "<id>", "sha256": "<hex>"}`. With no template the block follows the contract, folded in `<details data-pi="original" data-id="<id>">`; a template must have an `{{original}}` slot, which takes the bare block. A `pi-original v1` fence in the drafted prose is renamed `pi-original v1-example`, so the body holds one. The final body is read back for exactly one `pi-original v1` block whose text hashes. The hash is advisory: whoever edits the body can edit it.

The original is never cut. The fitter holds its folded width back from the body budget, and a filing over the byte budget files the compact description with the whole body, the original whole and with the same label, as its overflow comment. The NEVER CLAIM check skips that one block, the one whose label carries this run's hash and whose text hashes to it: it is the person's text, not a claim the plan makes. Without `--original` it skips nothing. An original whose folded section (the `<details>` fold, the fence and the text) is over 16,384 characters is refused before planning (exit 40, `bad-arguments`), so the body always has room for it beside the widest template and the contract. Its SHA-256 is part of the `reviewedDigest`.

## The four contracts

The headless runner's contract with its caller is four independent surfaces, each versioned:

| Contract | Version constant | Module | Description |
|---|---|---|---|
| Exit codes | `EXIT` object (`exit-code.ts`) | `extension/src/headless/exit-code.ts` | The process exit code. 8 named values: `merged` (0), `handoff` (10), `unchecked` (20), `clarification` (11), `shown` (12), `crash` (30), `refused` (40), `lost` (41). `shown` and `lost` come only from `plan` turns; `unchecked` is used by `merge-audit`. |
| `--json` result schema | `RESULT_SCHEMA_VERSION` (5) | `extension/src/headless/result.ts` | The JSON document on stdout when `--json` is used. See below. Its `cap` values come from a published vocabulary (`extension/src/headless/caps.ts`). |
| NDJSON progress | `NDJSON_VERSION` (1); stable subset `NDJSON_STABLE_VERSION` (1) | `extension/src/headless/ndjson.ts` | One JSON object per line on stderr. Every line carries `v` (1), `kind`, `at` (ISO-8601). Driver event lines additionally carry `issue` and `key` (idempotency key `<issue>:<index>:<at>`). Only a declared subset of kinds is stable; every other line is marked `unstable: true`. |
| Capabilities | `CAPABILITIES_VERSION` (5) | `extension/src/headless/capabilities.ts` | The JSON object `--capabilities` prints. See below. |

### Exit codes

| Code | Name | Meaning |
|---|---|---|
| 0 | `merged` | Merged, or completed with nothing to merge |
| 10 | `handoff` | Handoff for any cap other than the clarification caps, awaiting-human-merge, or lean's `review-incomplete` (a `ready` PR whose newest review did not finish on the head it stands on — the same exit, a different cap) |
| 11 | `clarification` | Handoff whose cap is `intent-park` or `explore-needs-clarification`, or a `plan` refusal whose `failure.reason` is `stub-title` (the descriptor produced only a type-word title; nothing was filed) |
| 12 | `shown` | `plan` turns only: a drafted plan waits for the operator's confirm ([Planning sessions](#planning-sessions)) |
| 20 | `unchecked` | `merge-audit` could not establish a fact or complete its requested forge report |
| 30 | `crash` | The driver threw, or interrupted by the runner's own `--timeout`, or a cycle left running after the driver returned, or the runner process died without writing its result. A child the supervisor had to **kill** (a signal) or could not start is a crash whatever it printed: a dead process's own document is never forwarded. For the lean verbs this is also the code a projection answers with when the run's `.pi/lean-state/` record is non-terminal or unreadable, and when one issue carries records of both engines. |
| 40 | `refused` | Refused to start (claimed by a live cycle, `needs-human-attention` without `--restart`, a third identical park (`cap: repeat-park`, #1743), bad arguments, unknown flag); for `plan`, any filing failure other than `stub-title`, including `draft-invalid`, whose `failure.detail` names the Acceptance-criteria sources it tried — the `ACCEPTANCE CRITERIA` directive block, the `Done when:` / `Acceptance:` outcome heading with bullets (#1855), and the chartered `test-surface` angle |
| 41 | `lost` | `plan` turns only: the session to resume does not exist |

The lean `work` / `work-lean` verb publishes the set **{0, 10, 11, 30, 40}**: its three terminal engine codes, the crash the verb reports when the run threw, and the refusal. The classic driver's signal meanings 20 and 21 left the published set when the driver was deleted (#2950): 20 is now `merge-audit`'s `unchecked` code, while 21 remains unpublished. An interrupting signal reaches a lean run's children the way any child's does and the run answers with its own code.

A `provider-unavailable` park on a `work` cycle (#1243 — the model endpoint, not the code) reports `issues[].failure.kind: "provider"` and exits as `handoff` (10): nothing was cut off and the handoff was delivered, so the host's contract for a park the endpoint caused is the handoff code, and a host re-queues on the failure kind. A lean run has no classic state file to resume — the lean record answers from the state the machine reached, and `--restart` supersedes a terminal one ([`--restart` for hosts](#--restart-for-hosts)).

A legacy `.pi/work-state/` record a pre-#2950 run left behind has no engine that reads it any more: a signal-interrupted legacy record answers `crashed`/30 like any mid-flight record, and `issues[].driver` says `classic` on the projection so the host can tell an orphan apart from a run.

### `--json` result schema (v4)

With `--json`, stdout carries exactly one JSON document:

```json
{
  "schemaVersion": 4,
  "buildCommit": "d39f8731f34d…",
  "buildVersion": "0.12.79",
  "exitCode": 10,
  "issues": [
    {
      "issue": 42,
      "status": "handoff",
      "cap": "verify-failed:develop",
      "failedStep": "develop",
      "failure": {
        "kind": "verify",
        "step": "develop",
        "message": "verify command exited 1: 2 tests failed",
        "evidence": "verify command exited 1: 2 tests failed\n…"
      },
      "branch": "feature/issue-42-foo",
      "prNumber": 99,
      "prUrl": "https://github.com/owner/repo/pull/99",
      "usage": {
        "input": 812000, "output": 41000, "cacheRead": 2900000, "cacheWrite": 0, "cost": 3.12, "turns": 214, "toolCalls": 388, "toolErrors": 12, "dispatches": 9,
        "byRole": {
          "developer": { "input": 640000, "output": 33000, "cacheRead": 2400000, "cacheWrite": 0, "cost": 2.5, "turns": 170, "toolCalls": 301, "toolErrors": 9, "dispatches": 4 },
          "…": { }
        }
      },
      "resumable": false,
      "stateFile": "/path/to/.pi/work-state/42.json",
      "durationMs": 42000,
      "steps": [
        { "step": "explore", "startedAt": "…", "endedAt": "…" },
        { "step": "plan",    "startedAt": "…", "endedAt": "…" }
      ],
      "handoff": {
        "channel": "forge",
        "marker": "<!-- pi-rukas:handoff issue=42 cap=verify-failed:develop -->",
        "body": "<!-- pi-rukas:handoff issue=42 cap=verify-failed:develop -->\n## …",
        "bodyFile": "/path/to/handoff-comment.md",
        "commentUrl": "https://github.com/owner/repo/issues/42#issuecomment-1",
        "labelApplied": true
      },
      "exitCode": 10
    }
  ],
  "resources": { "host": { … }, "budget": { … }, "limits": { … } }
}
```

| Field | Present | Meaning |
|---|---|---|
| `schemaVersion` | always | `RESULT_SCHEMA_VERSION`. Version 2 (#1326) added `schemaVersion`, `buildCommit`, `buildVersion`, `failedStep`, `prUrl`, `usage` and `resumable`. Version 3 (#1327) added `parkReason` and `handoff`. Version 4 (#1384) renamed the cap `wall-clock` to `lens-review-timeout` (see [the `cap` vocabulary](#the-cap-vocabulary)). Version 5 (#1560) renamed the cap `developer-timeout` to `spawn-backstop` and added the template `child-timeout:<step>`. |
| `buildCommit` | always | The full 40-hex commit the running build was made from (the image's baked `.pi/pi-rukas-commit`, else the HEAD of the pi-rukas checkout), or `null` when nothing records it. Never anything else, so a host can safely run `git merge-base --is-ancestor <fix> <buildCommit>` when it is non-null. |
| `buildVersion` | always | The release version of the running build (`extension/package.json`). |
| `issues[].status` | always | `merged`, `handoff`, `aborted` (a lean `not-ready` run) or `not-started`. The classic engine's `running` and `interrupted` rows died with it (#2950): a lean run's status is the machine state its record reached. |
| `issues[].cap` | when a cap was hit | The last cap the cycle hit, from the published vocabulary (below). It can be set on a `merged` result too (a cap the cycle recovered from), so a host reads `status` and `exitCode` for the outcome and `cap` for the reason. A cap recorded by a step that a signal then cut off is not reported (see [Exit codes](#exit-codes)). |
| `issues[].parkReason` | when `cap` is `intent-park` or `plan-spec-mismatch` | Why the cycle parked. Intent parks: `underspecified`, `contradicted-by-code`, `already-implemented`, `too-large`, `premise-unsound`, `unresolved-critical-open-point` or `blank-issue-body`. Plan parks (#1743): the plan verdict — `no-calls`, `all-refused` or `uncovered-deliverables`. |
| `issues[].handoff` | once the cycle emitted a handoff | `channel` (`forge` or `host`, see [Handoff channel](#handoff-channel)); `marker`, the machine marker that is the first line of the body; `body`, the full handoff markdown, taken from the driver's record of this cycle (never re-read from the file); `bodyError` (`not-recorded`) in place of `body` when the cycle recorded none; `bodyFile`, a path for a person; `commentUrl`, the comment pi-rukas posted (forge channel; absent on a host-channel park, which posts nothing); `labelApplied`, whether `needs-human-attention` was verified on the issue (lean never labels a PR); `labelReason`, the bounded forge reason when the issue label leg failed; `labelSkipped` (`host-channel`) on a host handoff, where that label is the host's to apply, so `labelApplied: false` is a decline and not a failed post (#1696); `repeat` (`{count, firstAt, marker}`) when this park repeats one already recorded — see [Parks for hosts](#parks-for-hosts). |
| `issues[].failure` | when `cap` is set and the cycle did not merge | Why the cycle stopped on `cap`, as stable fields (#1367, added in this release). See [The `failure` object](#the-failure-object). |
| `issues[].failedStep` | when the cycle did not merge and started a step | The step it stopped in: the step a `<template>:<step>` cap names (`verify-failed:`, `verify-timeout:`, `verify-env:`, `verify-baseline-red:`, `pr-not-open:`, `step-failed:`, `driver-crash:`), else the last step started before the cap, else the last step started. It names where the cycle stopped, not necessarily a failure: for `awaiting-human-merge` it is the last step the cycle ran (e.g. `ci`). |
| `issues[].branch`, `prNumber`, `prUrl` | when known | `prUrl` is present only when unambiguous: the PR URL the driver recorded (its handoff comment on the PR), else one built from the project's git remote when there is exactly one remote, the forge is GitHub or GitLab, and the web address is certain (an `http(s)` remote, or ssh to github.com / gitlab.com, or ssh to the host the project names in `.pi/forge` — the host is taken from there and the remote's ssh port is never used as the web port; GitLab subgroups and explicit https ports are kept). A remote whose host nothing declares (an ssh alias, for instance) leaves it ambiguous even when `.pi/forge` names some other host. The depth bound is the remote parser's, not this field's: this address is built from the remote's raw path, so a project nested past the depth the parser accepts still gets its URL while the forge and target seams that go through the parser read no repository. Otherwise only `prNumber` is set. |
| `issues[].usage` | when a state existed | Tokens, cost and turns summed over every dispatch the cycle recorded (`dispatch-completed`, `dispatch-failed` and `dispatch-failed-provider` events), and the dispatch count. It covers the current cycle only: `--restart` discards the state, so earlier cycles' cost is not included. `usage.byRole` (#1368, added in this release) holds the same seven numbers per dispatch `role` (the `role` on the `dispatch-*` events, e.g. `developer`, `adversarial`), summed over the same dispatches, failed ones included, so its rows add up to the total. `toolCalls` and `toolErrors` (`features.usageTools`) count the tool calls the cycle's children started, a codemode script's nested calls included, each once, and those that ended in an error; both are summed the same way. A child with no usage report never ran and adds none. When any counted dispatch has no tool counts (a result rebuilt from disk), the field is absent in that row and in the total: unknown, never a low number. `cost` is the provider's billed figure where Pi (1.5 or later) reports one and the catalog estimate otherwise; `costFromProvider` (`features.usageCostFromProvider`) is `false` when any counted dispatch's cost was an estimate, `true` when every dispatch that carries Pi's mark was billed, and absent when none carries one (Pi before 1.5). A dispatch with no mark (a zero-cost row, or one recorded before the field) neither confirms nor denies. |
| `issues[].localVerification`, `issues[].localVerificationNote` | `work-lean --unprepared draft` only, in a repository with no verify settings | `not-configured`, and the sentence the PR and the report carry. The run has no merge path: `prState` is `draft`, or `none` when no PR was opened. |
| `issues[].callerCommands` | `work-lean` only: the run was created with test commands | `used` and `ignored`, the names of the options that apply and of those the base commit already answers. A start that gives other commands than its run was created with is refused at exit 40, and that document carries `callerCommands.differ`, the options that differ. |
| `issues[].ready` | `work-lean` with `lean.direct: "attempts"` only | `verdict` (`yes`, `no` or `could not verify`), `reasons`, `pick` (the published attempt, absent when there is none) and `attempts`, one row per session: `n`, `ran`, `changed`, `sound`, `passed`, `failed`, `errors`, `tokens`. See [Independent attempts](lean.md#independent-attempts) |
| `issues[].mergePermission` | `work-lean` only: the caller stated `--merge`, or `land` answered | `caller` is `allowed`, `never` or `not stated`, as the run record holds it: a resume can change it to `never` and to nothing else; `land` is the landing's sentence, which names the source that granted or refused. |
| `issues[].driver` | when an engine ran (`features.usageTools`) | `lean` for `work` and its identical second key `work-lean` — the engine that ran, which is what a host switches on, not the verb name it typed. On a crash projection it says which record the projection read: `lean` for one it read from `.pi/lean-state/` (including a lean record it could not parse, which is a crash and not an absence); `classic` appears only on a projection of a legacy `.pi/work-state/` record a pre-#2950 run left behind. Absent only where no record of either engine exists (the `not-started` answer) and on a refused start. |
| `issues[].resumable` | always | `false` on every answer a live engine writes: the lean engine's record answers from the state its machine reached, and `--restart` supersedes a terminal record ([`--restart` for hosts](#--restart-for-hosts)). The classic driver's resume — an interrupted or mid-flight state file re-entered without `--restart` — died with the driver (#2950). Always `false` on a refusal (exit 40: another live process owns the cycle, so a re-run is refused again until it ends). |
| `issues[].continuedPr` | when a `--continue-pr` cycle reached the branch step | The PR it continued (#1468): `number`, `headRefName`, `startHeadSha` (the PR head when the run started) and `mainlineSha` (the mainline commit merged into it). See [`--continue-pr` for hosts](#--continue-pr-for-hosts). |
| `issues[].stateFile` | always | A path for a person to inspect. Not a host contract: see below. |
| `issues[].questions` | exit 11 only | The clarification questions, numbered `q1`, `q2`, … The projection replaces each whole worktree path the handoff removed with `(a worktree the handoff removed)`. |
| `issues[].diverged` | on divergence | The in-memory and on-disk states disagreed; the exit code is 30. |
| `resources` | always | The host budget and the parallelism limits the run chose (#1325, added in this release). See [Resource report](#resource-report). |

An optional top-level `error` (`{ code, message }`) is present when the runner detected a divergence (e.g. `state-diverged`) or another runner-level failure.

**A runner that dies still answers (#1591, #2836).** `work` / `work-lean` run as children of a small supervisor process that holds their stdout and writes the crash document with its own projection. If the child exits without writing a result — Bun aborts natively when it cannot create a thread, for example at a container's `pids.max`, and no handler runs on such an abort — the supervisor writes the document itself: `error.code: "crash"`, a message naming the signal or exit code, exit 30, and each issue projected from **whichever engine record it holds** — a legacy `.pi/work-state/` record from a pre-#2950 run, or a `.pi/lean-state/` record. For a lean issue that means: a record whose state is terminal (`landed`, `handed-back`, `not-ready`) answers with its own code (0, 10 or 11) as a normal lean `issues[]` entry; a record that is not terminal — the write-ahead a kill leaves mid-step — is `crashed`/30 with `issues[].failure.kind: "crashed"` and `issues[].driver: "lean"`; a record that cannot be read at all (garbage JSON, or one the loader's schema check refuses) gets that same crashed/30, because an unreadable record is evidence a run existed and never evidence none did; and an issue with a classic record AND a lean record is crashed/30 naming both paths, because a projection that silently picked one would report a verdict about a run it did not read. An issue with no record of either engine keeps the published answer: `status: "not-started"`, exit 30, and no `driver` key, since nothing says an engine ran. The classic side keeps its own older answer for the same situation — a classic read that fails for any reason other than `ENOENT`/`ENOTDIR` (garbage JSON, `EISDIR`, `EACCES`, I/O) is still a classic record and is projected `not-started`/30 — because the classic projection has never been able to say more about bytes it cannot parse, and a projection reports what its own file says; the code is 30 either way, so what a host does next does not depend on the word. Absence is the same pair of errnos on both sides: `ENOENT` and `ENOTDIR` (nothing at the path, or a parent that turned out to be a regular file) mean no record, exactly as the lean reader's `loadRun` reads them, so a classic path under a regular file is an issue that never started rather than a collision with a record that does not exist. A cycle that had opened its PR still reports `branch` and `prUrl`. A result is only what a **normally exited** child printed: a child that printed a document and then died by a signal (or failed to start) is reported as `crash`/30 with its signal message, not as the outcome its bytes claimed, and only the lines the child printed before its document are forwarded — in `--json` mode that is nothing, so a stray byte never reaches the host; in text mode it is exactly the human summary and error line, which the host is promised (#1866). stderr is passed through untouched. `PI_ENSEMBLE_HEADLESS_SUPERVISED=1` runs the verb in-process without the supervisor. The lean verb's own refusal (exit 40) and its own crash answer are the run's, not the supervisor's: they survive the supervisor with their own code rather than being rewritten as crash/30.

`resources` (#1325, added in this release; an additive field, so no schema bump) is the host budget and the parallelism limits the run chose — see [Resource report](#resource-report). `failure` (#1367), `usage.byRole` (#1368) and `continuedPr` (#1468) are additive fields too, so they need no schema bump; a host detects them with `features.failureReason`, `features.usageByRole` and `features.continuePr` in `--capabilities`. `issues[].handoff.labelReason` is additive as well, and a host detects it by its presence.

### The two-tier composition

`docs/troubleshooting.md` is the home of the *symptom* (an empty `--json` result, a run that
never answered); this is the *contract* those tiers give a host. The work path -- `work` /
`work-lean` (`headless/lean-run.ts`) -- runs the same two tiers in the same order:

1. **The supervisor** (`headless/supervise.ts`, #1591) -- unless
   `PI_ENSEMBLE_HEADLESS_SUPERVISED=1` says this process is already the supervised child. It
   spawns the verb as a child of the same CLI with the **same verb name** -- a `work` child
   re-enters the lean composition; a re-spawn that
   named another verb would be a second entry point, not a retry -- holds that child's stdout,
   and answers for it when it dies without writing a result. The crash projection reads
   whichever record the issue's engine wrote -- `.pi/work-state/` or `.pi/lean-state/`
   (#2836), the record itself deciding the engine and `issues[].driver` reporting it:
   a terminal lean record answers with its own code (0 / 10 / 11), a non-terminal or
   unreadable one answers `crashed`/30, an issue with both records answers
   `crashed`/30 naming both paths, and an issue with neither keeps the answer the
   published contract gives: the existing `not-started` answer at exit 30, with no
   `driver` key. A record's engine is decided by which file is there, and "is
   there" is the same errno pair on both sides — `ENOENT`/`ENOTDIR` are absence,
   any other failed read is a record.
2. **The result guarantee** (`headless/ensure-result.ts`, #1863) behind the one work-path stdout
   writer (`headless/work-path-stdout.ts`) -- ALWAYS in this process, in both arms of both verbs:
   the supervisor's child has `SUPERVISED_ENV` set, so it runs the guarantee rather than starting
   another child.

The properties a host can build on, whatever the verb:

- **A `--json` host gets exactly one document** -- the run's own when the run answered, otherwise
  the projection the supervisor or the guarantee wrote. A run whose answer cannot be read is
  treated as a run that never printed one (`crash`/30), never as an empty success.
- **Stray bytes never reach it.** Anything a run put on the stream around its document is
  rerouted as an NDJSON v1 `log` line on stderr (#1370).
- **The document always carries its own `exitCode`**, and the process code is that code -- the two
  cannot disagree, with one exception: the plain shared refusal (`error` alone, exit 40), whose
  document names the fault and whose code is the process's. The documents this ticket's builders
  write (the answered run, the multi-issue refusal, the verb's own crash) also carry
  `schemaVersion`; the wedge and supervisor-crash projections predate the ticket and are read by
  their `error.code` instead, which the supervisor accepts either way.
- **A wedge cannot hang the CLI** (#1863). If the engine never settles, the guarantee writes the
  `driver-wedged` document (its own `exitCode` 30) and returns 30. The wait on the engine
  itself has an inner bound (6 hours by default, deliberately with no operator-facing knob --
  a caller that could lower it could make a merely slow cycle report `driver-wedged`; see
  [troubleshooting.md](troubleshooting.md#a-headless-run-exits-30-with-no-handoff-1863)).

### The `failure` object

`issues[].failure` is the reason behind the result's `cap`, so a host never reads the unstable `dispatch-failed` / `dispatch-failed-provider` lines or the cap's prose to tell a provider outage from a real failure. It is present when the cycle hit a cap and did not merge.

| Field | Present | Meaning |
|---|---|---|
| `kind` | always | A coarse class, from `contracts.resultSchema.failureKinds` in `--capabilities` (below). |
| `step` | when known | The step it belongs to, the same as `failedStep`. |
| `role` | when a dispatch failed, or a guard cap names one | The failed dispatch's role (or the role a `loop-detected` / `token-budget` cap killed). |
| `cause` | when a dispatch failed | The driver's root-cause reading of the failed dispatch, the one its retry router acts on: `provider-severed`, `rate-limited:429`, `rate-limited:burst`, `rate-limited:quota-window`, `rate-limited:quota-terminal`, `provider-model-unavailable`, `self-killed:<timeout\|inactivity\|tool-inactivity\|abort\|loop\|token-budget\|plan-timeout\|no-progress>`, `crashed` or `crashed-unknown`. Additive: show an unknown one to a person. |
| `message` | always | One plain-text sentence, at most 500 characters: the failed dispatch's cause in words, else the first line of the cap's evidence, else the cap. The projection replaces each whole worktree path the handoff removed with `(a worktree the handoff removed)`. |
| `providerMessage` | provider failures | The provider's own error message, at most 1000 characters. |
| `errorTail` | process failures | The end of the failed child's output, at most 2000 characters. |
| `killCause` | when pi-rukas ended the child | `timeout`, `inactivity`, `tool-inactivity`, `abort`, `loop`, `token-budget`, `plan-timeout` or `no-progress` (only when `PI_ENSEMBLE_PROGRESS_SILENCE_MS` is set). |
| `exitCode` | when the failed child exited | Its exit code (`null` when killed by a signal). |
| `evidence` | when the cap recorded some | The cap's evidence, at most 2000 characters. Plain text for a person; do not parse it. The projection replaces each whole worktree path the handoff removed with `(a worktree the handoff removed)`. |

Every text field has secrets redacted before it is cut to its bound.

**A reviewer ended for repeating one message is not a kill (#2943, added in 1.1.1).** A reviewer child that holds ONE unchanged assistant message for `PI_ENSEMBLE_REVIEW_REPEAT_STEER_TURNS` turns (integer, default `60`, scope `cycle`) gets one advisory steer demanding a report from what it has already read; if it keeps holding that same message for `PI_ENSEMBLE_REVIEW_REPEAT_KILL_TURNS` **further** turns (integer, default `60`, scope `cycle`), pi-rukas ends it — with the shipped pair, at 60 + 60 = **120 unchanged turns**. Its end is recorded on the dispatch's `boundedPartial` and never in `killCause`, because the findings the child already filed must not read as a failed child: a six-pass lane that filed findings there still counts as reviewed, and a lean proof review ended there is `review-incomplete` with the bound named on the step's reason — never a pass, never an unexplained no-verdict. A value that is not a whole number of turns from `1` up is traced by name and reads as the default; `PI_ENSEMBLE_DISPATCH_CAPS=0` turns the bound off, and it bounds reviewer children — the lean direct proof reviewer counts as one by seat. Rule: `review-repeat-detector.ts`, `spawn-repeat-bound.ts`; the full rule: [configuration.md](configuration.md#environment-variables).

On an `intent-park` (#1561), `message` names the park reason and the evidence the park rests on, e.g. `intent-park (already-implemented): PR #12 (MERGED) — …` or `… commit 58c2bf4 — …`; `evidence` adds the resolver's decisive rows and rationale. A cited PR's state is read from the forge (`state not read` when it could not be). When an `already-implemented` park rests on an OPEN PR, the message says the work is awaiting review in that PR rather than that the issue is done.

A failed dispatch is read only for the caps a failed dispatch causes (`step-failed:<step>`, `adversarial-infra-failure`, `provider-unavailable`, `spawn-backstop`, `review-incomplete`, `loop-detected`, `token-budget`, `plan-timeout`): the last `dispatch-failed*` event between the start of the stopped step's last run and the cap. Usually its kind wins over the cap's — except for `provider-unavailable` and `develop-child-crash`, whose kind comes from the cap even when a failed dispatch exists to explain them. For `provider-unavailable` that matters on a multi-attempt outage: the cap is only chosen when the dispatch that ENDED the step was itself severed by the provider or hit a short-burst 429, and a rung of the ladder that died of something else must not relabel the park.

| `kind` | Meaning |
|---|---|
| `provider` | A dispatch stopped on a provider error: an outage, a 429, a spend cap, an unknown model (`cause` says which). The case a host may retry later on its own. |
| `timeout` | A time bound ended it: a child killed for time or silence, `verify-timeout:<step>`, `child-timeout:<step>`, `spawn-backstop`, `plan-timeout`, `lens-review-timeout`, `deadline`. |
| `guard` | pi-rukas ended the child on a guard: a loop, the token budget, an abort. |
| `process` | The child process failed with no structured cause (a dispatch cap with no failed dispatch recorded is `process` too). |
| `crashed` | Classic: `develop-child-crash`, a develop child's engine died mid-pass and left uncommitted work. Lean: a step handler threw (`error`), or the run left a `.pi/lean-state/` record that never terminalized -- including one whose bytes cannot be read -- and the supervisor or the wedge projection answered for it (#2836). For a lean `review` throw, `message` is the step's recorded `reason` and begins `handler error at review: ` ([#2745](https://github.com/trail-openers/pi-rukas/issues/2745)); before, it was the bare thrown message. Not the dispatch `cause` of the same name. |
| `verify` | The verify gate ran and judged the code red: `verify-failed:<step>`, `verify-baseline-red:<step>`, `integration-verify-failed`, `consolidated-verify-consolidation-created`. |
| `environment` | `verify-env:<step>`: the system refused to start a process, so the gate never ran. |
| `forge-refused` | `push-refused:<step>` (#1439, #1702, #2393): the FORGE refused the push — GitHub push protection (GH013) flagged the ref's content, a repository rule or branch protection (GH013, GH006, a declined hook) refused it, or the branch moved (non-fast-forward, failed lease). The verify gate never judged it, and nothing published. Not re-queueable: the same ref earns the same refusal, so a host must treat this as the `cap` case (a person acts) even though something did fail. `evidence` carries the refusal text with the allow-the-secret URLs. |
| `driver` | `driver-crash:<step>`: a driver step handler threw. |
| `setup` | `work-lean` only: the **repository** cannot run lean, so `ready` refused it before the issue body was read and before any model call — `.pi/work.json` absent at the run's base, unreadable or invalid there, setting no `verify.test`, naming a roster that can get no JUnit report (`verify.roster is unset and verify.test is not pytest …`), or a `verify.roster` whose report path lies outside its tree (`verify.roster writes its report to …`). The run ends `handed-back` at exit **10** with no `cap`, runs no reporting step and posts nothing on the issue (on either `PI_ENSEMBLE_HANDOFF_CHANNEL`), and `message` names the fault. No issue cause ever carries it: an unreadable issue, a missing block (`no-spec`) or a malformed `pi-spec v1` block and a contract that fails readiness stay `not-ready` at exit 11, a failed derivation stays a handback, and a base that is not a commit stays the `not-ready` mainline rule. A git read of the config that fails (a timeout, a spawn failure) is not a setup answer: it hands back as a crash (`crashed`). The record is terminal like any other, so a retry after fixing the repository needs the run's `.pi/lean-state/<issue>.json` removed first, or it replays the stamped `setup` result. A host that sees this kind stops the repository's queue: since #2950 there is no other driver to fall back to, and the fault is the repository's config, not the ticket. — stable through 0.15.x. |
| `no-spec` | `work-lean` only: the **issue** carries no `pi-spec v1` block and the run derived none — under `lean.specIntake: "require"` (the default), or a blank body in either mode. `ready` refuses it before any model call. The run declines `not-ready` at exit **11** with no `cap`, and `message` starts with `no pi-spec v1 block`. When the plan driver filed the ticket without a block, its `pi-spec block omitted: …` line follows (the first line of the body that starts so, one inside an HTML comment included), as inert text. The `decline` step reports it: see [Bad tickets for hosts](#bad-tickets-for-hosts). "No block" is the parser's verdict (`parsePiSpec` in `lean/spec.ts`): no CLOSED fence — backticks or tildes, indented at most three spaces, not inside another fence, its closing line nothing but the run and spaces or tabs — whose info string trims to exactly `pi-spec v1`. So a malformed shape the parser cannot find as a block carries it too: a `pi-spec v1` fence that never closes (a truncated body), an opener with anything after the info string (`pi-spec v1 draft`), a fence indented four or more spaces, or one nested inside another fence. A block the parser does find but cannot accept — empty, not valid JSON, failing the schema, or two blocks — never carries it, nor does an unreadable issue or a contract that fails readiness; those decline with no `failure`. Under `derive` a non-blank body is drafted instead, whatever shape its unfound block has, so the kind does not occur. A rerun after the ticket text changed starts fresh; an unchanged ticket replays the refusal. |
| `needs-decision` | `work-lean` under `derive` only: the **issue** leaves open something whose answer changes what is built, and the deriving child asked instead of choosing. The run ends `not-ready` at exit **11** with no `cap`, and no derived spec is posted or recorded. `message` is the 1 to 3 questions, joined by `; `, each whole (at most 160 characters). The not-ready comment, or `issues[].handoff.body` on `PI_ENSEMBLE_HANDOFF_CHANNEL=host`, adds the sentence of the issue each question quotes; a long quote is clipped, the question never is. Both are inert text, so `@`, `#`, `[`, `<` and the like arrive as look-alikes (`＠`, `＃`, `［`, `‹`). A person answers in the issue **body**: the child reads the title and the body, not the comments. A rerun after the body changed starts fresh; an unchanged one replays, or, with no record, asks the child again and posts nothing. |
| `direct-empty` | `work-lean` only: the `direct` attempt kept no source change (an empty answer, or only protected changes), so the run handed back at exit **10** with the step's own reason in `message`. Nothing else routes to a handback on this edge. |
| `land-refused` | `work-lean` only: the `land` step refused the merge, so the run handed back at exit **10**. `message` is the refused step's own reason, redacted and clipped to 500 characters; this is distinct from an ordinary handback or a generic process failure. |
| `cap` | Nothing failed: the cap's own rule stopped the cycle (a round cap, an intent park, awaiting merge, a fence violation, …). `evidence` says why. |

A new kind is additive and does not bump the schema: a host treats an unknown kind like `cap`.

### Bad tickets for hosts

Nobody watches a headless run, so a `work-lean` run that cannot use its ticket says so in three places: the exit code and result, one comment, and the `needs-human-attention` label (the one the `work` driver's handoff applies). Planning and working are separate: lean takes a finished ticket and never repairs one.

| Cause | Exit, `state` | `failure.kind` | Comment (`forge` channel) | Label (`forge` channel) | The host next | A person next |
|---|---|---|---|---|---|---|
| No `pi-spec v1` block, or a blank body | 11, `not-ready` | `no-spec` | one per ticket text; quotes a `pi-spec block omitted` line | issue | stop; run again when the ticket text changes | create or regenerate the ticket with `/plan` (headless: [`plan --issue <n>`](#planning-a-session-over-an-existing-issue)) |
| A block that does not parse, or two blocks | 11, `not-ready` | absent | one per ticket text, naming the rule | issue | as above | fix the block, or `/plan` |
| A contract that fails readiness (size `L`, no criteria, …) | 11, `not-ready` | absent | as above | issue | as above | as above; split a size-`L` ticket |
| The issue leaves something open whose answer changes what is built (`derive` only) | 11, `not-ready` | [`needs-decision`](#the-failure-object) | one per ticket text, with the questions | issue | as above | answer in the issue body |
| The issue cannot be read, or the base is not a commit | 11, `not-ready` | absent | tried, one per cause | tried | run again: no text was judged, so nothing replays | restore the forge access or the mainline the rule names |
| Any other handback | 10, `handed-back` | per cause, or absent | the handback comment | issue, and the PR if there is one | read `cap`, `prState` and `failure` | act on the comment |
| The **repository** cannot run lean | 10, `handed-back` | `setup` | none | none | stop every ticket of this repository, not this one | commit the config `message` asks for, give the [test commands](lean.md#test-commands-from-the-caller) with the run, or start it with `--unprepared draft` when the base has no verify settings at all |
| `direct` kept no source change (with `--unprepared draft` there is no test runner to prove anything with) | 10, `handed-back` | `direct-empty` | the handback comment | issue | stop; the ticket is not at fault | add verify settings, or do the work by hand |
| A step threw, or the cycle deadline or a kill ended the run, and no report was owed (a report is owed only over a head a gate did not certify, or an errored review over one it did) | 10, `handed-back` | `crashed` for a throw; else per cause, or absent | none | none | alert on it: the result is the only trace | read `message` and `summary` |
| A provider fault the `direct` attempt could not wait out, a dead or timed-out child | 10, `handed-back` | `crashed`, `message` names the fault | none | none | remove the record, or start a fresh container, once the provider answers | nothing: the ticket was not judged |
| The ticket changed, but the refused run's worktree or branch holds work no remote has, or could not be read | 40, no run | `error.code: "refused"`, the message names the path | none | none | keep that checkout; do not delete it | push or remove the work |
| The engine itself threw | 30 | `error.code: "crash"` | none | none | as above | read `error.message` |

`setup` writes nothing to the issue on purpose: the fault is the repository's, so every ticket would collect the same comment and label for something no ticket can fix.

**Both channels.** On the `host` channel lean posts no comment and sets no label. `issues[].handoff.body` is the report. For a refusal it is the text of the comment (each rule clipped to 200 characters, the whole body to 1100); for a handback it is the comment in at most 500. A body over its bound loses its middle (`[…]`): the marker line and the last paragraph, which says what a person does next, stay. It comes with `labelSkipped: "host-channel"`. The host posts it and applies the label.

**Ticket text in a report.** What a refusal quotes from the ticket is judged by the public-hygiene check as written, before anything is replaced, and then made inert (`@`, `#`, `[`, `<` and the like arrive as look-alikes), so the comment, `handoff.body`, `failure.message` and `summary` hold the same text. When one of those lines may not be public, all of them give way to one sentence: `a part of the report was withheld by the public-text check`. A handback keeps its report raw inside a code fence; a report the check refuses is replaced by a notice with that sentence on both channels, and `failure.message` and `summary` say the same. A refusal that read no ticket holds git's or the forge's own error and is checked too. A private repository is not checked.

**What the sentence does not say.** A stranger may write the ticket, so nothing that can be posted names the rule, the denylist line, the place or the count, and the comment, its marker and the label are the same whatever was found. One bit per run is left: some text of this ticket is on the list, or none is. A stranger can halve a list of candidates with it, one edited ticket and one run of yours at a time. A host that runs public tickets should therefore not start a run on every edit by somebody it does not know. An operator finds the rule in the trace, with `PI_ENSEMBLE_DEBUG=1`.

**This host's paths.** In every text of the document (`failure.message`, `summary`, `handoff.body`, `gates`, the `error.message` of exit 30 and 40) the home directory is `~` and the repository `<repo>`, as in a posted comment, for a private repository too. The trace on stderr keeps full paths.

**What could not be written is in the result.** A comment that failed is `handoff.bodyError: "not-recorded"` and `comment not posted: …` in `summary`; a label that could not be verified on the issue (and the PR) is `handoff.labelApplied: false` with no `labelSkipped`. A closed issue is owed no label: `labelSkipped: "issue-closed"`. Neither failure changes the exit code, and a replay does not try again: the host writes what is missing. A `handoff.body` of `not-ready comment posted` is this run's own post; `an earlier comment already says this` means it found one by its own digest and posted nothing.

**The label and later runs.** Lean does not read `needs-human-attention`, so it never stops a lean run. `work` does read it and refuses with exit 40 until [`--restart`](#--restart-for-hosts), so a host that still falls back to `work` on `no-spec` passes `--restart` or uses the `host` channel. On GitLab that gate works only since labels are read there as names: an issue labelled long ago is now refused too. Like `work`, lean does not remove the label when a later run lands; whoever fixes the ticket removes it.

**The same ticket twice.** The first line of the comment is a marker made of the issue number and digests, never of text:

```
<!-- pi-rukas:not-ready issue=42 text=<sha256 of the ticket text> -->
<!-- pi-rukas:not-ready issue=42 text=none cause=<digest of the cause> -->
<!-- pi-rukas:needs-decision issue=42 text=<sha256 of the ticket text> -->
<!-- pi-rukas:handed-back issue=42 text=<sha256> cause=<digest of the report> [pr=<n>] -->
```

It counts only as the whole first line of a comment the logged-in account wrote itself. A marker in quoted text, on a later line or in somebody else's comment is nothing. The cause is taken without temp paths, commit ids and numbers, so a handback that ends the same way is said once; a report whose words differ, which is usual after a model wrote something, is said again.

| Second run | Unchanged ticket text | Changed ticket text |
|---|---|---|
| with the run's `.pi/lean-state/<issue>.json` | replays the same result: no model call, no forge write | starts a fresh run |
| in a fresh container, no record | judges again (under `require` no model call for a refusal at `ready`; `derive` drafts again), finds the marker and posts nothing, applies the label again | judges again; if it refuses, one new comment |

**A scheduler loop still costs model calls.** The marker stops repeated comments, not repeated work. A run with no record of a handback starts over and buys every child again. A host that starts each run in a fresh container must therefore keep the last exit code, `failure` and ticket text of every issue itself, or the `.pi/lean-state/` directory, and not start an unchanged ticket that ended at 10 or 11. Lean has no memory of its own there.

"Text" is the issue body every step reads, an [approved spec](#approved-spec-for-hosts) included. CRLF against LF, trailing blanks and the final newline do not count, a lone CR does; the title, the comments, the repository and the configuration are not part of it. Only a `not-ready` record restarts: a landed, handed-back or `setup` record replays whatever the ticket says now. A restart first removes the refused run's worktree, when git says nothing in it or on its branch can be lost; otherwise the start is refused at exit 40 and nothing is touched.

A fresh container cannot rely on more than the marker. A forge that does not answer when it is asked for the earlier comments means no comment (reported as above), never a second one. Other people's comments cannot cause that: only who wrote them is read, never their text. The newest 1000 comments of the issue are searched, and in them the account's own newest 20, in at most 11 calls on GitHub and 30 on GitLab. A report further back is said once more, so each repeat costs a stranger 1000 comments. Two containers that judge one ticket at the same moment can both post. A comment written by another account (a rotated bot login, or the host's own post of a `handoff.body`) or by a release without the marker is not recognised, so one more can follow it. On the `host` channel there is no comment to find: a host that starts every run without a record keeps the marker itself, from `handoff.body`.

### Resource report

The same object appears in the `--json` result and in `--capabilities` (`extension/src/resource-budget.ts`):

```
{
  "host": {
    "cpus": 4, "cpuSource": "cgroup-v2",          // os | cgroup-v2 | cgroup-v1
    "memoryBytes": 8589934592, "memorySource": "cgroup-v2",
    "cgroup": "v2",                                // v2 | v1 | none
    "pidsMax": 3072                                // absent when unlimited
  },
  "budget": { "workstreamSlots": 8, "verifyConcurrency": 2, "lensSlots": 3 },
  "limits": {
    "parallelGroups":    { "value": 1, "source": "budget" },  // env | budget | default
    "maxWorkstreams":    { "value": 6, "source": "default" },
    "verifyConcurrency": { "value": 2, "source": "budget" },  // 0 = unbounded
    "lensConcurrency":   { "value": 3, "source": "budget" },  // env | budget; 0 = unbounded
    "spawnCap":     { "value": 64, "source": "default", "scope": "process" },  // 0 = unbounded
    "hostSpawnCap": { "value": 64, "source": "default", "scope": "host" }      // 0 = unbounded
    // …and, only while the host bound is NOT in force, the same entry carries
    // "degraded": { "reason": "<dir> is unusable (EACCES…) — host-wide bound
    // off, per-process cap still applies" } — see below.
  }
}
```

`host` is what the machine allows: `os.availableParallelism()` and `os.totalmem()`, each lowered by a cgroup CPU quota or memory limit when one is set. `budget` is derived from it: `workstreamSlots` is two per CPU or one per GiB, whichever is lower; `verifyConcurrency` is one per two CPUs or per 2 GiB, at least 1; `lensSlots` (#1591) is `workstreamSlots` lowered to one per 1024 of the cgroup's `pids.max` (which counts threads too), at least 1. `limits` are what a cycle runs with. `source: "env"` means an explicit setting decided the value, `"budget"` that the host budget lowered the default, `"default"` that the static default applied. The budget never raises a default. The group and workstream defaults hold from about 9 CPUs and 18 GiB up.

**Several workers on one host (#1528).** Every limit above is per process except `hostSpawnCap`. `spawnCap` (`PI_ENSEMBLE_SPAWN_CAP`) bounds one process's live children. `hostSpawnCap` (`PI_ENSEMBLE_HOST_SPAWN_CAP`, default 64) bounds the children of every process that shares its slot directory (`PI_ENSEMBLE_HOST_SPAWN_DIR`, default a per-user directory under the OS temp dir). N workers on one host therefore share one ceiling instead of getting N of them; containers share it only if they mount the same directory. A spawn that waits longer than `PI_ENSEMBLE_HOST_SPAWN_WAIT_MS` (30 min) for a slot fails with an error naming the bound and the holders. `0` turns either cap off; it does not mean zero children.

**Who owns a slot (#1871).** A slot body is four space-separated fields — `<host> <pidns> <pid> <starttime>` — written by `formatIdentity`. `pidns` is the decimal inode of `/proc/self/ns/pid` and `starttime` is field 22 of `/proc/self/stat` (clock ticks since the boot that started the process); either reads as `"-"` where it is unavailable, which on macOS means both. A hostname alone is not an identity: two containers started with the same `--hostname` each see their own pid namespace, so before this change every one of them called another's live holder a corpse and stole its slot.

Not the boot id. `/proc/sys/kernel/random/boot_id` is identical on the host and in every container on it — they share one kernel — so it separated nothing in exactly the deployment the identity exists for. And a pid-namespace inode is recycled by the kernel once its last process exits, so two holders can legitimately share one: the start time is what tells a recycled pid apart from the original. The pid probe therefore runs only when hostname **and** pid namespace both match the judging process; if they do and both start times are known, the recorded one is compared against `/proc/<pid>/stat` and a mismatch is a dead (reused) pid. Anything else is *foreign*, and foreign means **alive**: never reaped on liveness, never deleted, never swept.

That safe direction has an accepted cost, and part of it is now bounded:

- **The lease.** While it holds any slot, a process touches each held slot's mtime on a 60-second beat (unref'd, and stopped as soon as nothing is held). A *foreign* slot — a namespace this process cannot judge, or a body it cannot parse — that has been silent for the 10-minute lease is reaped: a live holder beats, so ten beats of silence is the only evidence available across a namespace boundary. A slot this process can judge by pid is reclaimed on liveness alone and **never** on the lease.
- **The accepted cost.** A live holder that is SIGSTOPped (or otherwise frozen) for longer than the lease can have its slot taken by a sibling container, because nothing it does while stopped refreshes the lease. A same-namespace holder never is — that one is settled by pid, however silent its mtime.
- **Never reaped.** A pre-#1871 two-field `<host> <pid>` body gets that release's pid-only verdict and nothing else: no lease, because those writers never heartbeated, so its silence proves nothing.
- **Path claims** (`docs/troubleshooting.md` → "A slot or a path claim is held by another container"): a *foreign* claim is ignored by the plan-time gate once it is older than the claim stale bound (`PI_ENSEMBLE_CLAIM_STALE_MS`, 1 h by default) — it reserves nothing past that, so it stops parking cycles — and the next reader may prune it. As a backstop the writer deletes any foreign claim older than **24 ×** that bound, with reason `foreign-expired`, which is what stops the registry growing without bound as containers die mid-cycle. Neither bound touches a claim whose identity this process has **verified alive**: the probe outranks the clock, and such a claim reserves its paths however old the row is. A pre-#1871 row (no identity fields) keeps the age rules unchanged.
- **The `.reap` lock, stated the same way in both docs:** a `<slot>.reap` entry is a per-slot recovery lock, not a slot. It does **not** age out on its own — nothing polls the directory when nobody is claiming — so it is cleared by the next reap attempt on that slot once it is older than 10 s (`REAP_LOCK_STALE_MS`), and that attempt then proceeds rather than giving up on the slot.
- hosts with no `/proc` (macOS) read both `pidns` and `starttime` as `"-"`; two `"-"` values on one hostname still match, so the pid probe keeps working there exactly as before.

**A host cap that is not in force is reported, not silent (#1871).** A slot directory that exists but cannot be written — EACCES, or owned by another uid, the shape a root-owned `0755` directory gives a non-root container — makes the host bound fail **open**: the spawn still runs, the per-process cap still applies. It is no longer invisible. `resourceReport().limits.hostSpawnCap` carries `degraded: { reason }` (#1871 — additive, no `CAPABILITIES_VERSION` bump), so it reaches the `--json` result, the `--capabilities` document and the cycle-start `traceResourceBudget` line (`… 64 host-wide [DEGRADED: … is unusable (EACCES…)]`), and the warning prints when the directory's usability **changes** — once when it
becomes unusable, once when it becomes writable again — rather than once per
process (silence) or once per acquisition (a flood, since the wait loop polls
every 250 ms). The field clears as soon as the directory becomes writable again.

### The `cap` vocabulary

`--capabilities` publishes every value `cap` can take under `contracts.resultSchema.caps`:

- `fixed` — literal caps such as `round-cap`, `intent-park`, `awaiting-human-merge`, `deadline` (the cycle deadline was reached; parked at a step boundary), `fence-violation:develop`, `fix-pass-park` (the adversarial fix pass parked on its own check), `provider-unavailable` (a dispatch the model ENDPOINT caused — a severed stream or a short-burst 429 — ended the step after its retries were spent; `failure.kind` is `provider`, so a host may re-queue it once the endpoint answers. The terminal dispatch is what is classified: a step that met an outage earlier and then died of a crash is a crash, not a provider park), and `review-incomplete` (at least one review lane gave no verdict, so the diff was not fully reviewed — a handoff, not a rejection. `work` raises it from the six-pass loop; `work-lean` raises it for a `ready` PR whose newest `review` step left a lane unjudged or died without recording one, where `awaiting-human-merge` would otherwise tell a host to merge bytes nobody read. See [`--capabilities` answers](#capabilities-answer)'s `features.workLeanResultSchema` row).
- `templates` — a prefix plus one parameter: `verify-failed:<step>` (the gate ran and judged the code), `verify-timeout:<step>` (the verify command hit its time bound), `verify-env:<step>` (the system refused to start a process, so the gate never ran), `verify-baseline-red:<step>` (the verify command already fails at the cycle's base commit — the cap is raised by ATTRIBUTION, since a `[baseline-red]` entry that names the verify command the probe re-ran decides it whatever else sits beside it, and the no-verdict families keep precedence), `pr-not-open:<step>` (the cycle's PR was merged or closed when the step started), `child-timeout:<step>` (a develop or explore child outlived its per-child run bound: wrap-up steer at the bound, ended 10 minutes later), `step-failed:<step>`, `driver-crash:<step>` (with the step list in `values`), and `branch-ahead:<count>`.

**`verify-failed:<step>` was narrowed in result schema v2.** It now means only that the gate ran and judged the change. A gate that hit its bound, could not start a process, or was red at the base commit, and the PR-not-open and fix-pass parks, used to share it and now have the caps above (see [troubleshooting](troubleshooting.md#what-verify-failedstep-means-and-the-caps-that-split-from-it-1349)). This changes what an existing cap means, and the narrowing is deliberate. It is covered by the tolerate-the-unknown rule below: a host that meets one of the new caps treats it as a generic handoff. It ships in the same release as schema v2, so no released v2 build used the old meaning and the version is not bumped again. A host that read `verify-failed:` as "the gate parked" should also match the new caps, or treat them as unknown caps (below).

**`wall-clock` was renamed `lens-review-timeout` in result schema v4 (#1384).** pi-rukas used `wall-clock` for one clock only: the lens-review fix loop's own budget (`PI_ENSEMBLE_REVIEW_WALL_CLOCK_MS`, 90 min by default). A host that ends cycles on its own time limit reads `wall-clock` as that limit, so an operator was sent to raise the wrong number. pi-rukas no longer emits `wall-clock`; each time bound it raises has its own id (`lens-review-timeout`, `plan-timeout`, `developer-timeout` — renamed `spawn-backstop` in v5 —, `verify-timeout:<step>`, `deadline`), and a host is free to use `wall-clock` for its own kill. Removing a value changes the vocabulary, so the result schema version moved from 3 to 4. The cap-hit carries the reason as `evidence`, so `failure.message` names the elapsed time and the budget rather than repeating the cap.

**`developer-timeout` was renamed `spawn-backstop` in result schema v5 (#1560).** The cap named the 2-h spawn backstop (`PI_ENSEMBLE_SPAWN_TIMEOUT_MS`), which only catches runaway children; the per-child run bound that now ends a develop or explore child first has its own template, `child-timeout:<step>` (the child got a wrap-up steer at its bound and was ended 10 minutes later). A host that maps `developer-timeout` should map `spawn-backstop` instead.

A host switches on these values instead of strings found in pi-rukas source. The list is checked against the driver's cap type at compile time, so the build cannot record a cap the vocabulary omits. Exit code 11 is reserved for `intent-park` and `explore-needs-clarification`.

### Versioning rule

Additions do not bump a version: a new cap, a new input or file, a new stable NDJSON kind or field, or a new optional result field. Removing or renaming one, or changing its meaning, does bump the version of the contract it belongs to. A host must therefore tolerate the unknown:

- An unknown `cap` is a generic handoff: act on `status` and `exitCode`, and show the cap to a person.
- Unknown fields are ignored.
- An unknown input `scope` is not `cycle`: the name is read, but not by a cycle's runner.
- An unknown NDJSON kind is treated as unstable.

### The state file is not a host contract

`.pi/work-state/<issue>.json` is the driver's private persistence. Its shape changes without a version bump, and the result's `stateFile` path is there for a person to inspect. A host reads the `--json` result, the NDJSON stream and the exit code, and nothing else. If a host needs a fact that only the state file has, that is a gap in this contract: file an issue rather than parse the file. The same applies to the `.worktrees/` layout and to pi-rukas source.

### NDJSON progress (v1)

One JSON object per line on stderr. Fields:

| Field | Type | Present | Description |
|---|---|---|---|
| `v` | `number` | always | Always `1` |
| `kind` | `string` | always | One of the `WorkEvent` kinds, or `log`, or `pi-resolved` |
| `unstable` | `true` | on kinds outside the stable subset | The line passes an internal event through; its kind and fields may change in any release |
| `at` | `string` | always | ISO-8601 timestamp |
| `issue` | `number` | when the line belongs to one issue | The issue number |
| `key` | `string` | on driver event lines | Idempotency key `<issue>:<index>:<at>` — a resumed cycle re-emits its prior event log, so a consumer dedupes on `key` |
| `event` | `object` | on driver event lines | The WorkEvent itself (its own `kind` would collide with the envelope's) |
| `message` | `string` | on `log` lines | The log message |
| `level` | `"warn"` | on `log` lines that carry a warning | Set on a diagnostic the runner rerouted from a warning (see below); absent on every other line |

The full set of valid `kind` values is exported as `NDJSON_KINDS` (= `KNOWN_EVENT_KINDS` + `log` + `pi-resolved`).

#### Every line pi-rukas writes is JSON

pi-rukas's own plain-text diagnostics, such as the `PI_ENSEMBLE_DEBUG` trace, `[pi-rukas] WARN …` lines and the `pi-binary-resolve` PATH warning, would otherwise reach stderr as plain text. The runner reroutes them: each line becomes a `log` line with no `issue`, and with `level: "warn"` when it is a warning. Its `message` is the original text, e.g.:

```json
{"v":1,"kind":"log","at":"2026-10-15T09:00:00.000Z","message":"[pi-rukas] pi-binary-resolve: WARNING — pi resolved from PATH, no integrity check performed","level":"warn"}
```

`console.log` output is rerouted the same way, so stdout carries only the summary line or the `--json` document.

Lines written by something other than pi-rukas can still reach stderr. Examples are an init or wrapper that shares the file descriptor, the runtime (bun) itself, or a launcher script. **A consumer must skip a stderr line that does not parse as JSON**, and must not treat it as a broken stream. The published image's `tini` runs with `-s`, so `docker run --init` no longer adds its "not running as PID 1" warning. A usage error printed before `work` starts (an unknown verb) is plain text and exits 40.

#### The stable subset

Only these kinds are a host contract, versioned by `NDJSON_STABLE_VERSION` (1) and published under `contracts.ndjson.stable` in `--capabilities`. Within a version, the listed `event` fields keep their names and meanings; optional ones may be absent.

| Kind | Stable `event` fields |
|---|---|
| `step-started` | `step`, `at`, `round` |
| `dispatch-started` | `step`, `role`, `jobId`, `at` |
| `dispatch-completed` | `step`, `role`, `jobId`, `ok`, `ms`, `at`, `usage` |
| `verify-started` | `step`, `command`, `at`, `commit`, `tree` — the develop gate's verify is about to run (#1415, added in this release); written before the command starts, so it arrives while the gate is still running. `tree` is the tree object id the consolidated probe proved equal to the tree the per-worktree verify passed on, and `commit` the commit of that tree's worktree whose HEAD is exactly that tree; they are bound with the finished pair, where the proof exists (the live start line, written before the probe exists, may lack them) and absent — never guessed, never the root's checkout HEAD — when the probe ran its command against an uncommitted tree or git cannot read the identity |
| `verify-heartbeat` | `step`, `command`, `elapsedSeconds`, `at` — the gate is still waiting on the command it started: one line per interval across the whole run, so the silence between the pair is bounded by `PI_ENSEMBLE_VERIFY_HEARTBEAT_MS` rather than by the project's suite. Only the **develop** verify gate beats: the commit-pr bracket and the ci tier write `verify-started` with no beats after it. `elapsedSeconds` is a non-negative integer (the floor of the run's milliseconds over 1000) and each line's `at` is distinct. A beat is progress, not a verdict: no reader may infer a result, or the run's end, from one |
| `verify-completed` | `step`, `command`, `ok`, `status`, `ms`, `at`, `commit`, `tree` — how that gate ended and how long it took; the verdict counts for the `commit`/`tree` its pair names — bound once when the run finishes, from what the consolidated probe proved, and mirrored across the pair, so a commit made during or after the gate cannot move a finished run's identity; `status` (`success` / `failure` / `skipped`) says why `ok` is false, and `ms` is absent for `skipped`. A run killed at its own bound is not a fourth status: it arrives as `failure` and the `verify-timeout:<step>` cap names the reason. It is the only end for a run: `verify-started` is followed by at most one of these, written on every path that returns to the gate. A gate that never started a command writes neither line, and a runner killed by a signal leaves a `verify-started` with no end — that absence is the discriminator for a killed gate, and beats do not change it |
| `cap-hit` | `cap`, `at`, `nextStep` |
| `handoff-emitted` | `at`, `commentUrl`, `labelApplied` |
| `ci-status` | `at`, `status`, `runUrl` |
| `merged` | `at`, `prNumber`, `mergeCommit` |
| `interrupted` | `at`, `reason`, `step` (only when the signal fired mid-step) |
| `log` | `message`, and `level` when set (on the line, not under `event`) |

Every other line carries `unstable: true`. A host may display it, but must not branch on it. The field lists are typed against the driver's event union, so renaming a stable field fails the build.

## What the runner refuses to accept

The headless runner is the surface a host — not a person — drives, so the two
things that would let it escalate are refused at argument parsing, before any
cycle starts (exit 40, `error.code: "bad-arguments"`):

| Refused | Why |
|---|---|
| `work --merge` (and `--auto-merge`, `--allow-unreviewed`) | `--merge` is the one `AuthoritySource` that bypasses the policy judge. A flag an agent can pass is a flag an agent can pass, so a host that could set it could grant its own cycle permission to merge. Merge authority comes from the project's `AGENTS.md` read at the cycle's **base commit** (#406) and is citation-verified by the judge (#407) — nothing on the command line replaces either. `work-lean --merge allowed\|never` is the exception, for the lean engine only: it is refused inside a run, so a child cannot grant one ([lean.md](lean.md#who-may-say-that-a-run-merges)). |
| `--sandboxed` | Would claim a trust mode the sandbox image never granted. Trust is an **environment** fact, not a request: `.devcontainer/Dockerfile` bakes `PI_ENSEMBLE_SANDBOX_MODE=1` into the image, and a caller outside that image gets children that fail closed (hard deny on any `ask`-class tool — see [children fail closed](#children-fail-closed-outside-the-sandbox)). A flag that sets the same variable would let any caller declare itself sandboxed. |

`--capabilities` publishes no `--sandboxed` input and no `--merge` for `work`, for the same
reason: an unknown name means "not supported", and a host failing closed on it
is the intended outcome. `PI_ENSEMBLE_SANDBOX_MODE` **is** listed — as scope
`sandbox`, which the sandbox wrapper and the image set and a host must not.

The practical consequence at the merge step: a cycle parked there in a repository
whose doctrine grants nothing exits **10** (`awaiting-human-merge`) having run no
forge merge, even with every `gh` answer green. Authority is decided first, and
evidence is gathered only when authority granted — a denied cycle does not get
to ask `gh` whether it may merge. That short-circuit is what "a green PR is not
permission" (#380) means on this surface.

### Children of a /work cycle run with interactive trust (#1666)

A headless `/work` cycle runs its children with the same permission behaviour
as an interactive trust-mode cycle: no `agents.json` verdict lookup, no `ask`
escalation, and no `no broker socket — headless deny` for ordinary commands. The
boundary is the mode-independent guards and the write fence, not the command
allowlist. The cycle stamps each child (`workCycleTrust`, from `cycleChildOpts(ctx)` in
`extension/src/work-cycle-trust.ts`, which reads the cycle's `DriverContext.headless`),
and the child gets `PI_ENSEMBLE_TRUST_MODE=1` and no broker socket. The runner
process's own env never carries the marker, and co-resident non-/work dispatches
are unaffected.

One path, one source. The stamp is decided by `cycleChildOpts` and nothing else: a lean
run's children carry it through `leanChildOpts(headless)`. `spawn-permission.ts` is the
one predicate that reads it, and `--capabilities` reads the same `strictOptIn()`. The
PM's `dispatch_specialist` and `dispatch_parallel` tools are not cycle children and carry
no stamp, by design.

What each child may do, with the write, edit and multiedit tools, with bash, and in
which permission shape:

| Child | write / edit / multiedit | Bash | Permission shape |
|---|---|---|---|
| developer (develop, fan-out) | available, fenced to its worktree (`PI_ENSEMBLE_WRITE_ROOT`) | fenced to its worktree | trust |
| lens-fix developer | available, fenced to its worktree | fenced to its worktree | trust |
| explore (includes the policy judge), adversarial-developer, code-review-specialist (lens) | structurally excluded | unfenced, as in an interactive cycle: a reviewer can still write files through bash | trust |
| ops (handoff, merge-ops) | available | unfenced, as interactively | trust |

The write fence applies to develop and lens-fix children only. The reviewers'
boundary is the tool exclusion, not a fence: they cannot call the write, edit or
multiedit tools, but their bash is not write-fenced.

For every child, in every shape, the boundary is the set of mode-independent guards
the child-guards companion registers: the destructive-git guard, the issue-creation
guard, the merge guard, the developer push guard, the headless-driver guard, the
destructive vipune write guard, the shared git-config write guard (which refuses a
`git config` / `git remote` write into the checkout's `.git/config`, and is the same
rule the parent path registers for the session that spawned this child), and the write
fence (which itself applies only where `PI_ENSEMBLE_WRITE_ROOT` is set).
The lean engine's land step enforces the protected-path halt, the merge authority and the review ledger: `extension/src/lean/land.ts` asks `landGrant` (`extension/src/lean-land-grant.ts`) whether the run may merge, `landHold` holds a merge that touches a root or linked doctrine file, a protected directory or a project `lean.protectedPaths` glob, and `landReviewRefusal` (`extension/src/lean-land-review.ts`) holds a PR whose review did not finish on its head. The direct fold also reverts protected paths before it commits (`extension/src/lean-direct-fold.ts`).

The headless-driver guard (`extension/src/headless-driver-guard.ts`; the Pi-free
predicate split across `extension/src/headless-driver-command.ts`, which decides what a
driver call IS, and `extension/src/headless-driver-bodies.ts`, which decides how a
payload reaches a shell) refuses a child bash call whose executed program is the
headless driver: `pi-rukas-headless <verb>`, a runner (`bun`, `node`, `nodejs`, `tsx`,
`ts-node`, `deno`, or the `npx`/`bunx`/`pnpm`/`yarn` runners with their `run`/`x`/`exec`/
`dlx` subcommands and loader flags such as `--import`, `-r`, `--loader`, `--preload` and
`--tsconfig`) on the `headless/cli.ts` entry, or `pi-rukas run <verb>`, for any of the
seven published verbs (`work`, `work-lean`, `plan`, `research`, `agents-md`,
`lens-review`, `wiki`). It is refused in every child mode — trust, sandbox, strict and
headless alike — and for every role, `ops` included: the predicate judges command
strings only and reads no environment.

The wrapper shapes the sibling guards already see through are seen through here too
(`env`, `env -S`, `timeout`, `gtimeout`, `nohup`, `sudo`, `doas`, `xargs`, `nice`,
`ionice`, `stdbuf`, `time`, `setsid`, `watch`, `command`, `builtin`, `exec`, an `oo`
prefix, `cd` chains, `VAR=` assignments). A wrapper is stripped BEFORE a payload is
decoded, so a call survives both layers: `bash -c` / `sh -c` / `zsh -c` / `dash -c` /
`ksh -c` / `bash -lc` / `eval` / `script -c` / `su -c` bodies, `find … -exec CMD … ;`
bodies (whose own words get the same wrapper strip, so the call survives both layers:
`find . -exec sudo pi-rukas-headless work 5 \;` is `work-lean` under another spelling),
and `parallel 'CMD' ::: …` templates,
each followed 12 levels deep. What happens past that bound is two different claims and
the docs keep them apart: a body nest past 12 levels of shells is REFUSED, on its words
— the matcher no longer reads text that deep, so a body still carrying a shell head, a
driver front word and a verb word is refused and traced as a nesting-bound refusal; but
a call behind a program the guard does not strip is not caught at ANY depth (the same
residuals: `ssh host`, `podman exec`, `docker exec`, `kubectl exec`, `nocorrect`, and
every other word outside the strip list). The bound is not reachable by accident —
at that depth the payload alone is hundreds of kilobytes of quoting, and real
`bash` refuses the command for `ARG_MAX` long before it. A driver flag before the
verb does not hide the call (the `work` verb and its `work-lean` key both, so `pi-rukas-headless --json work 5` runs it as `work-lean`, `bun <entry>
--timeout 30 plan 4`): the finder steps over the CLI's own switches and their
operands. An unknown runner flag with an operand does not hide it either (`bun --cwd
/tmp <entry> work 5`, `deno run --config d.json <entry> work 5`): the stepper skips the
leading run of flag words and steps over at most one operand per flag, so a flag whose
arity the guard has never heard of cannot drop its operand into program position. The reads stay open — `--capabilities` and `--help` as the first word —
and `--capabilities` keeps that exemption whatever follows it because the entry
dispatches it before it looks for a verb, while `--help plan` refuses (the entry
has no help dispatch, so `plan` is the verb it runs). A quoted mention, an `echo`, a
`grep` pattern or a commit message naming the driver is not a call. A bin name is
matched case-SENSITIVELY:
`PI-RUKAS-HEADLESS WORK 1900` is not a call, because on the Linux hosts this guard runs
on that word names no program, and case-folding would refuse commands that start nothing
while catching nothing that runs.

The refusal names the route that stays open for the verb it matched — the project
manager starts the driver with `start_work_driver`, `start_plan_driver`,
`start_research_driver`, `start_lean_driver`, `agents_md_run` or `dispatch_lens_review`,
and `wiki` has no project-manager tool — and quotes the matched
span, never a path the child typed. The operator's own terminal and the PM session are unaffected: the parent
registration path does not carry this guard, and the driver's own spawns are exec calls,
not tool calls, so they cannot reach the hook. `PI_ENSEMBLE_ALLOW_HEADLESS_DRIVER=1`
makes the hook inert for the whole session.

It is a guardrail against a child's own bad judgement, not a security boundary. What
passes, by design, because the predicate reads command strings and nothing else: a call
hidden in a script FILE the child wrote; variable indirection or command substitution
that builds the program word at run time (`X=pi-rukas-headless; $X work 5`, `eval $X` — the `work`
verb or its `work-lean` key, either one);
`trap` and `coproc` bodies; a single-word payload handed to a program the walker does
not re-split, so the `work` verb and its `work-lean` key are the same call:
`watch 'pi-rukas-headless work 5'` is `work-lean` under another spelling, and
`echo 5 | xargs 'pi-rukas-headless work 5'` is `work-lean` under another spelling,
which is the same residual the sibling memory-write guard records for its
single-word `watch` body (whose verb text is assembled in its own source rather than
spelled in a file the harness reads); and a call reached through `ssh`, `docker exec`, a
container, or another interpreter's subprocess API (`python`, `node -e`) — the child's
shell never holds those words as a command this predicate could match.

The destructive vipune write guard (`extension/src/memory-write-guard.ts`, with its
predicate in the Pi-free `extension/src/bash-destructive-write.ts`) refuses
`vipune delete`, `vipune prune` and `vipune update … -t` are denied in every child
mode — trust, strict and headless alike — and the guard refuses all three; it is a
guardrail against accidental rewrites, not a security boundary. It reads a bash command the way a shell would for the
common shapes: quotes, `VAR=value` prefixes, `env` / `command` / `exec` wrappers,
`bash -c` and `eval` bodies, `find -exec` bodies (followed 12 levels deep, past which a
driver-looking body is refused on its words rather than released unread),
subshells, `$(…)`, backticks, and attached values (`-t"x"`, `-tx`, `--text=x`),
checking every simple command in a chain. Where the verdict is fail-closed is
decided by position: when vipune *is* the command being run, the verb is the first
word after the global options and anything that is not a literal known subcommand —
an expansion (`$V`, `$'delete'`, `${V:-delete}`), a glob (`d?lete`, `del*`), a brace
list (`{delete,search}`) or an unknown word — is refused as an unreadable verb rather
than guessed at; anywhere else in the line (a `grep` pattern, an `xargs` argument,
a path) only a literal `delete` / `prune` / `update -t` sitting immediately after the
word `vipune` refuses, so a search for the word itself stays allowed. The same
predicate answers the allowlist matcher (`matchBashSubcommand`), so a wrapped
`vipune update … -t` is refused there too. Still not refused: a command that reaches
the vipune binary in a shape it does not model (a script the child writes and then
runs, or an indirect executable path), aliases and functions, here-documents and
process substitution. The guard denies a `vipune update` that rewrites the row's
text; a status-only update and a `vipune add --supersedes` are allowed. The guard registers in the child-guards companion only: a trust-mode
**parent** session has no code refusal here, and the boundary for it is doctrine.

Outside a /work cycle nothing changes. A bare `pi -p` child (no driver) has no
cycle stamp, so it keeps the strict path: `agents.json` resolution, and
`ask` escalates over the broker or hard-denies (`no broker socket — headless
deny`).

`PI_ENSEMBLE_STRICT_PERMISSIONS=1` in the runner's env is the operator opt-in
back to the allowlist: it suppresses the cycle stamp, so /work children run the
strict path. `pi-rukas-headless --capabilities` reports the mode a run uses in
`permissions.workCycles` (`trust` or `strict`), read when the answer is built.
It is not a CLI flag; `work` still refuses `--merge` and `--sandboxed` (#1025).

## Handoff channel

When a cycle stops short of a merge, it hands off: it renders a handoff body (why it stopped, where the work is, what to do next). `PI_ENSEMBLE_HANDOFF_CHANNEL` decides who delivers it.

| Value | pi-rukas does | The host does |
|---|---|---|
| `forge` (default) | Posts the body as a comment (on the PR when one exists, else the issue) and applies `needs-human-attention` to the issue and the PR. | Nothing; it may read `issues[].handoff.commentUrl` and extend that comment. |
| `host` | Posts no handoff comment and applies no `needs-human-attention` label (and runs no ops handoff dispatch). The cycle still ends in `handoff` with the same exit code. | Delivers `issues[].handoff.body`, using `cap` and `parkReason` to choose how. |

The `host` channel covers only the handoff. Other forge writes a cycle makes still happen:

- the six-pass review's residual-findings comment on the PR (with its `<!-- pi-rukas:lens-residuals … -->` marker), which the merge guard depends on;
- the same residual findings posted to the issue when the PR was merged or closed under the cycle, or posting to it failed;
- marking a draft PR ready for review when the review concluded (`PI_ENSEMBLE_DRAFT_PR`).

The body is recorded on the cycle's `handoff-emitted` event, and the result reads it from there, not from `bodyFile`. A failed write of that file therefore loses nothing, and a later cycle's file never shows up as this cycle's body. If the handoff step itself throws on the `host` channel, the cycle ends `aborted`, but a handoff is still recorded: its body is rendered from the state as it stood, with the crash named at the top. A handoff recorded by a build without the body has `bodyError: "not-recorded"` instead of `body`.

Either way, the body's first line is a machine marker, invisible when rendered:

```
<!-- pi-rukas:handoff issue=42 cap=verify-failed:develop -->
```

`cap` is the result's typed `cap` (`none` when the cycle recorded none). A host that finds this marker in a comment on the issue or PR knows pi-rukas already posted the handoff, and edits or replies to that comment instead of posting a second one. A host on the `host` channel should keep the marker in what it posts, so a later `forge` run, or another reader, can find it the same way.

On the `host` channel the attention gate still reads `needs-human-attention`, but pi-rukas never applies it. A host that wants a handed-off issue to refuse plain re-runs applies the label itself; [`--restart`](#--restart-for-hosts) is then how it runs the issue again. The result says so rather than looking broken: a host handoff carries `labelSkipped: "host-channel"` beside `labelApplied: false`, so the decline reads as the contract it is and not as a failed post.

The host channel also has its own **repeat signal**, and it is not the label. `issues[].handoff.repeat` and a refusal at the pre-loop guard cover **every** cap a cycle can park on, not just the three the park records exist for: a host handoff that handed this identical park's body over twice already — same cap, same cause, same issue text — makes the third `work <issue>` refuse with `cap: "repeat-park"` and exit 40, dispatched by nothing and writing no state file. It exists because on this channel pi-rukas leaves nothing on the forge for a re-run to notice, and a factory that passes `--restart` every cycle otherwise re-runs one park indefinitely. See [Parks for hosts](#parks-for-hosts).

## Which forge a cycle works on

A cycle asks the repository which forge it lives on once, through one guarded detection, and every step uses that answer — so a cycle on a GitLab project talks to GitLab and a cycle whose forge nothing can name talks to neither. Resolution order, first match wins:

1. **`PI_ENSEMBLE_FORGE`** — a hard override. `github` or `gitlab` wins over everything, including the repo's own config; `tehas` names no forge, it names a transport: the cycle then talks to its forge through the `tehas-forge` native CLI backend instead of `gh`/`glab`, while the forge itself still comes from the repository's remote (step 3's table over the parsed URL) — so `tehas` on a remote nothing names is still `unknown`; `none` turns the forge off entirely (no detection, no forge call, no network); anything else is ignored and resolution continues.
2. **`.pi/forge`** at the project root — the file that names a forge the remote's host alone cannot classify (a self-hosted instance). Two keys and one optional one, each on its own line, `#` for comments:
   ```
   type=gitlab
   host=gitlab.example.com
   backend=tehas
   ```
   `type` must be `github` or `gitlab` or the line is ignored — and it stays **required**: a file carrying only `backend=tehas` is not a config and is ignored whole. `host` is optional, and when present it must equal the remote's host for the file to apply — a config naming another host is not applied to this remote. `backend` is optional and selects the transport: `backend=tehas` puts the cycle's forge work on the `tehas-forge` native CLI instead of `gh`/`glab`, whichever way the `type` was decided — the same value the environment takes. The comparison is against the host the remote URL **parses**. A remote parses when it carries a hostname and a path of two to five segments, each a plain name (`group/project`, or a GitLab subgroup `group/sub/project`) — and note that "hostname" here means a string in the host position, not one that names a real machine: what the parser reads is the URL the remote carries. A remote outside that range — a single segment, a path deeper than five, a traversal, or an ssh *alias* spelled bare in the host position of an `ssh://` or `user@host:` remote — yields no host, and with no host parsed there is nothing for the config's `host` to disagree with, so the config is applied regardless. That last leg is the fail-open, and it is not closed by nesting: a real project one level past the bound is as unreadable to the comparison as an ssh alias, so keep the path within five segments if you want the config's `host` actually checked.
For a linked worktree, a worktree-local `.pi/forge` wins. If that file is absent, detection reads the main checkout's `.pi/forge`: the main checkout root is the parent of `git rev-parse --path-format=absolute --git-common-dir` (git ≥ 2.31). It never reads beneath the common git directory or `.git/worktrees`, and a bare repository gets no shared-config read. If neither file exists, resolution continues to the remote table and then `unknown`.
3. **The known-host table** — `github.com` → GitHub, `gitlab.com` → GitLab. Case-insensitive, a `:port` ignored. Resolved from the remote `origin`, then `upstream`, then the first remote.
4. **`unknown`** — no forge. The API probe that could classify another host never runs inside a cycle (it is opt-in for operators and off in CI), so an unknown host without a `.pi/forge` is a forge-less cycle, never a guess.

What a GitLab cycle supports, and what is GitHub-only by construction:

| Pre-merge step | On GitLab |
|---|---|
| Explore (read the issue) | yes — `glab issue view` |
| Branch step's "is a PR already open for this issue?" | **refused, with a named reason** — the check reads the PR **body** for a closing keyword, and GitLab's MR list carries no body field. Refusing names the forge; running `gh` there would answer "no PR" from a command that cannot see the repository. The repeat-park guard's re-check of a recorded PR is the same lookup and refuses the same way. |
| The same check at commit-pr, by branch | refused the same way |
| `--continue-pr` | **GitHub only** — see [`--continue-pr` for hosts](#--continue-pr-for-hosts) |
| Draft PR, draft re-arm, PR comments, label work, the handoff post | yes — the GitLab branch of each command |
| Opening the MR itself | yes, on a `glab` **1.89.0** (or newer) — the floor the whole flag set is verified against: every flag every GitLab command in this table emits is listed by that version's own `--help`, and the version gate's live arm runs against a 1.89.0 binary (`smoke-tests/test-glab-flags.ts`; the floor literal lives once, in `smoke-tests/lib/glab-flags-pinned.ts`, and this sentence is pinned to it). The create emits (`-s`, `-t`, `-d`, `-b`, `--draft`, `-y`). `mr create` has **no** positional source branch and **no** `--output json` on any version; `--description-file` exists from 1.115.0 and is refused on older builds — so the adapter uses the inline `-d`, which every version lists, issues the create as argv, and reads the URL from the plain-text line glab prints. A build older than the flag set reports `ERROR Unknown flag:` and opens nothing (`PI_ENSEMBLE_GLAB_MR_CREATE=0` puts the pre-fix command back for comparison — see [configuration.md](configuration.md)). |
| Filing the issue itself | yes, on the same `glab` floor as the MR create above. The create is issued as argv of the flags `glab issue create --help` lists — `-t <title> -d <body> [-l <a,b>]` — with the body as **one argv element**, never shell text. `glab issue create -d` takes its value **literally**: it has no `@file` convention, and the `@`-expanding field flags live on `glab api` alone (`-F/--field`). So `--description-file` — which exists only from glab **1.115.0**, while the floor above is **1.89.0** — is deliberately **not** used, and the inline `-d` that every version lists is. An empty or `-` body is refused before anything runs, since `-d -` opens an editor. A `glab` older than the flag set reports `ERROR Unknown flag:` and files nothing (`PI_ENSEMBLE_GLAB_ISSUE_CREATE=0` puts the pre-fix command back for comparison — it files the literal `@/tmp/…/body.md` as the description on every version; see [configuration.md](configuration.md)). |
| CI / merge evidence and the merge itself | separate concern, not this section |

A refused check fails **open**: the cycle proceeds and says so in the trace (`PI_ENSEMBLE_DEBUG=1`), because a lookup that cannot answer must not halt work. A step that cannot be run at all (opening the cycle's PR with no forge named) halts with its own named reason.

Every body a cycle publishes passes one forge-write layer that holds two guarantees, and `PI_ENSEMBLE_FORGE_BODY_TRANSPORT` (boolean, on by default, scope `cycle`, added in 1.1.0) is the switch that puts the unguarded path back — only the literal `0` turns it off; unset or any other value keeps the guarantees on. With them on, a body whose whole trimmed text is one `@`-prefixed path token is refused before any command is built — the refusal names the cause (a transport whose field flag expands a value starting with `@` into the file it names would store the reference, not the prose) and the writer that lost the text upstream — and after a comment, note or issue write the layer reads the stored text back and compares it with what was handed over, reporting a disagreement as a failed write and a read it cannot make as a named skip, never as a passed row. `0` restores the baseline: no refusal, no read-back, and a post reported on the forge's word alone. Read at call time (`forge-body-transport-switch.ts`); the full rule: [configuration.md](configuration.md#environment-variables).

## Forge credentials and `work-lean`'s project commands

The forge login a host gives `work-lean` (`GH_TOKEN`, `GITLAB_TOKEN`, a `gh`/`glab` config root, an SSH agent) is the driver's, for its own forge calls and pushes. The repository's and the caller's commands — tests, roster, preflight, `.pi/worktree-setup` — run without it, under a home of lean's own with the toolchain caches pointed back at the real one ([What a project command can see](lean.md#what-a-project-command-can-see)). A suite that needs a private registry gets its credential from a variable the host sets for that tool (`NPM_CONFIG_USERCONFIG`, `PIP_CONFIG_FILE`, `PIP_INDEX_URL`, …), never from the forge login. This is a guardrail, not a sandbox: a host running untrusted repositories runs lean in one. The old `work` driver is unchanged.

## Approved spec for hosts

A host that approved an issue against a spec hands that spec to `work` or `work-lean` in the same directory and `manifest.json` that carry the issue's images (`PI_ENSEMBLE_EXTRA_IMAGE_DIRS`, manifest version 1):

```json
{"issue": 7,
 "spec": {"file": "spec.md", "link": "https://example.com/specs/7.md", "name": "Spec 7",
          "bytes": 2048, "sha256": "<64 hex>", "block": 1},
 "approvedText": {"file": "approved.json", "bytes": 512, "sha256": "<64 hex>"}}
```

- **What is checked.** `file` is a plain name in that directory and a regular file, not a symbolic link; its size is `bytes` (at most 256 KiB); its bytes hash to `sha256`, and the spec decodes as UTF-8; `link` is an `https` address; `block` is absent or `1`. `approved.json` passes the same file checks and holds `{"number", "title", "body"}` with `number` equal to the issue. Anything else is refused, and the run never falls back to the bare issue: `work-lean` stops at `ready` with `could not read the issue: approved spec …`; `work` stops before any work at handoff with the cap `step-failed:explore` and evidence `approved spec …` (failureKind `process`). `PI_ENSEMBLE_ISSUE_IMAGES=0` does not turn this off.
- **What the run reads.** Every step reads the approved body (the forge's live body when there is no `approvedText`) with the spec appended under `## Approved spec: <name>`, fenced as text, and told that where the two differ the spec is the approved requirement.
- **The block.** With `block: 1`, the PR body either engine creates ends in:
  ```
  <!-- tehas:spec v1 -->
  Spec: <link> sha256:<the manifest's sha256>
  - <id> met: <files, functions, tests>
  - <id> not met: <why>
  <!-- /tehas:spec -->
  ```
  One line per requirement: the spec's own ids (`R1`, `FR-3`, `REQ-001` at a line start), else its top-level headings, else the spec's name. One read-only child judges each requirement against the PR's tree. A `met` that names no file present at that head, an id the child left out, and a check that did not run are each written `not met`, so the block is always present and readable, and never claims more than was checked. Whether a requirement is met is for the person who reviews.
- **`work` keeps the block.** `work` computes the block once per cycle when it reaches commit-pr, from the develop tree the reviewers read (uncommitted files included; the integrated head does not exist yet), and caches it. After every commit-pr outcome it reads the PR body back and, when the block is missing or unreadable, rewrites it with the same manifest sha256; every later driver body rewrite (the attribution disclosure, the repair after a continued PR or the ops fallback) keeps it. The block is cached as it is published, with host paths in its lines written `<repo>/…` or `~/…`. A manifest whose spec is no longer the one explore read halts at commit-pr rather than pin a spec the cycle was not built against. A body it cannot give a valid block halts with `step-failed:commit-pr` and evidence `approved spec block: …`. On GitLab `work` has no body edit, so that halt applies whenever the body was not the one the driver created. The capped draft PR a parked cycle opens carries no block.

## Issue comments for hosts

A host that wants a single-issue `work` cycle to see the comments on the issue and its pull requests writes them as a blob in the same attachments directory and lists it in `manifest.json` (`features.issueComments`):

```json
{"issue": 42, "images": [],
 "comments": {"file": "comments.json", "bytes": 5120, "sha256": "<64 hex>"}}
```

`comments.json` is `{"version": 1, "issue": 42, "until": "<ISO-8601>", "items": [...]}`. Each item has `source` (`issue-comment`, `pr-comment`, `review`, `review-comment`, `fixer`, `refresh` and — with `features.commentsHostSource` — `host`), `id`, `by`, `at`, `url` and `text`, plus `pr` (required on `pr-comment`, `review`, `review-comment`; optional on `fixer` and `refresh`), and `path` (required) and `line` (optional) on a `review-comment`. The host decides which comments count. The driver fetches none and filters none.

- **What is checked.** The same file checks as the approved spec: a plain name in that directory, a regular file and not a symbolic link, its size is `bytes` and its bytes hash to `sha256`. It must also be valid UTF-8 with no NUL byte, and its `issue` must equal the manifest's and the cycle's. A blob that fails any check is not used: the cycle runs on the body alone and the step goes on. An item that does not have exactly the shape above is dropped and counted. Multi-issue cycles ignore the blob. `PI_ENSEMBLE_ISSUE_IMAGES=0` does not turn this off, and a manifest with no images still works.
- **Notes with no comment behind them.** A `host` item carries a person's guidance from the host (`tehas start <n> --note FILE`): `by` must be `host` — anything else is dropped and counted, since the source renders with the host's authority — `url` is the issue's URL by convention (the driver cannot know the forge's shape), and its `text` is not cut at 4,000 characters: only the section's 64 KB cap trims it, because a person wrote it on purpose. A note too big to fit that cap on its own is dropped and counted like any malformed item, so it never takes the comments beside it down with it. A `refresh` or `host` item has no comment to number, so its `id` may be `0`; every other source needs a positive id. Both relaxations are named by `features.commentsHostSource` in `--capabilities`: a host that cannot afford a silent drop reads the flag first and refuses `--note` on a build that lacks it, because that build drops these items as malformed and the `dropped` count is the only trace.
- **What the run reads.** Explore adds the comments, oldest first, after the issue body under `## Comments on this issue and its pull requests`, ahead of any approved spec, and caches that text. Every later step, and the repeat-park guard's fingerprint, reads that cached text. The same body with different comments is therefore a different park. Each item except a `host` note is cut at 4,000 characters, and the section is capped at 64 KB rendered, oldest dropped first with a line saying how many.
- **What the result says.** `issues[].comments` is `{read, count, bytes, dropped, reason?}`, where `reason` is present when `read` is `false`. An `issue-comments` NDJSON line carries the same fields. Without a `comments` entry, neither appears, and the issue text and every prompt are byte-identical to a run without the feature.

## `--restart` for hosts

`work <issue> --restart` is the supported way to run an issue again after a handoff that a person has dealt with. A host passes it; it never removes labels itself. The flag is published in `verbs.work.flags`, and the `start_lean_driver` tool's `restart` option is its agent-side form; on the lean verb it supersedes a TERMINAL record so a fresh attempt starts; a record that has not finished is refused at exit 40 and nothing is touched, and a lean run with no `--restart` answers from its own record.

What `--restart` does:

- **Starts a fresh cycle.** The run ignores the issue's record and overwrites it. The previous cycle's step log is lost, so copy the record first if you need it. Without `--restart`, a run whose record reached a terminal state (`landed`, `handed-back`, `not-ready`) is refused with exit 40 and answers from its own record (`issues[].resumable` is `false` on every answer a live engine writes).
- **Overrides the attention gate (#408).** Without `--restart`, an issue labelled `needs-human-attention` is refused with exit 40 before any dispatch. With it, the gate does not refuse.
- **Clears `needs-human-attention`** from every issue in the cycle that carries it, whoever applied it, including a host on the `host` channel. The restart is the answer the label asked for, and the next `forge` handoff applies it again. If the restarted cycle is interrupted, a plain re-run resumes it without hitting the gate. Clearing is best-effort and never stops the restart. A PR's copy of the label stays in place: the gate does not read it.

What `--restart` does not reset or check:

- **The forge.** An open PR for the issue is not duplicated. Without `--continue-pr` the run stops at the branch step with the cap `existing-pr-detected` (`PI_ENSEMBLE_PR_PREFLIGHT=0` turns that check off). With [`--continue-pr`](#--continue-pr-for-hosts) the run continues that PR.
- **Remote branches.** A branch of the issue on the remote that this cycle did not push stops the run at the branch step with the cap `stale-remote-branch`; nothing is deleted (see [troubleshooting.md](troubleshooting.md)). The cycle's own recorded push does not stop it.
- **Worktrees and branches.** A leftover worktree with no uncommitted or unpushed work is recreated, and one that holds work is refused (see [troubleshooting.md](troubleshooting.md)).
- **The park records.** A restart that parks again for the same reason, on the same issue text, links the earlier report instead of making a new one — for all three parks a cycle can reach twice (`intent-park`, `plan-spec-mismatch`, `existing-pr-detected`). A THIRD identical park is refused outright: see [Parks for hosts](#parks-for-hosts).
- **Nothing about a live cycle.** `--restart` skips the check for another live process that owns the issue (that check is part of resuming). A host must never restart an issue it is still running; wait for the first run to exit.

Use `--restart` only when a person, or the host acting on a person's answer, has dealt with the handoff. Passing it on every run turns the gate off entirely, and the same handoff repeats.

## `--continue-pr` for hosts

`work <issue> --continue-pr` (#1468) continues the issue's open pull request instead of stopping on `existing-pr-detected`. A host uses it to refresh a PR that has fallen behind or conflicts with the mainline. The flag is additive: without it, nothing changes. On the lean `work` / `work-lean` verb it is an entry path rather than a run: it adopts the issue's open PR, and is refused at exit 40 together with `--restart`, which it excludes. Before it pushes a new head, whether the verify gate answered green or `unknown`, it sets a ready PR back to draft and reads it back as one. The PR stays a draft (`prState: "draft"`) until a person or a later run marks it ready. If the draft state cannot be read or set, nothing is pushed and the call exits 30. A red gate, a base conflict or an unchanged head leaves the draft state alone.

What it does:

- **Finds the PR.** Before explore, it lists the open PRs (`gh pr list --state open --limit 500`) and keeps those that close the issue in their body or name it in their branch. Exactly one must match, its head must be in the same repository, and its base must be the mainline. Otherwise the run stops before the branch step with one of the caps below, and nothing is written.
- **Merges the mainline into the PR head.** The branch step checks out the PR head as it is on the remote and merges `origin/<mainline>` into it with a merge commit. It never rebases. A conflicted merge is left in progress in the worktree, and the developer is told to resolve the markers and finish the merge, and to do no other work. The base of the cycle is the mainline tip, so the gates and the reviews judge the PR's whole diff against the mainline.
- **Pushes a fast-forward.** At commit-pr the PR branch is fast-forwarded to the result and pushed with a plain push. It never force-pushes, never opens a second PR and never runs the ops fallback. The PR's title and body are not changed.
- **Stops if someone else pushes.** At the start of each later step, and before a lens-fix round moves its worktree, it checks that the remote head is still one of its own commits. A push someone else made in between is rejected, never overwritten. If someone else pushed to it, deleted it or rewound it, the run stops on `continue-pr-head-moved`.

Limits:

- **One issue.** `--continue-pr` with more than one issue is refused with exit 40 (`bad-arguments`).
- **A terminal state still needs `--restart`.** A `merged`, `handoff` or `aborted` state file is refused with exit 40 as before. Pass `--restart --continue-pr` to run the issue again.
- **`PI_ENSEMBLE_PR_PREFLIGHT` is ignored.** The lookup always runs in this mode.
- **A red mainline parks the refresh.** When the verify command already fails at the mainline tip, commit-pr stops on `integration-verify-failed` and nothing is pushed. Fix the mainline first.
- **At most 500 open PRs.** A full page cannot prove that only one PR matches, so the lookup fails closed with `continue-pr-not-found`.
- **GitHub only.** Another forge gives `continue-pr-not-found`, and the lookup is refused **before** any forge call runs — a GitLab cycle never issues `gh` to discover this. The check is GitHub-only by construction because it reads the PR **body** for a closing keyword, which GitLab's MR list does not carry.

## `--adopt` for hosts

`work-lean <issue> --adopt <branch-or-commit>` runs the engine on work that already exists instead of building a head: the commits a stopped cycle left on a `refs/pi-rukas/stop-salvage/issue-<N>/<tree>/<sha>` reference (see [troubleshooting.md](troubleshooting.md) → "The handoff names a stop-salvage ref"), or on a branch no later run took over. The run seeds its branch, base and head from that work and **enters at the review side of the walk** — `ready` answers with the seeded `adopted` verdict carrying the resolved head, the walk goes `ready → publish → review` and the `direct` step is never reached (its handler resets the worktree to the base, and a reset would throw the adopted commits away). The entry flags `--restart`, `--continue-pr` and `--adopt` are mutually exclusive and refused together at exit 40 (`bad-arguments`).

What the entry check accepts, and refuses closed **before a record is written** (each refusal exits 40 with the check's own words; nothing is pushed, no tree is touched):

- **The rev resolves to a commit** in this clone. A branch name, an oid, or the salvage ref the handoff printed — all accepted; the record is seeded with the resolved 40-hex oid, never the rev. When the ref's own name ends in an oid (the salvage ref's shape), the resolved commit must equal it: a copy-paste of another run's sha under this name is a refusal, not an adoption.
- **The head descends from the run's base** (git's own ancestry probe). An unrelated history is refused — the two-dot diff of such a head would name paths the run never touched. A probe that could not answer is a refusal, never a "yes".
- **The range `base...head` touches no gate file** (`AGENTS.md`, `.github/`, `.pi/`, `agents.json`, doctrine prose, `.gitmodules`): a run cannot adopt its way past what a review of its own diff would have refused. An unreadable range is a refusal.
- **The run's worktree is clean** (`git status --porcelain -uall`): an adoption takes commits, not the bytes beside them. A dirt read that could not answer is a refusal.
- **No caller test commands ride an adoption**: `--verify-full`, `--verify-test`, `--verify-roster`, `--test-dir` and `--test-glob` steer the BUILD (`direct`'s gate), and an adoption has no build — the head it adopts is the head the CI tier runs. The combination is refused at exit 40 (`bad-arguments`).
- **`--unprepared draft` does not ride an adoption either**: the draft mode excuses a build the run never verified, and an adoption builds nothing — its head is judged by the gate the run itself executes. `--unprepared` with `--adopt` is refused at exit 40 (`bad-arguments`).

**An issue that already has a run on record in this clone** (#3084): a record of the same commit answers for it, replayed when the run is finished and resumed when it is not. A finished run of anything else (another adopted commit, or a built head) is superseded, as `--restart` supersedes it, and the adoption runs fresh. The earlier run's pull request is usually still open, and the publish step does not rewrite a branch under review: push the newer commit to that branch first. A run of anything else that has not finished is refused at exit 40, and its record is left as it was: resume it without `--adopt`, or wait for it to end.

Adoption changes no permission: the run reviews, gates and lands the adopted head by the ordinary rules (`PI_ENSEMBLE_LEAN_DIRECT_LAND`, the certificate, the CI tier), and its host line names the adoption (`— adopted existing head <sha>`).

The caps (each has a row in [troubleshooting.md](troubleshooting.md)):

| Cap | When | Before the branch step |
|---|---|---|
| `continue-pr-ambiguous` | Two or more open PRs match the issue. `evidence` lists them. | yes |
| `continue-pr-fork` | The one match comes from a fork. | yes |
| `continue-pr-not-found` | No PR matches, or the lookup could not prove exactly one (a `gh` error, unreadable output, a full page, a forge that is not GitHub). | yes |
| `continue-pr-unsafe-head` | The head branch name is unsafe or is the mainline, the PR's base is not the mainline, the local branch is ahead of or diverged from the PR head, or another worktree holds the branch at another commit. | yes |
| `continue-pr-head-moved` | The PR head changed after the lookup, or someone else pushed to it, deleted it or rewound it during the run. | no |
| `continue-pr-unresolved` | At commit-pr the merge is still unfinished: a conflict, a leftover conflict marker, or a history that no longer has the PR head as its first parent. Nothing is pushed. The handoff removes the worktree unless it is listed as retained; its files are on the stop-salvage ref, but the merge state is not, so `--restart --continue-pr` redoes the merge. | no |

Any other failure in this mode stops on `step-failed:branch` or `step-failed:commit-pr`. A successful run ends like any other cycle that opened a PR, usually `awaiting-human-merge` with exit 10, and the result carries `issues[].continuedPr`. A host detects the flag with `verbs.work.flags` and `features.continuePr` in `--capabilities`.

## `--capabilities` answer

`pi-rukas-headless --capabilities` prints one JSON object to stdout and exits 0. The object describes what **this specific build** of pi-rukas-headless supports.

### Schema

```
{
  "schemaVersion": 5,          // the version of the capabilities object itself
  "version": "0.12.79",        // the pi-rukas build version (extension/package.json)
  "commit": "abc1234…" | null, // the commit the build was made from; null when nothing records it
  "contracts": {
    "exitCodes": {
      "version": 3,             // the exit-code contract version
      "values": { "merged": 0, "handoff": 10, … }  // the full EXIT object
    },
    "resultSchema": {
      "version": 5,
      "caps": { "fixed": ["adversarial-infra-failure", …], "templates": [{ "prefix": "verify-failed:", "parameter": "step", "values": ["explore", …] }, …] },
      "failureKinds": ["provider", "timeout", "guard", "process", "crashed", "verify", "environment", "forge-refused", "driver", "setup", "no-spec", "needs-decision", "direct-empty", "land-refused", "cap"]
    },
    "ndjson": {
      "version": 1,
      "stable": { "version": 1, "kinds": { "step-started": ["step", "at", "round"], … } }
    }
  },
  "verbs": {
    "work": { "flags": ["--base", "--json", "--merge", "--spec-intake", "--restart", "--continue-pr", "--adopt", "--verify-full", "--verify-test", "--verify-roster", "--test-dir", "--test-glob", "--timeout", "--unprepared"] },
    "work-lean": { "flags": ["--base", "--json", "--merge", "--spec-intake", "--restart", "--continue-pr", "--adopt", "--verify-full", "--verify-test", "--verify-roster", "--test-dir", "--test-glob", "--timeout", "--unprepared"] },
    "plan": { "flags": ["--dry-run", "--file", "--type", "--context", "--reviewed-digest", "--issue", "--template", "--original", "--json", "--start", "--resume", "--answer", "--retry", "--confirm"] },
    "research": { "flags": ["--tier", "--context", "--json"] },
    "agents-md": { "flags": ["--deep", "--json"] },
    "lens-review": { "flags": ["--base", "--head", "--since", "--full", "--context", "--pr", "--json"] },
    "merge-audit": { "flags": ["--branch", "--limit", "--report", "--from", "--json"] },
    "merge-check": { "flags": ["--base", "--head", "--pr", "--ticket", "--ci", "--check", "--evidence", "--fix-round", "--recheck", "--json"] },
    "wiki": { "flags": ["--raw", "--out", "--full", "--json"] }
  },
  "inputs": [                  // every PI_ENSEMBLE_* input this build or its wrapper reads
    { "name": "PI_ENSEMBLE_MAX_WORKSTREAMS", "type": "integer", "default": 6, "scope": "cycle" },
    { "name": "PI_ENSEMBLE_VERIFY_TIMEOUT_MS", "type": "duration-ms", "default": 600000, "scope": "cycle" },
    // #1509 — the develop-tier bound is now per tier; each reads its own knob,
    // then PI_ENSEMBLE_VERIFY_TIMEOUT_MS, then its `.pi/*-timeout-ms` file.
    { "name": "PI_ENSEMBLE_VERIFY_SUITE_TIMEOUT_MS", "type": "duration-ms", "default": 1800000, "scope": "cycle" },
    { "name": "PI_ENSEMBLE_VERIFY_FAST_TIMEOUT_MS", "type": "duration-ms", "default": 600000, "scope": "cycle" },
    { "name": "PI_ENSEMBLE_VERIFY_SMOKE_TIMEOUT_MS", "type": "duration-ms", "default": 600000, "scope": "cycle" },
    { "name": "PI_ENSEMBLE_MODEL_<ROLE>", "type": "string", "default": null, "scope": "cycle",
      "members": ["DEVELOPER", "OPS", "EXPLORE", "ADVERSARIAL_DEVELOPER", "CODE_REVIEW_SPECIALIST"] },
    { "name": "PI_ENSEMBLE_NO_SSH", "type": "boolean", "default": false, "scope": "wrapper" },
    { "name": "PI_ENSEMBLE_ISSUE_IMAGES", "type": "boolean", "default": true, "scope": "cycle", "manifestVersion": 1 },
    …
  ],
  "files": [                   // the .pi/* project files a cycle reads
    { "path": ".pi/verify-cmd", "kind": "command", "whenAbsent": "verify command derived from the repo" },
    …
  ],
  "features": {
    "resultFromMemory": true,   // #1189 — result from in-memory state, not the state file
    "cycleDeadline": true,      // #1238 — a cycle deadline that parks with a handoff
    "cycleDeadlineHandoffAllowance": true, // #1593 — the deadline bounds the step in flight
    "handoffChannel": true,     // #1327 — PI_ENSEMBLE_HANDOFF_CHANNEL=host
    "restartClearsAttention": true, // #1327 — --restart clears needs-human-attention
    "failureReason": true,      // #1367 — issues[].failure in the result
    "usageByRole": true,        // #1368 — issues[].usage.byRole in the result
    "usageTools": true,         // issues[].usage(.byRole).toolCalls/toolErrors and issues[].driver
    "usageCostFromProvider": true, // issues[].usage(.byRole).costFromProvider
    "continuePr": true,         // #1468 — --continue-pr and issues[].continuedPr
    "repeatParkGuard": true,    // #1743 — parks are remembered; a third identical start is refused
    "workLeanVerb": true,       // #1883, #2837 — true while any verb dispatches the lean engine: `work` and `work-lean` run runWorkLean
    "workLeanResultSchema": 5,  // #1920 — work-lean writes the schema-5 result with issues[].prState
    "leanDeadline": true,       // #1920 — work-lean honours --timeout / PI_ENSEMBLE_CYCLE_DEADLINE
    "leanHandoffHost": true,    // #1920 — PI_ENSEMBLE_HANDOFF_CHANNEL=host suppresses lean's posts
    "leanFailureCause": true,   // #1920 — issues[].failure.cause where the run recorded a kill
    "leanGates": true,          // issues[].gates — the run's gate events on the result document
    "timeoutFlagPrecedence": true, // #2362 — work-lean's --timeout outranks PI_ENSEMBLE_CYCLE_BUDGET_MS
    "issueSpec": true,          // work and work-lean read the manifest's approved spec and write the tehas:spec v1 block
  },
  "resources": { … }            // #1325 — the host budget and limits; see Resource report
}
```

### Field descriptions

| Field | Source | Meaning |
|---|---|---|
| `schemaVersion` | `CAPABILITIES_VERSION` constant | Version of the capabilities object shape. Bump when the shape changes. Version 2 (#1326) gave each `inputs[]` entry a `type`, `default` and `scope`, dropped `readBy`, and added `files`. Version 3 (#2837) added the classic bridge's verb key and moved `verbs.work.flags` to the lean list — a key added to `verbs` is a shape change, not an addition to one field. Version 4 (#2950) removed that key and the classic driver with it — a key removed from `verbs` is the same kind of shape change. Version 5 added the `merge-audit` verb key and the `unchecked` exit code. |
| `version` | `extension/package.json` `version` | The pi-rukas version of the build. |
| `commit` | `.pi/pi-rukas-commit` (baked by the image), else the pi-rukas checkout's HEAD | The git commit the build was made from. `null` when neither exists (e.g. an install copied without `.git`). |
| `contracts.exitCodes.version` | Named constant in `exit-code.ts` | Version of the exit-code contract. The 8 named values are stable within a version. |
| `contracts.exitCodes.values` | The `EXIT` object | The complete mapping of exit-code names to values. A caller can check for the presence of a named code. |
| `contracts.resultSchema.version` | Named constant in `result.ts` | Version of the `--json` result schema. |
| `contracts.resultSchema.caps` | `caps.ts` | Every value the result's `cap` can take (see "The `cap` vocabulary"). |
| `contracts.resultSchema.failureKinds` | `FAILURE_KINDS` (`failure.ts`) | Every value the result's `failure.kind` can take (see "The `failure` object"). |
| `contracts.ndjson.version` | `NDJSON_VERSION` | Version of the NDJSON progress schema. |
| `contracts.ndjson.stable` | `NDJSON_STABLE_VERSION`, `NDJSON_STABLE_FIELDS` | The stable kinds and their guaranteed `event` fields (see "The stable subset"). |
| `verbs.work.flags` | `WORK_LEAN_FLAGS` array | The flags the lean `work` verb accepts, in the order its parser accepts them (#2837: `work` runs the lean engine, so it publishes the lean list). An unknown flag in a caller's argv means "not supported" and is refused with exit 40. `--restart` and `--continue-pr` are accepted here (`--adopt` is accepted on this verb only); on the lean verb they are the entry flags, the restart of a terminal record, the adoption of the issue's open PR, and the adoption of an existing head or stop-salvage ref ([`--adopt` for hosts](#--adopt-for-hosts)). |
| `features.workLeanVerb` | Constant `true` | `true` for as long as ANY verb dispatches the lean engine (#1883, #2837). In this build `work` and `work-lean` are that verb — two published keys, one entry (`runWorkLean`), one document. Its presence is what lets a host read `verbs.work.flags` as the lean list; a build without it has no verb that runs lean and lists the classic flags for `work`. |
| `verbs.<subcommand>.flags` | `PLAN_FLAGS`, `RESEARCH_FLAGS`, `AGENTS_MD_FLAGS`, `LENS_REVIEW_FLAGS`, `MERGE_AUDIT_FLAGS`, `MERGE_CHECK_FLAGS`, `WORK_LEAN_FLAGS` | The flags each subcommand accepts (#1021, and #1883 for `work-lean`). A subcommand absent from `verbs` is not in this build. |
| `inputs[].name` | `HEADLESS_INPUTS` (`inputs.ts`) | An environment variable the build reads. A name with `<ROLE>`, `<SEAM>` or `<LENS>` is a family: `<ROLE>` is a role name, `<SEAM>` a decision-seam id and `<LENS>` a code-review lens name, upper-cased with `-` → `_` (e.g. `PI_ENSEMBLE_MODEL_DEVELOPER`). |
| `inputs[].members` | The role list (`roles.ts`), the seam registry (`decision-seam-registry.ts`) and the bundled lens roster (`lens-roster.ts`) | Present on every family: the ids its placeholder takes in this build. A name with any other id, such as the typo `PI_ENSEMBLE_MODEL_REVIEWER`, is read by nothing and leaves the default in place. `<ROLE>` lists the spawned roles (the parent session has no per-role variable). `<SEAM>` lists the seams that read env config; the grandfathered policy judge does not. `<LENS>` lists the lenses shipped with the build; a lens added to the installed skills dir is not listed. Independent of `values`: `PI_ENSEMBLE_DECISION_MODE_<SEAM>` has both. |
| `inputs[].type` | Hardcoded | `boolean` (`1` on, `0` off), `integer`, `number` (see `unit`), `duration-ms`, `string`, `path`, `list` (joined by `separator`) or `enum` (one of `values`). |
| `inputs[].default` | Hardcoded; about 50 of them are checked against their live reader functions | The behaviour when the variable is unset. `null` means unset by default, with the fallback described in [configuration.md](configuration.md#environment-variables). |
| `inputs[].scope` | Hardcoded | Who sets it: `cycle` (changes what a cycle does), `sandbox` (the sandbox wrapper), `interactive` (the Pi UI only), `install` (path overrides), `wrapper` (read only by the `bin/pi-rukas` sandbox wrapper on the host, before the container starts; it has no effect on a cycle started without the wrapper, including `pi-rukas-headless` run directly), `internal` (pi-rukas sets it on its own children, or the wrapper on its container; a host must not), `test` (smoke tests only). |
| `inputs[].manifestVersion` | Hardcoded | Present on the two issue-image inputs: the manifest format version the build understands. `spec` and `approvedText` are additive fields of version 1 (see [Approved spec for hosts](#approved-spec-for-hosts)); a reader ignores fields it does not know. |
| `files[]` | `HEADLESS_FILES` (`inputs.ts`) | The `.pi/*` files a cycle reads from the project (`path`, `kind`: `command` / `hook` / `config`, and what happens `whenAbsent`). Files the driver writes, such as `.pi/work-state/`, are state, not input, and are not listed. |
| `features.resultFromMemory` | Constant `true` | `true` when the result is taken from the driver's in-memory state rather than re-reading the state file (#1189). |
| `features.cycleDeadline` | Constant `true` | `true` when a cycle that hits its deadline parks with a handoff rather than being killed (#1238). |
| `features.cycleDeadlineHandoffAllowance` | Constant `true` | `true` when the deadline is where step work ends: children running at `PI_ENSEMBLE_CYCLE_DEADLINE` are stopped there, the handoff runs within `PI_ENSEMBLE_HANDOFF_TIMEOUT_MS` after it, and a step that ended past the deadline records `deadline` as the cycle's cap (#1593). A host sets the deadline to its kill minus that allowance. |
| `features.timeoutFlagPrecedence` | Constant `true` | `true` when `work-lean`'s explicit `--timeout <minutes>` outranks an exported `PI_ENSEMBLE_CYCLE_BUDGET_MS` (#2362): the flag is one caller's word about one run and the env value is the host's default for all of them, so `--timeout 165` under a 60-minute budget runs 165 minutes and prints one `WARN` line naming both values and which won. `PI_ENSEMBLE_CYCLE_DEADLINE` outranks both (it is absolute, and its setter owns the clock), and a resumed run keeps the arm its first round persisted whatever `--timeout` says now. The roster says what the build ships, so it is a constant: an operator who runs `PI_ENSEMBLE_TIMEOUT_FLAG_PRECEDENCE=0` has chosen the pre-#2362 order — where the exported budget outranked the flag, and the switch at `"0"` logs nothing at all, no line for any row — not told the build lacks the rule. |
| `features.issueSpec` | Constant `true` | `true` when `work` and `work-lean` read an approved spec from the issue's manifest, stop before any work on one that does not verify, and with `spec.block: 1` end the PR body in one `tehas:spec v1` block: see [Approved spec for hosts](#approved-spec-for-hosts). |
| `features.handoffChannel` | Constant `true` | `true` when the build honours `PI_ENSEMBLE_HANDOFF_CHANNEL` and carries the handoff in the result (#1327). |
| `features.restartClearsAttention` | Constant `true` | `true` when `--restart` overrides the attention gate and clears `needs-human-attention` (#1327). See [`--restart` for hosts](#--restart-for-hosts). |
| `features.failureReason` | Constant `true` | `true` when the result carries `issues[].failure`, the reason behind its `cap` (#1367). |
| `features.usageByRole` | Constant `true` | `true` when the result's `usage` carries `byRole`, failed dispatches included (#1368). |
| `features.usageCostFromProvider` | Constant `true` | `true` when the result's `usage` and its `byRole` rows carry `costFromProvider` wherever Pi (1.5 or later) marks a cost billed or estimated. Absent with this flag set means the child Pi carried no mark. |
| `features.repeatParkGuard` | Constant `true` | `true` when a park is remembered per (issue, cap) whether or not a comment was posted, `issues[].handoff.repeat` publishes `{count, firstAt, marker}`, and a third identical start is refused with `cap: "repeat-park"` and exit 40 (#1743). See [Parks for hosts](#parks-for-hosts). |
| `features.continuePr` | Constant `true` | `true` when `work` accepts `--continue-pr` and the result carries `issues[].continuedPr` (#1468). See [`--continue-pr` for hosts](#--continue-pr-for-hosts). |
| `features.workLeanResultSchema` | `RESULT_SCHEMA_VERSION` (`result.ts`) | The result schema `work-lean` writes, present only on a build that writes it (#1920). The value is `5`; a host reads `issues[]` exactly as it does `work`'s, plus the lean-only `issues[].prState` (`ready` / `draft` / `none`) and `issues[].reviewComplete`. `ready` is what the forge was read to say, never what the run asked for: where `review` marked a certified head's PR ready (`PI_ENSEMBLE_LEAN_DIRECT_LAND=1`, or that same generic switch plus a recorded skipped-review arm with the separate `PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP_LAND=1` opt-in and recorded operator decision) and `land` leaves the merge to a person (also where every required check passed and GitHub still answers `BLOCKED`, for example for a missing approval), the run ends at exit 10 with `ready` and `awaiting-human-merge`, and a PR whose state could not be read back, or that `land` found moved, closed or not mergeable, is `draft`. `reviewComplete` is `true` only where the newest `review` step returned `done` and no `publish` attempt follows it (`reviewCompleteOf`, `work-lean-pr.ts`); a review skipped by `PI_ENSEMBLE_LEAN_DIRECT_REVIEW_SKIP=1` is never complete, and `gates.review.skipped` is true. A log holding no `review` step at all is `false`, never a default `true`: `publish` is followed by `review`, so a `ready` PR with no review step was never reviewed. The key is written ONLY on the two arms that carry a cap: normally `reviewComplete: false` pairs with `review-incomplete` and `reviewComplete: true` with `awaiting-human-merge`. An explicitly opted-in completed skipped arm is the exception: `reviewComplete: false` pairs with `awaiting-human-merge`, and `gates.review.skipped: true` says that no reviewer judged the head; `gates.handback.verified` is false for that arm. A merged run, a draft, or a run that never reached `publish` has no cap to pair with and gets no key; `prState` and `status` are the answer there. A `ready` PR whose newest `review` step recorded a stop, died without answering, was never dispatched, or whose verdict does not cover the shipped head carries `review-incomplete` with `reviewComplete: false` (both exit 10, like every lean handback). On a build publishing `features.leanGates`, `gates.review` is that newest step's own record and carries its `kind` and `skipped`: `done` or `error`, with `skipped: true` only for the switch-skipped arm, and `null` when the newest `review` step left no outcome or another kind. `gates` cannot explain a `reviewComplete: false` whose newest review looks complete: that is the head-binding arm, and only the field says it. Absent from the document means the build predates the field — read that absence as "the build does not answer", never as "the review was short". Absent means the build writes lean's own document and has no `prState` to switch on — refuse the image rather than guess. See [lean.md → Running it](lean.md#running-it). |
| `features.leanGates` | `true` | The lean run's GATE EVENTS are on the host's document: `issues[].gates` carries `verify` (every `ci` verdict in the order the run walked them, each red with the tier that failed and the criterion ids it answers for, and each entry with `projectTestsRan`, `newlyFailing` and `newlyFailingTotal` read off its step's project-test roster — the tests the roster ran at head, and the head failures its base run did not also fail — all three `null` on an entry whose step recorded no roster; a red the roster caused carries its record, so `newlyFailing` names the tests that turned it red, while a green's is `[]` with `0` by construction; `newlyFailing`/`newlyFailingTotal` alone are `null` beside a count when the record's 200-name base list is full and cannot make the comparison), `review` (the step's `kind` and `skipped`: `done` when the proof review returned, `error` when it threw, and `skipped: true` when the measurement-arm switch skipped it), and `handback` (the step's reason, and the head it shipped with the gate's verdict about that exact head). `gates.handback.reason` keeps the handback step's own line (for example `handback comment posted`); it is not the refused `land` step's reason, which is published in `issues[].failure.message` with kind `land-refused`. A `ci` green that excused a red full tier also carries `excused` on its `verify` entry: `names` (the failing lines the base commit also printed, at most 20 of at most 200 characters), `total` (the true count) and `baseSha`. The key is absent on every other entry, so a host that does not read it sees no change. **Every list the projection caps at its print bound (16 entries) carries a sibling integer `<name>Total` holding the full count BEFORE the cut**, so a cut list is never indistinguishable from a complete one: a host detects a cut with `Total > <name>.length`, and below the cap the two are equal. The marker exists on `verify[].tiers` (`tiersTotal`), `verify[].criteria` (`criteriaTotal`) and `verify[].newlyFailing` (`newlyFailingTotal`). It follows the NULL rule beside its list — a `<name>` that is `null` has a `<name>Total` of `null`, never `0` — and counts the entries that survive the projection's own filtering, so lanes the redaction empties and criterion ids that are not `AC<n>` are in neither number. `gates.verify` is not capped and carries no marker. `gates.verify[].kind` is one of `green`, `red` or `error`: the third is the engine's record of a gate whose handler threw, an infrastructure failure and not a verdict about the code, and such an entry publishes its attributions as `null` — never as a red attribution. **Two absence rules, and which field follows which is decided here:** every field inside `gates` follows the NULL rule — the record holds no value, the field is an explicit `null`, so "this run had no review" and "this build never looked" stay different facts — while `prState` and `reviewComplete` keep the OMISSION rule, where the absence of the key is itself the answer. `gates` itself is omitted entirely on a build from before the object existed; read this flag first and treat its absence as "do not read `gates`", never as "the run froze nothing". |
| `resources` | `resourceReport()` (`resource-budget.ts`) | The host budget and the limits a cycle started now would run with, read when the answer is built. See [Resource report](#resource-report). |

### Parks for hosts

**This section is the rule; [configuration.md](configuration.md#environment-variables) and [troubleshooting.md](troubleshooting.md) point here rather than restate it.**

A park is a cycle stopping to ask a human something: `intent-park` (the issue does not say enough to build from), `plan-spec-mismatch` (the plan matches no deliverable), `existing-pr-detected` (the issue's PR is already open). pi-rukas remembers one per (issue, cap) in `.pi/work-state/<N>/park-<cap>.json` — the reason it fired for, a sha256 of the issue title + body it was judged against, how many cycles have parked that identical combination, how many of those actually REPORTED it, when the first did, and the handoff marker the last one published. The record is written whichever handoff channel ran, so a host-owned cycle (which posts no comment) is remembered too; on that channel `handoff.commentUrl` is simply absent and the handoff's repeat line says so instead of printing a URL.

`issues[].handoff.repeat` carries `{count, firstAt, marker}` when this park repeats one already recorded — `count: 2` on the second report of the same park.

**The third identical start is refused**, before any step is dispatched: `cap: "repeat-park"`, `status: "not-started"`, exit 40, no `handoff` field, and no state file written, because the guard reads the record rather than the (previous cycle's) state file. The result carries the guard's own fields — the arming issue, the cap, the reason and both counts — in `issues[].failure`, not in prose a host would have to parse.

What the guard REFUSES on is narrower than what it REMEMBERS, and each limit exists because the guard was once refusing something it had not earned:

- **Only the two deterministic parks can refuse** — `intent-park` against an unchanged issue text, and `existing-pr-detected` while that same PR is still open. `plan-spec-mismatch` is counted and published in `handoff.repeat` but never refused: the planner is a model, and a re-run may genuinely answer differently.
- **The threshold counts REPORTED parks** (`deliveredCount`), not attempts: a forge comment that exists, the label verified, or the body handed to the host. Two cycles whose posts both failed have not told anyone anything, so they do not arm a refusal that would silence the first report that gets through.
- **The forge is re-read before an open-PR refusal.** The record remembers a GitHub state; a PR someone closed, merged or retargeted since is not a reason to stop, and a record whose PR number cannot be read cannot be confirmed at all. Both fail open.
- **Every issue in the group is checked** — a grouped cycle for #10+#11 must not start because only the primary was clean. Only the issue that armed the guard carries the `repeat-park` cap and the counts; a sibling is reported `not evaluated: the group was refused because #<N> …`, because nothing ever looked at it and saying otherwise would invent a verdict.
- **A record older than the artifact sweep's 14-day floor is ignored** (one clock owns both the record's life and the sweep that deletes its directory), and **a merge clears the issue's records** — landed work is not a reason to refuse a later start.

**What clears a refusal:** editing the issue body (the fingerprint is the title + body, so any substantive edit makes the next park report in full); or `PI_ENSEMBLE_REPEAT_PARK=0` to report it regardless. `--restart` does NOT bypass it — an unchanged issue re-run by a factory is exactly the shape this stops. `--continue-pr` stands the guard down for the **open-PR park only**, because continuing that PR *is* the documented remedy for it; it does not waive an `intent-park` refusal, since continuing a PR does nothing about what the issue says.

**On the `host` channel the guard covers every cap, through a second memory.** The record above exists for the three parks a cycle can reach twice, and a `host` cycle leaves nothing on the forge for anything else to notice — no comment, no `needs-human-attention` label, and `--restart` wipes the state file. So a park outside those three caps (a lens round cap, `verify-failed:develop`, `step-failed:explore`) left no memory anywhere and was re-run on every factory cycle. pi-rukas now also keeps a host-only signal at `.pi/work-state/<N>/host-parks.json` — one row per (cap, cause, issue-text fingerprint) a host handoff actually **published**, where published means the handoff handed a non-empty body to the host. Two published and the third start is refused in exactly the shape above (`cap: "repeat-park"`, exit 40, zero dispatches, no state file). It is pi-rukas' own file, not a forge artefact: it posts nothing and labels nothing, and `handoff.labelSkipped: "host-channel"` records the label as declined by contract. It obeys the same rules as the covered guard — `--restart` does not bypass it, an edited body or `PI_ENSEMBLE_REPEAT_PARK=0` does, a merge clears it, a row older than the same 14-day floor arms nothing, and an unreadable body or malformed file fails open.

**It fails open in every direction** an honest judgement is impossible: an unreadable issue body (the guard will not call an issue it could not read "unchanged"), an expired or malformed record (a `count` that is not a non-negative integer, a `deliveredCount` above `count`, a timestamp that is not a finite date — each is treated as ABSENT, never trusted, because the refusal it feeds is a hard stop).

### How a caller uses this

```bash
# Check before starting a cycle:
caps=$(pi-rukas-headless --capabilities)
for name in PI_ENSEMBLE_MAX_WORKSTREAMS PI_ENSEMBLE_VERIFY_TIMEOUT_MS; do
  echo "$caps" | jq -e --arg n "$name" 'any(.inputs[]; .name == $n)' >/dev/null \
    || { echo "This build does not read $name"; exit 1; }
done
echo "$caps" | jq -e '.features.cycleDeadline == true' \
  || { echo "This build has no cycle deadline"; exit 1; }
# A family member: refuse a role the build does not have.
echo "$caps" | jq -e --arg m "REVIEWER" \
  'any(.inputs[]; .name == "PI_ENSEMBLE_MODEL_<ROLE>" and (.members | index($m)))' >/dev/null \
  || { echo "PI_ENSEMBLE_MODEL_REVIEWER is not a role"; exit 1; }
```

An unknown name (no matching key in `features`, `inputs`, `files`, `verbs`, or a verb's `flags`) means the build does not support it. The caller fails closed — it does not guess or fall back.

### Baking the commit

The image publish workflow passes `GITHUB_SHA` as a build arg, and the Dockerfile bakes it into `.pi/pi-rukas-commit` under the install root, but only when it is a full 40-hex SHA. Without the marker, a pi-rukas git checkout reports its own HEAD (a root that only sits inside another repository does not). With neither, `commit` and the result's `buildCommit` are `null`; the version is always in `version` / `buildVersion`.

## Relationship to `docs/configuration.md`

`inputs` is the machine-readable list of every `PI_ENSEMBLE_*` variable read under `extension/src/` or by the sandbox wrapper; [configuration.md](configuration.md#environment-variables) is the human-readable description. `test-headless-inputs.ts` scans `src/` for env reads (property, index, destructuring and name-literal forms) and fails when a read is missing from `inputs` or an entry is no longer read. A key built at runtime (`` `PI_ENSEMBLE_MODEL_${role}` ``) must be on the test's explicit allowlist, which maps it to its family entry. The test also checks about 50 listed defaults (numeric, list and boolean) against their live reader functions; the others are checked only in review. A new input therefore has to be listed in `inputs.ts` and described in configuration.md in the same change.

Variables read only by the sandbox wrapper (`bin/pi-rukas` and the image entrypoint, e.g. `PI_ENSEMBLE_NO_DOCKER_SOCKET`, `PI_ENSEMBLE_NO_SSH`, `PI_ENSEMBLE_IMAGE_DIRS`) configure the sandbox launch, not the runner. They are listed with scope `wrapper`, so a host that fails closed can tell "the wrapper reads this" from "nothing reads this". `test-headless-inputs-wrapper.ts` scans those scripts for expansions (`$PI_ENSEMBLE_X`, `${PI_ENSEMBLE_X…}`) and fails when one is unlisted, when a `wrapper` entry is not read there or is also read in `src/`, or when a family's `members` drift from the list they are derived from.

What the wrapper does with the host besides reading `PI_ENSEMBLE_*` — which directories it bind-mounts, and what it forwards from the host environment — is documented in [sandbox.md](sandbox.md) (the bind-mount table and the GitLab section) rather than here; the tables above describe the variables, that page describes the launch.
