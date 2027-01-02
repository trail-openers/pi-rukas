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
import { alreadySaid, publicLines } from "../lean-refusal.ts";
import { UNPREPARED_GUARDS } from "../lean-unprepared.ts";
import { detectMainline } from "../mainline.ts";
import { causeOf } from "../probe-cause.ts";
import { resolveCycleForge } from "../work-driver-forge-ctx.ts";
import { applyAttentionLabelDetailed } from "../work-driver-handoff-post.ts";
import { netRefProblem } from "../work-driver-net-git.ts";
import { fetchMainlineRef, fetchRefHeads } from "./base-fetch.ts";
import type { Guard } from "./derive-guards.ts";
import { type RecordedPr, recordedPr } from "./recorded-pr.ts";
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
export interface MainlineSha {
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
  if (detected !== undefined) {
    // A name we can hand to git, checked BEFORE the fetch: git still parses a refspec out of argv, so a name
    // the network wrapper refuses is a stop, not a command line.
    const fetchProblem = netRefProblem(detected);
    if (fetchProblem !== undefined)
      return { why: `fetch of origin/${detected} refused: ${fetchProblem}` };
    // A clone with no `origin` has no fetched tip and nothing stale to be fooled by, and git says so itself —
    // `fetch origin` fails with "No such remote 'origin'" — so the probe list answers that clone below and no
    // separate remote read is asked. With a remote configured, a fetch that cannot be COMPLETED is the failure
    // this probe exists to catch and it STOPS: falling through would resolve the base off refs the clone
    // already held, which is the stale base this resolution removes. A local object-store fault is not that
    // failure, and the seed's own proof (`lean/base-proof.ts`) classifies it as it classifies every other git
    // fault, so nothing here probes HEAD to pre-empt it.
    try {
      await fetchMainlineRef(repoRoot, detected);
    } catch (err) {
      if (NO_SUCH_REMOTE.test(causeOf(err))) return probeRefs(repoRoot, probeList(detected));
      // A HARD stop — control returns to the caller, so nothing below can read a stale ref. A FETCH failure is
      // a fault about the machine (an unreachable remote, an auth window, a missing credential) and never a
      // fact about the issue, so it is marked `infra` exactly as `leanSeed` marks a git it could not ask: the
      // run hands back rather than posting a not-ready comment the author cannot act on. `causeOf` classifies
      // the rejection from the fields exec stamps, so a timeout, an auth refusal and a missing git stay three
      // different causes.
      return { infra: true, why: `could not fetch origin/${detected}: ${causeOf(err)}` };
    }
    // Reading `origin/<name>` BACK is what proves the fetch landed. `origin/HEAD` is not read on this path:
    // it is a local symbolic ref that can name a commit the remote no longer holds, which is the stale base
    // this resolution exists to remove.
    const fetchedRef = `origin/${detected}`;
    const tip = await revParse(repoRoot, fetchedRef);
    if (tip.sha !== undefined) return { sha: tip.sha, ref: fetchedRef };
    // A remote whose default branch does not exist is NOT a fetch fault — `git fetch` of a name the remote does
    // not carry is refused, and a refused fetch whose remote answers is an ordinary refusal the operator can
    // act on. `git ls-remote` asks the remote which branches it holds: absent the name, the run is refused
    // (exit 11) exactly as a clone with no mainline is; present, or unreadable, the stop below is the named
    // fetch fault, so a vanished branch and a silent remote never collapse into one answer.
    if ((await remoteHasBranch(repoRoot, detected)) === false)
      return probeRefs(repoRoot, probeList(detected));
    return {
      why: `could not fetch origin/${detected}: ${fetchedRef} did not resolve after fetching it (${oneLine(
        noSuchRef(tip.printed),
        60,
      )})`,
    };
  }
  return probeRefs(repoRoot, [...MAINLINE_REFS]);
}

/**
 * The tip of one caller-named branch, FETCHED first — the `--base` shape of the same resolution.
 *
 * There is exactly one answer shape: the fetched `origin/<name>`. The probe list the mainline
 * resolution falls back to is not asked for here, because every ref on it could sit behind the
 * remote — and a run that stacks one pull request on another's branch is built to be merged into
 * that branch, so a base read off a local ref of the same name silently re-creates the stale-base
 * defect `lean/seed.ts` exists to remove. A clone with no `origin` has no such tip and is refused
 * as an ordinary absence, and a refused fetch keeps the same three-way split `mainlineSha` makes:
 * `git ls-remote` decides whether the remote simply does not hold the branch (an ordinary refusal
 * the caller can act on, worded with the name) or would not answer at all (the fetch fault, `infra`).
 */
export async function callerBaseSha(repoRoot: string, name: string): Promise<MainlineSha> {
  // Checked BEFORE the fetch, as in `mainlineSha`: git still parses a refspec out of argv, so a
  // name the network wrapper refuses is a stop, not a command line.
  const problem = netRefProblem(name);
  if (problem !== undefined) return { why: `--base ${JSON.stringify(name)} refused: ${problem}` };
  const fetchedRef = `origin/${name}`;
  try {
    await fetchMainlineRef(repoRoot, name);
  } catch (err) {
    if (NO_SUCH_REMOTE.test(causeOf(err)))
      return { why: `${fetchedRef}: this clone has no origin to fetch it from` };
    if ((await remoteHasBranch(repoRoot, name)) === false)
      return { why: `${fetchedRef} is not a branch of the remote` };
    return { infra: true, why: `could not fetch ${fetchedRef}: ${causeOf(err)}` };
  }
  const tip = await revParse(repoRoot, fetchedRef);
  if (tip.sha !== undefined) return { sha: tip.sha, ref: fetchedRef };
  if ((await remoteHasBranch(repoRoot, name)) === false)
    return { why: `${fetchedRef} is not a branch of the remote` };
  return {
    why: `could not read ${fetchedRef} after fetching it (${oneLine(noSuchRef(tip.printed), 60)})`,
  };
}

/**
 * What a clone with NO `origin` at all answers to `git fetch origin …`.
 *
 * That clone has no fetched tip and nothing stale to be fooled by, so its fetch refusal is an ordinary absence
 * and the probe list answers it — the same answer the resolution gives when nothing was fetched. A remote that
 * IS configured and would not complete a fetch is the fault the run stops on, never this line.
 */
const NO_SUCH_REMOTE = /no such remote/i;

/**
 * The probe list for a clone whose default-branch NAME is known: the fetched remote tip first — it is the one
 * ref a successful fetch just moved, so it is the only answer known to be fresh — then the ordinary refs, then
 * the bare name. When `origin/<name>` exists it therefore wins over a bare local branch of the same name.
 */
function probeList(name: string): string[] {
  return [...new Set([`origin/${name}`, ...MAINLINE_REFS, name])];
}

/** Walk one probe list, returning the first ref that resolves, or every cause and the fixed tail. */
async function probeRefs(repoRoot: string, refs: string[]): Promise<MainlineSha> {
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
 * Does the remote hold `name` right now? Three answers, because the question has three states: `true` present,
 * `false` absent, `undefined` could not be asked. Only `false` turns a fetch refusal back into an ordinary
 * "this repository has no such branch" refusal; a remote that will not answer for `ls-remote` is the fault the
 * fetch already named. The read goes through the same bounded network wrapper as the fetch.
 */
async function remoteHasBranch(repoRoot: string, name: string): Promise<boolean | undefined> {
  try {
    const { stdout } = await fetchRefHeads(repoRoot, name);
    return stdout.trim() !== "";
  } catch {
    return undefined;
  }
}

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
let labelPoster: ((issue: number, label: string) => Promise<void>) | undefined;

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

/** Install the add-only label seam; `undefined` selects the forge adapter. */
export function setLeanLabelPoster(
  poster: ((issue: number, label: string) => Promise<void>) | undefined,
): () => void {
  labelPoster = poster;
  return () => {
    labelPoster = undefined;
  };
}

/** Get `body` in front of a human: the seam when one is installed, else the forge.
 * Unmarked comments consult the seam BEFORE `forgeFor` so a recorded count cannot depend on a
 * forge a temp repo does not have (two network probes would sit in front of it). Marked comments
 * first read the forge for dedupe, then use the seam when one is installed.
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
  const text = marker === undefined ? body : `${marker}\n${body}`;
  // A marked replay must be checked even when a custom poster will deliver it.
  const forge =
    commentPoster === undefined || marker !== undefined ? await forgeFor(repoRoot) : undefined;
  if (
    forge !== undefined &&
    marker !== undefined &&
    (await alreadySaid(forge, issue, marker, earlier))
  )
    return "found";
  if (commentPoster !== undefined) {
    await commentPoster(issue, text);
    return "posted";
  }
  if (!forge) throw new Error(`no forge adapter: cannot post the ${what} comment`);
  await forge.issueComment(issue, text);
  return "posted";
}

/** Apply and verify the handback's issue label after its comment has posted. */
export async function deliverLabel(
  repoRoot: string,
  issue: number,
): Promise<"applied" | "issue-closed"> {
  const forge = await forgeFor(repoRoot);
  if (!forge) throw new Error("no forge adapter: cannot apply the attention label");
  // A closed issue is a deliberate skip, not a failed label write. An unreadable
  // state is not proof of closure, so the normal create/add/verify leg still runs.
  const closed = await forge.issueView(issue).then(
    (view) => view.state.toLowerCase() === "closed",
    () => false,
  );
  if (closed) return "issue-closed";
  const poster = labelPoster;
  const add =
    poster === undefined
      ? undefined
      : (_target: "issue" | "mr", n: number, label: string) => poster(n, label);
  const result = await applyAttentionLabelDetailed(
    forge,
    "issue",
    issue,
    "lean handback label failed",
    add,
  );
  if (!result.applied) throw new Error(result.reason ?? "attention label was not applied");
  return "applied";
}

/** The two forge reads a handback's marker needs, started before its rewind so they cost the report's wall
 * nothing. `undefined` when a seam takes the comment: no prefetch is needed; marked delivery still performs its own dedupe read. */
export function startHandbackReads(repoRoot: string, issue: number) {
  if (commentPoster !== undefined) return undefined;
  const earlier = forgeFor(repoRoot).then((forge) => forge?.ownIssueComments(issue) ?? []);
  // A failed read is reported where it is awaited.
  earlier.catch(() => undefined);
  return { earlier, text: fetchIssueBody(repoRoot, issue).catch(() => undefined) };
}

/** The PR the run recorded, asked of the forge once for a whole report. With a seam that takes the comment no
 * forge is asked. */
export function askRecordedPr(repoRoot: string, steps: readonly Step[]): Promise<RecordedPr> {
  return recordedPr(steps, async () =>
    commentPoster === undefined ? forgeFor(repoRoot) : undefined,
  );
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
