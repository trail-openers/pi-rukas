/**
 * lean/io — the three things a lean run asks the outside world for.
 *
 * `command.ts` is registration and handler wiring; this file is the seam where a lean run touches the
 * forge and git.
 *
 * Every call is argv-form, so `gh` and `git` never see a shell string here. An issue title or a provider
 * error message cannot become a word the shell re-parses.
 */
import { execp } from "../exec.ts";
import type { Forge } from "../forge.ts";
import { issueSpecOrThrow, withApprovedSpec } from "../issue-spec.ts";
import type { AttentionOutcome } from "../lean-refusal-fields.ts";
import { alreadySaid, askForAttention, publicLines } from "../lean-refusal.ts";
import { UNPREPARED_GUARDS } from "../lean-unprepared.ts";
import { detectMainline } from "../mainline.ts";
import { causeOf } from "../probe-cause.ts";
import { LOCAL_GIT_TIMEOUT_MS } from "../review-patch-identity.ts";
import { resolveCycleForge } from "../work-driver-forge-ctx.ts";
import { netRefProblem } from "../work-driver-net-git.ts";
import { fetchMainlineRef } from "./base-fetch.ts";
import type { Guard } from "./derive-guards.ts";
import { type PiSpec, renderPiSpec } from "./spec.ts";
import type { Step } from "./state.ts";
import { oneLine } from "./text-fence.ts";

/**
 * The forge adapter for this repo, or undefined when it cannot be resolved. Resolution goes through the
 * driver's one guarded detection so a lean run and a `/work` cycle give the same answer for the same repo.
 *
 * Exported because `publish` asks for the same adapter in a narrower shape (`PublishForge` is a `Pick` of
 * `Forge`), and a second lookup here would be a second detection path with its own failure modes.
 */
export async function forgeFor(repoRoot: string): Promise<Forge | undefined> {
  return resolveCycleForge(repoRoot, { traceLabel: "lean" });
}

/** The body every step reads: the approved text and spec when a host handed them (`issue-spec.ts`). */
export async function fetchIssueBody(repoRoot: string, issue: number): Promise<string> {
  const s = await issueSpecOrThrow(issue);
  const body = s?.approved?.body ?? (await fetchLiveIssueBody(repoRoot, issue));
  return s === undefined ? body : withApprovedSpec(body, s);
}

/**
 * The issue's text: the adapter's ONE full-text read when there is one, raw `gh`
 * when there is not.
 *
 * The adapter's read is deliberately not `issueView` here: a plan filing over the
 * byte budget files a compact description and posts the rest of the spec as the
 * issue's first comment under a fixed marker, and this is the read every lean step
 * takes its contract from. Reading the description alone would hand the direct
 * prompt and the direct certificate's spec reader half a contract, and the two
 * seats would disagree with each other about what the ticket says. `issueText`
 * returns body plus our own marked comment(s), so a spec split across two writes
 * reads exactly as one written whole.
 */
async function fetchLiveIssueBody(repoRoot: string, issue: number): Promise<string> {
  const forge = await forgeFor(repoRoot);
  if (forge) {
    return forge.issueText(issue);
  }
  const { stdout } = await execp("gh", {
    argv: ["issue", "view", String(issue), "--json", "body"],
    cwd: repoRoot,
    timeout: 60_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  const parsed = JSON.parse(stdout) as { body?: unknown };
  if (typeof parsed.body !== "string") throw new Error(`issue ${issue} carries no body`);
  return parsed.body;
}

/** Refs probed for the mainline sha, in order. The first that resolves wins. */
const MAINLINE_REFS = ["origin/HEAD", "origin/main", "main"] as const;

/**
 * The fixed tail for a mainline that resolved to nothing and gave no cause.
 *
 * Lives beside the probe list it names, because the two must move together: `lean/base-proof.ts` renders the
 * empty-base rule and needs a tail that is never empty, and a clause that quotes refs this function never
 * asked is worse than no clause at all.
 */
export const NO_MAINLINE_WHY = "no mainline ref resolved (origin/HEAD, origin/main, origin/master)";

/**
 * What a mainline probe returned: the sha and the ref it came from, or the reason there is none.
 *
 * A failure CAUSE travels back with the answer rather than sitting in a module global: the global version read
 * the LAST probe's causes, so a second probe after a failure — a retry, or two issues in one process — reported
 * one run's cause against another's, and the comment said something git never did.
 *
 * `ref` names where the sha came from, because a run that says which commit it based on has to say which ref
 * read it: `origin/<default>` for a fetched remote tip, a bare branch name for the last commit the clone held.
 */
interface MainlineSha {
  sha?: string;
  ref?: string;
  why?: string;
  /** The `why` is a FETCH that could not be completed — see `mainlineSha`. */
  infra?: boolean;
}

/**
 * The mainline sha, FETCHED first: the fetched remote tip of the default branch, then the probe list.
 *
 * The fetch of the resolved default branch is what makes the answer a REMOTE tip rather than the last commit
 * this clone happened to see: a cycle started while the root checkout's local default branch sat behind the
 * remote used to base on that stale commit, and the run then re-implemented modules the landing had already
 * added. Every ref read below is still a local read — a remote-tracking ref is only as fresh as the fetch
 * behind it, which is why the fetch comes first and why its failure stops the run instead of being ignored.
 *
 * `{}` for none, with `why` saying what was probed and why each probe failed — so the sha the whole cycle reads
 * its config at never comes back as a bare empty string that reads like "no such branch" when it actually meant
 * "git broke".
 */
export async function mainlineSha(repoRoot: string): Promise<MainlineSha> {
  // Ask the NAME before fetching: `origin/HEAD` is itself a local ref, so the only way to learn WHICH remote
  // ref the base must be read from is to resolve it first (`detectMainline`'s `gh repo view` fallback covers a
  // clone whose origin/HEAD was never set). The probe list is not asked for a name: `origin/main` on a clone
  // whose origin/HEAD is absent typically points at a branch the forge renamed, and fetching that name would
  // report an unrelated branch as this run's base.
  const detected = await resolveMainlineBranch(repoRoot);
  // The fetched tip leads the probe list: it is the one ref a successful fetch just moved, so it is the only
  // answer known to be fresh. The rest is what a clone with nothing to fetch (no remote, or no name to fetch)
  // resolves from, exactly as the classic driver's base resolution does.
  const refs: string[] =
    detected === undefined
      ? [...MAINLINE_REFS]
      : [...new Set([`origin/${detected}`, ...MAINLINE_REFS, detected])];
  if (detected !== undefined) {
    // A name we can hand to git, checked BEFORE the fetch: git still parses a refspec out of argv, so a name
    // the network wrapper refuses is a stop, not a command line.
    const fetchProblem = netRefProblem(detected);
    if (fetchProblem !== undefined)
      return { why: `fetch of origin/${detected} refused: ${fetchProblem}` };
    // A clone with no `origin` has no fetched tip and nothing stale to be fooled by. With a remote configured,
    // a fetch that cannot be completed is the failure this probe exists to catch and it STOPS: falling through
    // would resolve the base off refs the clone already held, which is the stale base this resolution removes.
    if (await hasOrigin(repoRoot)) {
      // The fetch is the first object-store read a base resolution makes, so a store git cannot read fails it
      // for a reason that says nothing about the remote. `cat-file` of HEAD separates the two: an operator told
      // "could not fetch origin/main" on a broken object store would go looking for a network that is fine.
      if (!(await localHeadUnreadable(repoRoot))) {
        try {
          await fetchMainlineRef(repoRoot, detected);
        } catch (err) {
          // A HARD stop — control returns to the caller, so nothing below can read a stale ref. A FETCH failure
          // is a fault about the machine (an unreachable remote, an auth window, a missing credential) and never
          // a fact about the issue, so it is marked `infra` exactly as `leanSeed` marks a git it could not ask:
          // the run hands back rather than posting a not-ready comment the author cannot act on. `causeOf`
          // classifies the rejection from the fields exec stamps, so a timeout, an auth refusal and a missing
          // git stay three different causes.
          return { infra: true, why: `could not fetch origin/${detected}: ${causeOf(err)}` };
        }
        // Reading `origin/<name>` BACK is what proves the fetch landed. `origin/HEAD` is not read on this path:
        // it is a local symbolic ref that can name a commit the remote no longer holds, which is the stale base
        // this resolution exists to remove.
        const fetchedRef = `origin/${detected}`;
        const tip = await revParse(repoRoot, fetchedRef);
        if (tip.sha !== undefined) return { sha: tip.sha, ref: fetchedRef };
        return {
          why: `origin/${detected} did not resolve after a successful fetch of it (${oneLine(
            noSuchRef(tip.printed),
            60,
          )})`,
        };
      }
    }
  }
  const causes: string[] = [];
  for (const ref of refs) {
    const probed = await revParse(repoRoot, ref);
    if (probed.sha !== undefined) return { sha: probed.sha, ref };
    causes.push(`${ref}: ${oneLine(noSuchRef(probed.printed), 60)}`);
  }
  // The tail is the one thing this answer always has, even when every probe answered so quietly it left no
  // cause behind — see `NO_MAINLINE_WHY`.
  const causesText = causes.length > 0 ? `${causes.join("; ")}; ` : "";
  return { why: `${causesText}${NO_MAINLINE_WHY}` };
}

/**
 * Does this clone have a remote to fetch at all?
 *
 * A clone with no `origin` has no fetched tip and nothing stale to be fooled by, so it resolves from the probe
 * list. A remote that IS configured and would not answer is the fault the fetch names. The read is local — it
 * cannot move a ref — and it is the only thing standing between "no remote at all" and "a remote that failed".
 */
async function hasOrigin(repoRoot: string): Promise<boolean> {
  try {
    const { stdout } = await execp("git", {
      argv: ["remote", "get-url", "origin"],
      cwd: repoRoot,
      timeout: 15_000,
    });
    return stdout.trim() !== "";
  } catch {
    return false;
  }
}

/**
 * Can this clone read its own HEAD commit?
 *
 * A refusal whose stderr names an unreadable store means the fault is LOCAL, and the seed's own proof then
 * classifies it the way it classifies every other git fault, instead of a dead remote being reported where
 * the objects are the problem.
 */
async function localHeadUnreadable(repoRoot: string): Promise<boolean> {
  try {
    const { stdout } = await execp("git", {
      argv: ["rev-parse", "--verify", "--quiet", "HEAD"],
      cwd: repoRoot,
      timeout: 15_000,
    });
    const head = stdout.trim();
    if (head === "") return false;
    await execp("git", {
      argv: ["cat-file", "-e", "--end-of-options", `${head}^{commit}`],
      cwd: repoRoot,
      timeout: LOCAL_GIT_TIMEOUT_MS,
    });
    return false;
  } catch (err) {
    const stderr = (err as { stderr?: unknown })?.stderr;
    return typeof stderr === "string" && OBJECT_STORE_UNREADABLE.test(stderr);
  }
}

/**
 * The stderr wordings that say an object store could not be READ. Deliberately narrower than
 * `lean/base-proof.ts`'s list of the same name — this decides only whether a failed FETCH is worth reporting at
 * all, and the proof downstream is what classifies the fault for the operator.
 */
const OBJECT_STORE_UNREADABLE = /unable to open|permission denied|could not open|corrupt|bad object/i;

/** One `git rev-parse --verify --quiet <ref>`: the trimmed sha, or what git printed instead. */
async function revParse(repoRoot: string, ref: string): Promise<{ sha?: string; printed: string }> {
  try {
    const { stdout } = await execp("git", {
      argv: ["rev-parse", "--verify", "--quiet", ref],
      cwd: repoRoot,
      timeout: 15_000,
    });
    const sha = stdout.trim();
    if (sha !== "") return { sha, printed: sha };
    return { printed: sha };
  } catch (err) {
    return { printed: (err as Error)?.message ?? String(err) };
  }
}

/**
 * What a ref probe printed when it printed nothing: "" → the ref simply does not exist; anything else is
 * output git should not have given, so it is quoted verbatim rather than read as absence.
 */
function noSuchRef(printed: string): string {
  return printed === "" ? "no such ref" : `unexpected output ${JSON.stringify(printed)}`;
}

/** The branch name `detectMainline` resolves, or undefined for none. */
async function resolveMainlineBranch(repoRoot: string): Promise<string | undefined> {
  try {
    const result = await detectMainline(repoRoot, execp);
    return result.ok ? result.branch : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The seam both reporting steps post through, and the witness the host-channel cases read. A test installs a
 * recorder; `undefined` is the forge adapter.
 *
 * Why a seam at all, when `handbackOutcome` already takes a `post`: the claim under test is that the HOST
 * CHANNEL POSTS NOTHING, and that claim is only falsifiable if the FORGE channel's post is observable. With no
 * seam here the two answers, "the host channel posted nothing" and "the forge channel tried to post and had no
 * forge", leave identical records and the case asserts nothing.
 */
let commentPoster: ((issue: number, body: string) => Promise<void>) | undefined;

/**
 * Install `poster` and hand back the undo. Scoped to a test on purpose: this is the one place a lean run's
 * comment leaves the process, so a case that swaps it must put the forge back. The returned function is
 * idempotent.
 */
export function setLeanCommentPoster(
  poster: ((issue: number, body: string) => Promise<void>) | undefined,
): () => void {
  commentPoster = poster;
  return () => {
    commentPoster = undefined;
  };
}

/** Get `body` in front of a human: the seam when one is installed, else the forge.
 * The seam is consulted BEFORE `forgeFor` so a recorded count cannot depend on a
 * forge a temp repo does not have (two network probes would sit in front of it).
 * `what` names the comment in the refusal, since a run with no adapter has to say
 * which of its promises it could not keep. `marker` is for a comment that must not repeat: it
 * opens the post, and `found` means an earlier run, maybe in another container, said it. */
export async function deliverComment(
  repoRoot: string,
  issue: number,
  body: string,
  what: string,
  marker?: string,
  earlier?: Promise<string[]>,
): Promise<"posted" | "found"> {
  if (commentPoster !== undefined) {
    await commentPoster(issue, body);
    return "posted";
  }
  const forge = await forgeFor(repoRoot);
  if (!forge) throw new Error(`no forge adapter: cannot post the ${what} comment`);
  if (marker !== undefined && (await alreadySaid(forge, issue, marker, earlier))) return "found";
  await forge.issueComment(issue, marker === undefined ? body : `${marker}\n${body}`);
  return "posted";
}

/** The two forge reads a handback's marker needs, started before its rewind so they cost the report's wall
 * nothing. `undefined` when a seam takes the comment: nothing is then asked of a forge. */
export function startHandbackReads(repoRoot: string, issue: number) {
  if (commentPoster !== undefined) return undefined;
  const earlier = forgeFor(repoRoot).then((forge) => forge?.ownIssueComments(issue) ?? []);
  // A failed read is reported where it is awaited.
  earlier.catch(() => undefined);
  return { earlier, text: fetchIssueBody(repoRoot, issue).catch(() => undefined) };
}

/** `needs-human-attention` for a run that ended on a person. With no forge, or a seam that takes the
 * comment instead of one, nothing is labelled and nothing is recorded. */
export async function postAttention(
  repoRoot: string,
  issue: number,
  steps: Step[],
): Promise<AttentionOutcome | undefined> {
  if (commentPoster !== undefined) return undefined;
  const forge = await forgeFor(repoRoot);
  return forge && askForAttention(forge, issue, steps);
}

/**
 * Post the derived-contract comment: the criteria this run read out of a prose
 * ticket and is now building to. Silence here would leave an author reading a PR
 * whose acceptance criteria nobody approved, so the derivation is published the
 * moment it is made, fenced exactly as an author would write it and with the model
 * named — the two things needed to notice a bad derivation before the merge.
 */
export async function postDerivedSpec(
  repoRoot: string,
  issue: number,
  spec: PiSpec,
  model: string,
  guards: Guard[] = [],
  notConfigured = false,
): Promise<void> {
  const texts = guards.map((g) => g.text);
  const shown = await publicLines(repoRoot, texts);
  const body = [
    `work-lean: issue #${issue} carried no \`pi-spec v1\` block, so this run derived one and is building to it.`,
    "",
    "Read the criteria below against the ticket. If they are wrong, correct them (or run /plan), and start the run again — the run re-reads the block from the issue.",
    "",
    renderPiSpec(spec),
    "",
    `- derived by ${model === "" ? "the run's default model" : `\`${model}\``}`,
    `- ${String(spec.criteria.length)} criteria, size ${spec.size}`,
    // A guard has no red test: the full verify tier ci runs before landing is what holds it.
    ...(guards.length === 0
      ? []
      : [
          "",
          notConfigured
            ? UNPREPARED_GUARDS
            : "Regression guards — no red test; each is enforced by the run's full verify tier (`verify.full` in `.pi/work.json`, or the committed `.pi/verify-cmd`), which ci runs before the run can land:",
          ...shown.map((text) => `- ${text}`),
        ]),
  ].join("\n");
  await deliverComment(repoRoot, issue, body, "derived-spec");
}
