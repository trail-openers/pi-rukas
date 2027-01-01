/**
 * lean-merge-subject — the squash subject a lean merge carries: read once per run at wiring time, and
 * handed to `land` synchronously (`lean/land-deps.ts`).
 */
import { execp } from "./exec.ts";
import type { Forge } from "./forge-types.ts";
import { forgeFor } from "./lean/io.ts";
import { isStubTitle, stripTitlePrefix } from "./plan-types.ts";
import {
  deriveConsolidationSubject,
  parseConventionalTitle,
} from "./work-driver-handoff-subject.ts";
import { usesConventionalCommits } from "./work-title.ts";

/**
 * The squash subject per repository and issue, filled by `primeMergeSubject`.
 *
 * The key carries the repository: a long-lived headless process serves several repositories, and issue
 * numbers repeat across them — keying by number alone lets one repository's title become another's squash
 * subject. Every priming attempt overwrites its key, so a re-prime never reads an earlier attempt's entry.
 *
 * The seam is called SYNCHRONOUSLY from inside the pinned merge call, so the forge read producing the subject
 * happens at wiring time: `command.ts` primes this cache when it builds the deps. An unprimed issue gets
 * `undefined`, which renders as NO `--subject` flag — the forge's default, never a blank subject.
 */
const subjectCache = new Map<string, string | undefined>();
const cacheKey = (repoRoot: string, issue: number): string => `${repoRoot}\u0000${issue}`;

/** The cached subject for one repository's issue, or `undefined`: no flag. */
export const mergeSubjectFor = (repoRoot: string, issue: number): string | undefined =>
  subjectCache.get(cacheKey(repoRoot, issue));

/** The issue title as a commit subject, using the same convention as a squash merge. */
export function subjectFromIssueTitle(
  title: string,
  issue: number,
  conventional: boolean,
): string | undefined {
  const parsed = stripTitlePrefix(parseConventionalTitle(title).description || title);
  const text = isStubTitle(parsed) ? `issue #${issue}` : parsed;
  return conventional ? deriveConsolidationSubject(title, text, issue) : text;
}

/**
 * Read the issue's title and cache the squash subject its merge carries.
 *
 * Called once per run at wiring time, because the seam returning it is sync. The subject is the WHOLE issue
 * title, never cut: a cut subject is a sentence that stops, and it is the permanent record on main. The
 * `type(scope):` prefix is added only when the repository writes conventional subjects, through the same
 * `usesConventionalCommits` and `deriveConsolidationSubject` the classic commit-pr title uses; otherwise the
 * subject is the title's own text. An absent forge, unreadable issue or empty title caches `undefined`: no
 * flag, not a blank subject.
 *
 * GitLab caches `undefined` on purpose: `glab mr merge` has no `--subject` (it takes `-m/--message` or
 * `--squash-message`), so a subject reaching that builder is refused by name rather than silently dropped.
 * Asking here, where the forge is already in hand, is what keeps the lean merge from dying at the merge call
 * itself.
 */
export async function primeMergeSubject(
  repoRoot: string,
  issue: number,
  resolve: (repoRoot: string) => Promise<Pick<Forge, "forge" | "issueView"> | undefined> = forgeFor,
): Promise<string | undefined> {
  const key = cacheKey(repoRoot, issue);
  const f = await resolve(repoRoot);
  if (f === undefined) {
    subjectCache.set(key, undefined);
    return undefined;
  }
  if (f.forge !== "github") {
    subjectCache.set(key, undefined);
    return undefined;
  }
  const viewed = await f.issueView(issue).catch(() => undefined);
  const title = viewed?.title?.trim();
  if (!title) {
    subjectCache.set(key, undefined);
    return undefined;
  }
  const value = subjectFromIssueTitle(
    title,
    issue,
    await usesConventionalCommits(repoRoot, undefined, execp),
  );
  subjectCache.set(key, value);
  return value;
}
