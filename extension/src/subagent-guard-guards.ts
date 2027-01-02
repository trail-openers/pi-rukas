/**
 * The mode-independent guard registration block shared by the two child
 * entry points: registerSubagentGuard (the full pi-rukas extension in
 * strict/headless mode) and child-guards.ts (the companion loaded into every
 * trust-mode child, #926). Extracted VERBATIM from
 * permission-subagent-guard.ts (#926) so the call order, comments and
 * placement-before-every-bypass stay byte-identical in both children.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerBroadcastKillGuard } from "./broadcast-kill-guard.ts";
import { registerForgeReadGuard } from "./child-forge-read-guard.ts";
import { registerClaudeAuthGuard } from "./claude-auth-guard.ts";
import { registerDeveloperPushGuard } from "./developer-push-guard.ts";
import { execp } from "./exec.ts";
import { unrefGateIntegrityChannel } from "./gate-integrity.ts";
import { registerGitConfigWriteGuard } from "./git-config-write-guard.ts";
import { registerHeadlessDriverGuard } from "./headless-driver-guard.ts";
import { registerIssueCreationGuard } from "./issue-creation-guard.ts";
import { registerMemoryWriteGuard } from "./memory-write-guard.ts";
import { registerMergeGuard } from "./merge-guard.ts";
import { registerDestructiveGitGuard } from "./permission-subagent-guard.ts";
import { registerPublicHygieneGuard } from "./public-hygiene-guard.ts";
import { registerReviewBashTimeout } from "./review-bash-timeout.ts";
import { registerReviewerWriteGuard } from "./write-fence-reviewer.ts";

/**
 * The options the hygiene guard is registered with, in every process that loads
 * a guard block (#1788 round 2).
 *
 * Passing NO options left `execFn` undefined and the push scan never asked git a
 * single question: the guard saw only the text sitting in the command's own
 * argv, so a private term in a commit message or an added diff line reached the
 * remote while the guard reported itself as working. The executor is named HERE,
 * at the registration site, rather than invented inside the guard: a guard whose
 * production behaviour depends on a value its call site does not show is a
 * guard nobody can audit by reading the call.
 */
const HYGIENE_OPTS = { execFn: execp, visibilityExecFn: execp };

export function registerModeIndependentGuards(pi: ExtensionAPI): void {
  unrefGateIntegrityChannel();
  // BEFORE every bypass below. Trust mode is the default on an interactive
  // host and sandbox mode is the default in a container, so a guard placed
  // after them would, in practice, never run — which is exactly the state that
  // let a subagent `git checkout` away an uncommitted deliverable and silently
  // revert two reviewed defect fixes.
  //
  // This is not a permission. The permission layers answer "is this role
  // allowed to run git?", and the answer is yes. This answers "may anything
  // destroy work the harness has not captured yet?", and the answer is no,
  // whatever the trust level — the container fence and the operator's trust
  // both protect the HOST, and neither protects the developer's own diff.
  // The read-only reviewer fence is role-scoped and must run before the
  // universal destructive-git rule so its own ref-moving refusal is visible.
  registerReviewerWriteGuard(pi);
  registerDestructiveGitGuard(pi);
  // #598 — same mode-independence for the second un-gated door: PM filed
  // three non-trivial issues inline in one session (#591/#592/#594) through a
  // self-judged "triviality test" with no oracle. A subagent that discovers a
  // missing ticket must report it to PM, not open the door itself. The guard
  // is shared with the parent guard (permission-guard.ts) so both layers
  // stay byte-identical.
  registerIssueCreationGuard(pi);
  // #912 — same mode-independence for the merge door: an ops subagent
  // holding a merge grant (none since #962) could merge on a developer's
  // self-report plus CI in trust/sandbox mode. The review ledger is the
  // structural floor; the guard fires before every bypass.
  registerMergeGuard(pi);
  // #1113 — the developer push ban, and the one guard in this list that is
  // ROLE-scoped rather than universal: it refuses `git push` only when
  // PI_ENSEMBLE_ROLE is `developer` (read in the hook body, so the parent and
  // every other role are untouched). The permission layer granted it —
  // agents.json had `"git push*": "allow"` for developer — and trust/sandbox
  // mode consult neither, which is how PM-authored "push your branch" briefs
  // reached the remote on 2026-10-11. Same placement reasoning as above: after
  // the bypasses it would never run.
  registerDeveloperPushGuard(pi);
  // #2797 — a child running the headless driver from its own bash is refused
  // here. The role clause of the push ban above is deliberately NOT copied:
  // nothing in any child role's job runs a driver, and the incident was a
  // developer's "probe" that completed a cycle in the MAIN worktree and posted
  // a handoff comment on a public issue. Reads (`--capabilities`, `--help`) and
  // prose that merely names the driver stay open, so the guard costs a child
  // nothing it needs.
  registerHeadlessDriverGuard(pi);
  // #1666 — a destructive vipune write (`vipune update -t`) is refused here too.
  // Before this block it was refused only through the agents.json verdict, which
  // trust-mode children never consult, so a /work child could rewrite a memory row.
  registerMemoryWriteGuard(pi);
  // A child must not change the operator's Claude Code session authentication.
  // This is a host-session guard, not a permission verdict: trust and sandbox
  // bypasses do not consult the role allowlist, so it belongs before them.
  registerClaudeAuthGuard(pi);
  // #2381 — a signal to every process of the uid (`kill … -1`, `pkill -u`, an
  // interpreter's `killpg(1, …)`) is refused here too. A child runs as the operator's
  // own uid with an unfenced bash, so nothing else stood between a reviewer's probe
  // and the operator's whole session; no agent task needs a uid-wide signal.
  registerBroadcastKillGuard(pi);
  // #1788 — a publish whose text carries a private term is refused here. The
  // repository is public and the check must run in the modes that are the
  // default, so it sits with the others rather than after them. This is its
  // ONLY registration: the block is reached by the companion (trust children),
  // by registerSubagentGuard (strict/headless children) and by the parent
  // through registerPermissionGuard, so one call here is one hook per process
  // — a second one would run the push scan's git calls twice per push.
  registerPublicHygieneGuard(pi, HYGIENE_OPTS);
  // #2140 — the one hook here that MUTATES rather than refuses: a reviewer's
  // bash call gets Pi's own per-call timeout, so a call that never returns
  // cannot hold the child's turn open (no steer lands while a tool call runs)
  // until the whole-child bound kills the review. It blocks nothing, so the
  // placement rule above does not drive it; it sits here because this is the
  // list both child entry points load, and the bound is a child-side bound.
  registerReviewBashTimeout(pi);
  // #2638 — a helper child reads the operator's forge credentials. The token file
  // sits in the operator's `gh`/`glab` config dir, the parent deliberately keeps its
  // own login, and trust/sandbox mode consults no allowlist — so nothing stood
  // between a `cat ~/.config/gh/hosts.yml` and a token in a helper's transcript.
  // Role-scoped inside the guard: `ops` is exempt, every other role (and an absent
  // role) is judged. Registered unconditionally: a child that was given no
  // protected set is refused rather than trusted, which is the only answer that
  // cannot be reached by forgetting a spawn-time step.
  registerForgeReadGuard(pi);
  // #2880 — a write into the SHARED repository configuration. Three identity
  // leaks into `.git/config` in one day (a rig whose `git init` had not run, a
  // reviewer's scratch probe in a directory that was not a repository, an
  // ad-hoc agent's placeholder identity), and every one of them was a `git
  // config` whose repository git found by walking UP out of the agent's own
  // directory. The permission layer cannot carry this: `agents.json` grants
  // `git remote*` and the map is inert in the modes that are the default, so
  // the rule lives here — the one list every child loads, ahead of every
  // bypass — beside the parent's own registration for the PM session. The payload
  // `env -S 'git config …'` is judged too: the classifier asks about an `env`
  // split-string payload as a command of its own, since env re-splits it and execs
  // what it gets (`git-config-env-split.ts`).
  registerGitConfigWriteGuard(pi);
}
