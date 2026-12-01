/**
 * public-hygiene-guard — the mode-independent `tool_call` hook that refuses an
 * agent command whose public text carries a private term (#1788).
 *
 * This repository is public. Agent-written issues, PR bodies, comments,
 * fixtures and commit messages carried private host names, addresses, private
 * project names and personal paths, and no mechanical check existed — AGENTS.md's
 * "Public repository hygiene" section is the prose rule, and prose is what
 * failed. This hook is the enforcement, in the same shape as `merge-guard.ts`
 * (#912) and `developer-push-guard.ts` (#1113): a `tool_call` hook registered
 * in `registerModeIndependentGuards`, ahead of every trust/sandbox bypass,
 * because a guard placed after them never runs in the modes that are the
 * default.
 *
 * ## What it refuses
 *
 * - `gh issue|pr|release create|edit|comment|review` — `--title`, `--body`,
 *   `--body-file`/`-F`, `--notes`/`--notes-file`, including inside `bash -c` and
 *   behind any process wrapper (`sudo`, `env`, `timeout`, `nohup`, `watch`,
 *   `xargs`, `exec`, `nice`, `command`);
 * - `gh api` writing to an `/issues`, `/pulls`, `/releases` or `/comments`
 *   path — `-f`/`-F` values, `@file` operands and `--input` files;
 * - `git commit -m`/`--message`/`-F`/`--file`;
 * - `git push` to a github.com remote — the outgoing commits' messages and
 *   ADDED diff lines, against the PRIVATE denylist only.
 *
 * A command whose raw text matches a publish shape (`gh pr|issue|release
 * create|comment|edit|review`, a `gh api` with a field flag, a `git` … `commit`
 * with a message flag) but whose publish the scan could not see at all is
 * refused too — see `public-hygiene-publish-shapes.ts`. The scan runs on github
 * CLIs only: a `glab` publish is not scanned here.
 *
 * ## What it never does
 *
 * Echo the term. Every refusal names a LINE NUMBER, a LOCATION or a CATEGORY
 * (see `public-hygiene-refusals.ts`), and the trace lines carry categories,
 * line numbers and lengths only. `traceWarn` is ungated stderr that the
 * headless console writer and the run transcript capture with no redaction in
 * front of it — #1417 learned that the hard way with a merge refusal that
 * quoted a held command. Here the quoted text would be the secret itself.
 *
 * ## Registration: exactly once per process
 *
 * Registered in `registerModeIndependentGuards` (subagent-guard-guards.ts) and
 * NOT in the parent-only direct list in `permission-guard.ts`. That block is
 * reached by every entry point — the companion (`child-guards.ts`, trust-mode
 * children) and `registerSubagentGuard` (strict/headless children), and the
 * parent reaches it through `registerPermissionGuard` — so one call there is
 * one hook per process. A second registration would run the push scan's git
 * calls twice per push, which is the failure mode #926's companion no-op
 * exists to prevent. `test-public-hygiene-guard.ts` pins the double-registration
 * case; `test-child-guards-extension.ts` pins the exact set.
 *
 * ## Public repositories only (#1788 round 1, PM design decision)
 *
 * The guard protects PUBLIC repositories. Before it asked, every repository was
 * checked — so a private backlog or a downstream factory's private project had
 * its commit messages, PR bodies and pushes refused on the operator's private
 * list, which is not privacy and is exactly the friction that gets a guard
 * disabled for the repositories that do publish. Each surface now resolves the
 * repository it writes to (`public-hygiene-target.ts`: the pushed remote, the
 * segment's `origin`, a `-R`/`--repo` flag, a `gh api` `repos/OWNER/REPO`
 * endpoint, or the forge's own slug) and asks `gh api repos/OWNER/REPO --jq
 * .private` — argv form, one bound, cached per process per repository. `true`
 * skips that surface; `false` checks it. Anything else — no remote, no `gh`, a
 * network failure, an unknown repo, an unparseable URL, a non-GitHub host —
 * CHECKS. Failing closed here costs a checked private repo; failing the other
 * way costs a leak, so there is no third answer.
 *
 * ## Exemptions by construction
 *
 * - The driver's own forge posts do not pass through this hook (they are
 *   in-process execs, like the #912 merge guard's mechanized merge). They are
 *   covered instead by `checkPublicText` at the `createForge` exec seam in
 *   `forge.ts`, which applies the same pure check to issue/PR titles, bodies
 *   and the squash-subject a merge publishes, before any command runs.
 * - A human typing `git push` in their own terminal is not a `tool_call`;
 *   `bin/pre-push-hygiene.sh` is the human-side counterpart, honouring the
 *   same escape hatch.
 * - Non-github.com remotes are not push-scanned (issue decision 3).
 *
 * ## The executor is defaulted, like `merge-guard.ts`
 *
 * The executor is `opts.execFn ?? execp`, the repo's standard argv-aware one
 * (#1279). With an injected-only executor the push scan asked git nothing and
 * the guard judged a push on the text in its own argv alone, which let a private
 * term in a commit message reach the remote while the guard reported itself as
 * working. The scan also runs git in the push's own directory: `toolCwd`
 * adjusted by `pushGitCwd` for the shapes that move the git (`git -C <dir>`, a
 * `cd <dir> &&` prefix), because a detached-worktree push scanned from the repo
 * root reads commits nobody is publishing.
 *
 * ## Escape hatch
 *
 * `PI_ENSEMBLE_PUBLIC_HYGIENE=0` disables the guard, checked at registration
 * and returned before `pi.on`, exactly as `unreviewedMergeAllowed()` and
 * `developerPushAllowed()` do. Only `0` disables: any other value leaves the
 * guard on, so `PI_ENSEMBLE_PUBLIC_HYGIENE=false` is not an accidental off
 * switch.
 */

import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { simpleCommands } from "./bash-destructive-write.ts";
import { execp } from "./exec.ts";
import { type DenylistRead, readPublicDenylist } from "./public-denylist.ts";
import { boundedScan, boundedTarget } from "./public-hygiene-bounds.ts";
import { hygieneGuardDisabled } from "./public-hygiene-config.ts";
import { pushGitCwd } from "./public-hygiene-cwd.ts";
import { firstHit } from "./public-hygiene-hit.ts";
import { looksLikePublish, unseenPublishReason } from "./public-hygiene-publish-shapes.ts";
import { scanPushRange } from "./public-hygiene-push.ts";
import {
  type DenylistHitLocation,
  denylistUnreadableRefusal,
  refusalFor,
} from "./public-hygiene-refusals.ts";
import {
  PUSH_SCAN_TIMEOUT_MS,
  PUSH_VERB,
  commandPushes,
  scanPublishSurfaces,
} from "./public-hygiene-scan.ts";
import { type Target, isRepoTarget } from "./public-hygiene-target.ts";
import { publicTextRefusal } from "./public-hygiene-text.ts";
import type { PublishText, ScanProblem } from "./public-hygiene-types.ts";
import type { Verdict } from "./public-hygiene-verdict.ts";
import { traceVerdict } from "./public-hygiene-verdict.ts";
import {
  type VisibilityFn,
  ghVisibility,
  isPrivateTarget,
  targetSlug,
} from "./public-hygiene-visibility.ts";
import { trace } from "./trace.ts";
import type { ExecFn } from "./worktree.ts";

/**
 * The escape hatch and the refusal class live in `public-hygiene-config.ts` —
 * the dependency-free module that keeps the text checker and this guard from
 * importing each other. Re-exported so existing callers keep one import for the
 * whole guard surface.
 */
export { PublicHygieneError, hygieneGuardDisabled } from "./public-hygiene-config.ts";

/**
 * Whether THIS process has already installed the hook.
 *
 * The guard has one intended registration per process, but two reachable
 * registration sites: the shared block (`subagent-guard-guards.ts`), which both
 * child entry points call, and the parent's direct list in
 * `permission-guard.ts` — which does NOT call the shared block, so without it
 * the parent session (the PM, the one who types `gh issue comment`) would run
 * unguarded, and PM is precisely the role that filed the issues this guard
 * exists to stop. A process that reaches both sites — a child loaded with the
 * companion AND the full pi-rukas extension — must still hold one hook, so the
 * flag is the structural guarantee rather than a convention in a comment. The
 * push scan makes git calls per push, so a duplicate is not merely redundant.
 *
 * The flag lives in a process-wide global, not a module-local, so a second
 * copy of this module (a test importing it by a different specifier, which
 * bun's loader hands back as a separate instance) cannot let a double
 * registration through. `Symbol.for` is the cross-instance key.
 */
const INSTALLED_KEY = Symbol.for("pi-rukas.publicHygiene.installed");

/** The process-wide record, created on first touch. */
function installedFlag(): { value: boolean } {
  const g = globalThis as Record<symbol, { value: boolean } | undefined>;
  g[INSTALLED_KEY] ??= { value: false };
  return g[INSTALLED_KEY] as { value: boolean };
}

/** Test seam: forget that this process registered the guard. */
export function resetPublicHygieneRegistrationForTests(): void {
  installedFlag().value = false;
}

/** Whether the hook is installed in this process (for the double-registration canary). */
export function publicHygieneInstalled(): boolean {
  return installedFlag().value;
}

/** What the guard's git reads go through; tests inject a scripted executor. */
export interface PublicHygieneOpts {
  execFn?: ExecFn;
  /** Override for the denylist read (tests point it at a scratch file). */
  readDenylist?: (env?: NodeJS.ProcessEnv) => DenylistRead;
  /**
   * Override for `git remote get-url` (#1788). The offline smoke test pins the
   * github.com trigger decision with it, because a real push against a real
   * remote would reach the network — and a sandbox or CI runner refuses that.
   */
  remoteUrl?: (remote: string) => Promise<string>;
  /**
   * Override for the visibility question (#1788 round 1). Production asks
   * `gh api`; every test hands in a function, so nothing in the offline suite
   * can reach the network. A resolver that throws or never answers is read as
   * PUBLIC (check), never as private.
   */
  visibility?: VisibilityFn;
  /**
   * The executor the DEFAULT visibility lookup runs `gh` through. Separate from
   * `execFn` on purpose: an offline fixture injects a scripted git executor and
   * must not have `gh` shells out through it, so a caller that pins one but not
   * the other gets no lookup rather than an accidental network call. When
   * neither is given, the guard makes no visibility call at all and every
   * repository is checked — the same fail-closed shape as a failed lookup.
   */
  visibilityExecFn?: ExecFn;
  /** The repository a driver-authored text will be published to (the forge slug). */
  target?: Target;
}

/**
 * Register the guard. Call from `registerModeIndependentGuards`, ahead of every
 * bypass, and exactly once per process.
 */
export function registerPublicHygieneGuard(pi: ExtensionAPI, opts: PublicHygieneOpts = {}): void {
  if (hygieneGuardDisabled()) {
    trace("public-hygiene-guard: PI_ENSEMBLE_PUBLIC_HYGIENE=0 — publish checks disabled");
    return;
  }
  if (installedFlag().value) {
    trace("public-hygiene-guard: already registered in this process — skipping the second hook");
    return;
  }
  installedFlag().value = true;
  // The executor and the denylist reader are defaulted HERE rather than at the
  // call sites: the registration sites live in guard blocks that every mode
  // loads, and naming `execp` in each of them is a second place that can forget
  // it — which is precisely how the push scan came to run no git at all
  // (#1788 round 2). `merge-guard.ts` defaults the same way.
  const exec: ExecFn = opts.execFn ?? execp;
  const readDenylist = opts.readDenylist ?? readPublicDenylist;
  const remoteUrl = opts.remoteUrl;
  // The visibility question runs through its OWN executor: production wires the
  // two together (both are `execp`), and an offline fixture that pins only the
  // git executor is left with no lookup at all, which the guard reads as
  // "public" and therefore checks. Injecting a scripted git executor must never
  // hand `gh` to the same fake and have it answer `true`.
  const visibility = opts.visibility ?? visibilityLookupFor(opts.visibilityExecFn ?? opts.execFn);
  pi.on("tool_call", async (event, ctx) => {
    if (event.toolName !== "bash") return;
    const command = (event.input as { command?: string })?.command ?? "";
    if (command === "") return;
    // The tool call's directory, moved to the repository the push runs in
    // (`pushGitCwd` reads the `git -C <dir>` / `cd <dir> &&` shapes PER SEGMENT,
    // so a chain of two pushes in two trees resolves each on its own terms).
    const cwd = pushGitCwd(toolCwd(ctx), command);
    const decision = await inspectCommand(command, cwd, exec, readDenylist, {
      remoteUrl,
      visibility,
      pushVerb: PUSH_VERB,
    });
    if (!decision) return;
    traceVerdict(decision.verdict);
    return { block: true, reason: decision.reason };
  });
}

/**
 * The visibility question's own executor, resolved at registration.
 *
 * `undefined` means "do not ask": the guard then makes no visibility call and
 * checks every repository, which is the same outcome as a failed lookup and the
 * only honest answer for a process that never wired an executor. Splitting this
 * from `execFn` is what keeps an offline fixture's scripted git — one that
 * answers every command it is handed — from being asked `gh api` and replying
 * `true` for every repository.
 */
function visibilityLookupFor(exec: ExecFn | undefined): VisibilityFn | undefined {
  if (exec === undefined) return undefined;
  return (target) => ghVisibility(target, exec, process.cwd());
}

/**
 * The tool call's own working directory, falling back to this process's.
 *
 * A `--body-file` is relative to the directory the command runs in, which for
 * a /work developer is its detached worktree and not the repo root
 * (`lensWorktree()`). Pi's tool_call context does not carry a
 * cwd, so the best available answer is this process's directory — the child's
 * own cwd, which is the worktree for a child — and the admissible-root rule
 * below is what makes a wrong guess refuse rather than publish.
 */
function toolCwd(_ctx: unknown): string {
  const maybeCtx = _ctx as { cwd?: unknown } | undefined;
  const fromCtx = typeof maybeCtx?.cwd === "string" ? maybeCtx.cwd : undefined;
  return fromCtx && fromCtx !== "" ? fromCtx : process.cwd();
}

/** A refusal and the trace label for it. */
interface Decision {
  reason: string;
  verdict: Verdict;
}

/**
 * The seams of {@link inspectCommand}: the pinned transports a caller may hand
 * the scan, plus the two reads the push refusal needs and a caller would
 * otherwise have to rebuild (`denylist`, `toolCwd`).
 */
export type InspectOpts = {
  remoteUrl?: (remote: string) => Promise<string>;
  /** The visibility seam — see `PublicHygieneOpts.visibility`. */
  visibility?: VisibilityFn;
  /** The push verb, threaded to the target resolver (never spelled here). */
  pushVerb?: string;
  /** A target the caller already knows (the forge slug); skips resolution. */
  target?: Target;
  /**
   * The denylist, threaded to the push scan for the one refusal that names a
   * directory; defaults to the read `inspectCommand` already made, so a caller
   * that pins `readDenylist` pins that refusal's leak check with it.
   */
  denylist?: DenylistRead;
  /**
   * The tool call's own directory, threaded to the push scan so a chain of pushes
   * in two trees is located segment by segment (`PushScanDeps.toolCwd`); defaults
   * to the `cwd` argument, which is what a caller that resolved no `-C` means.
   */
  toolCwd?: string;
};

/**
 * The whole decision, pure apart from the two injected seams. Exported so the
 * smoke test drives it directly with a scratch denylist and a scripted
 * executor, without a real Pi process.
 */
export async function inspectCommand(
  command: string,
  cwd: string,
  exec?: ExecFn,
  readDenylist: (env?: NodeJS.ProcessEnv) => DenylistRead = readPublicDenylist,
  // An OPTIONS OBJECT, not a bare function. Written as a bare positional this
  // parameter read as `typeof "object"` at the call site even though the caller
  // passed a function, so `deps.remoteUrl` downstream became a wrapped object
  // whose `await` resolved to the object itself, and the scan parsed
  // "[object Object]" as a remote URL and reported it unreadable. Optional
  // seams go in a bag — the same shape `PushScanDeps` and `PublicHygieneOpts`
  // already use for their own optional seams.
  opts: InspectOpts = {},
): Promise<Decision | undefined> {
  const deny = readDenylist();
  // A configured denylist nobody could read is not a denylist: refuse rather
  // than fall back to the generic set and report the guard as working.
  if (deny.state === "unreadable") {
    return {
      reason: denylistUnreadableRefusal(deny.reason),
      verdict: { kind: "unreadable", location: "denylist", length: 0 },
    };
  }
  const scan = scanPublishSurfaces(command, cwd);
  const push = commandPushes(command);
  // THE BACKSTOP. A command whose words name a publish is scanned; a command
  // that only LOOKS like one in its raw text — a wrapper or interpreter the
  // strip rule does not produce a command from (`python3 -c "gh pr comment
  // …"`) — records no surface, and "the scan saw nothing" is not "the publish
  // is clean". One refusal, naming that the guard could not see the publish.
  // It is asked of the RAW text on purpose: that is the only view a scan that
  // saw nothing can be contradicted by.
  if (!scan.publishes && !push && looksLikePublish(command)) {
    return {
      reason: unseenPublishReason(),
      verdict: { kind: "unreadable", location: "publish", length: 0 },
    };
  }
  if (!scan.publishes && !push) return undefined;

  // Public repositories only. The guard exists to keep private text out of
  // PUBLIC repositories, so the first question is which repository this surface
  // writes to; a POSITIVE private answer skips the whole command. Every other
  // answer — unknown repo, no remote, no `gh`, a failed lookup, a non-GitHub
  // host — falls through to the checks below. The question is asked whenever a
  // transport exists (the injected remote-URL seam or an executor); with neither
  // there is no repository to name, and no name means the checks run.
  const askTarget = exec !== undefined || opts.remoteUrl !== undefined;

  let target: Target | undefined = opts.target;
  if (target === undefined && askTarget) {
    // The guard's `remoteUrl` seam takes only a remote name; the resolver also
    // wants to know WHICH directory it asked from, so the adapter drops it. The
    // non-optional local is what keeps the closure honest — an optional-chain on
    // `opts.remoteUrl` would type the return as `string | undefined`.
    const remoteUrl = opts.remoteUrl;
    const viaRemote: ((name: string, dir: string) => Promise<string>) | undefined =
      remoteUrl === undefined ? undefined : async (name: string) => await remoteUrl(name);
    // THE SAME WALL CLOCK AS EVERY OTHER READ IN THIS GUARD. The resolver asks
    // `git remote get-url` through a CALLER-SUPPLIED executor and awaits an
    // injected `remoteUrl` seam, and neither is obliged to answer: an `exec` that
    // ignores the timeout it is handed, or a fixture seam that never settles, used
    // to hold the `tool_call` hook open forever while every other read here
    // (`boundedScan` over the push scan, `isPrivateTarget`'s own bound) was
    // bounded. A guard that hangs a session is a guard an operator disables.
    //
    // A target this guard could not name in the budget is UNKNOWN, which the code
    // below already treats as "check": no name means no positive private answer,
    // so the text IS judged. That is the fail-closed direction the module header
    // states as this guard's standing rule, and it is why timing out costs a
    // checked private repository rather than a leak.
    target = await boundedTarget(command, cwd, exec, viaRemote, opts.pushVerb);
  }
  if (target !== undefined && isRepoTarget(target)) {
    const privateRepo = await isPrivateTarget(target, {
      lookup: opts.visibility,
    }).catch(() => false);
    if (privateRepo) {
      trace(
        `public-hygiene: ${targetSlug(target)} is a private repository — publish checks skipped`,
      );
      return undefined;
    }
  }

  const texts = [...scan.texts];
  const problems: ScanProblem[] = [...scan.problems];
  if (push) {
    if (!exec) {
      // No executor to ask git. A push is only this guard's business when the
      // range can be read, so with no executor wired in the PUSH half is passed
      // — refusing every push of a role that pushes all day (@ops) for a reason
      // unrelated to hygiene is how a guard gets its escape hatch set, which
      // switches off the check that matters. Any PUBLISH SURFACE the command
      // also carries (a `-m`, a `--body`) is still judged on the text below.
      // A caller that supplies an executor and whose git then fails still gets
      // the fail-closed refusal: that is a read that was attempted and broke.
      if (scan.texts.length === 0 && scan.problems.length === 0) return undefined;
      problems.push({
        location: "push range",
        reason: "could not be read (a publish surface was found but the range was not read)",
      });
    } else {
      try {
        // The remote-URL seam is threaded through, not left to
        // `scanPushRange`'s own default: a caller that pins the trigger (the
        // offline smoke test) must not have a second, unpinned git read
        // re-resolve it behind its back. The whole scan also sits behind the
        // guard's own wall clock — `exec` is a caller-supplied seam, and one
        // that ignores the timeout it is handed must not hang the hook, because
        // a guard that hangs a session is a guard an operator disables. The
        // timeout is generous over the per-git-call bound so a slow-but-alive
        // git is never mistaken for a hung one.
        const pushed = await boundedScan(PUSH_SCAN_TIMEOUT_MS * 4, () =>
          scanPushRange({
            exec,
            cwd,
            toolCwd: opts.toolCwd ?? cwd,
            denylist: opts.denylist ?? deny,
            remoteUrl: opts.remoteUrl,
            command,
            pushVerb: PUSH_VERB,
          }),
        );
        if (pushed === undefined) {
          problems.push({
            location: "push",
            reason: "the outgoing range could not be read within the scan's time limit",
          });
        } else {
          texts.push(...pushed.texts);
          problems.push(...pushed.problems);
        }
      } catch (err) {
        // A scan that throws is an unreadable range, never a clean one.
        const code = (err as { code?: unknown })?.code;
        problems.push({
          location: "push",
          reason: `the outgoing range could not be read (${typeof code === "string" ? code : "error"})`,
        });
      }
    }
  }

  const problem = problems[0];
  if (problem) {
    return {
      // The verb is the one the scanned command carried, passed as data so the push
      // remedy names a command the agent can actually run (`git <verb> --dry-run`).
      reason: refusalFor(problem, undefined, undefined, PUSH_VERB) ?? "",
      verdict: { kind: "unreadable", location: problem.location, length: 0 },
    };
  }
  const hit = firstHit(texts, deny);
  if (!hit) return undefined;
  const reason = refusalFor(undefined, hit.denylistHit, hit.genericHit);
  if (reason === undefined) return undefined;
  return { reason, verdict: hit.verdict };
}

/**
 * The wall clocks over the guard's own reads — `boundedScan` (the push scan) and
 * `boundedTarget` (the repository-name lookup) — live in
 * `public-hygiene-bounds.ts`, the module that owns how long the guard waits for
 * answers it did not produce itself.
 */

/**
 * The first dirty surface across every text this command would publish lives in
 * `public-hygiene-hit.ts`.
 */
