import { TehasForgeError } from "../forge-mapping-tehas.ts";
/**
 * lean/publish-create: open the run's PR once, also when the answer to the create is lost.
 *
 * A create that failed by a server fault, a time limit or a dropped line may have opened the PR all the same.
 * So its end is read off the forge before anything is sent again: a PR on the branch is taken, and only a list
 * that answered without one lets the create go a second time. A refusal by GitHub hands back at once. One that
 * `ghAnswered` does not know, as a refusal by GitLab, is looked up like a lost answer.
 */
import type { NormalizedPullRequest } from "../forge-types.ts";
import { ghAnswered } from "../gh-failure.ts";
import { ownPr } from "./own-pr.ts";
import type { PublishDeps, PublishForge } from "./publish-deps.ts";
import { PublishInfraError } from "./publish-deps.ts";

/** The pause before each look, and how many looks may fail before the run gives up on an answer. */
const LOOK_AGAIN_MS = 15_000;
const LOOKS = 4;

/** The forge's words for a second PR of one branch: on a second create, the first one's PR stands there. */
const STANDS_THERE = /\b(pull|merge) request\b.*\balready exists/is;

/**
 * May the command have been sent, with its end not said? `tehas-forge` says so by its kind: a time limit is
 * `unread` there. Of `gh` and `glab` an exit code or a time limit counts. Any other failure hands back without
 * a look: most are raised here before anything was sent, but an output limit, a kill from outside and a reply
 * that cannot be read after a create that worked are among them too.
 */
function endUnknown(err: unknown): boolean {
  if (err instanceof TehasForgeError) return err.kind === "unavailable" || err.kind === "unread";
  const e = (err ?? {}) as { code?: unknown; killed?: unknown };
  return (typeof e.code === "number" || e.killed === true) && !ghAnswered(err);
}

/** The open PR on `branch`, asked after a pause and again while the list cannot be read. */
async function lookFor(
  f: PublishForge,
  branch: string,
  base: string | undefined,
  sleep: PublishDeps["sleep"],
  lost: unknown,
): Promise<NormalizedPullRequest | undefined> {
  for (let look = 1; ; look++) {
    await sleep(LOOK_AGAIN_MS);
    try {
      return ownPr(await f.prList({ state: "open", sourceBranch: branch }), branch, base);
    } catch (err) {
      if (look === LOOKS || ghAnswered(err))
        throw new PublishInfraError(
          `a PR may have been opened on ${branch}: the create failed (${(lost as Error).message}) and the open PRs could not be read (${(err as Error).message})`,
        );
    }
  }
}

/** What `create` opened, or the PR that a create without an answer left on the branch. */
export async function createOnce(
  f: PublishForge,
  branch: string,
  base: string | undefined,
  sleep: PublishDeps["sleep"],
  create: () => Promise<NormalizedPullRequest>,
): Promise<{ created: NormalizedPullRequest } | { found: NormalizedPullRequest }> {
  for (let again = true; ; again = false) {
    try {
      return { created: await create() };
    } catch (err) {
      const standsThere = !again && STANDS_THERE.test((err as Error)?.message ?? "");
      if (!endUnknown(err) && !standsThere) throw err;
      const found = await lookFor(f, branch, base, sleep, err);
      if (found !== undefined) return { found };
      if (!again) throw err;
    }
  }
}
