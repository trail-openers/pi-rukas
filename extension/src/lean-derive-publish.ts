/**
 * lean-derive-publish — may the words of a DECISION reply be published at all?
 *
 * The forge adapter checks the comment it posts, but by then `inert` has replaced the very characters many
 * private terms are made of, so the check would read text the operator's list does not know. And nothing
 * checks `failure.message` or the host's handoff body, which a host posts on its own. So the reply is judged
 * here, before any of it is recorded, by the check and for the target the adapter uses
 * (`forgePublishCheck`): a private repository is not checked, an unknown one is.
 */
import { execp } from "./exec.ts";
import { plain, visibleText } from "./lean-derive-inert.ts";
import { publicTextProblem, readPublicDenylist } from "./public-denylist.ts";
import { PublicHygieneError } from "./public-hygiene-config.ts";
import { redactSecrets } from "./secret-patterns.ts";
import { forgePublishCheck } from "./work-driver-commit-hygiene.ts";

/** The reply in each spelling a reader could be shown: as written, without the characters nobody sees, and
 * without the markup a quote loses. A term can be whole in one of them only. */
function spellings(reply: string): string {
  const lines = reply.split(/\r?\n/);
  return [reply, lines.map(plain).join("\n"), lines.map((l) => plain(visibleText(l))).join("\n")]
    .map((s) => redactSecrets(s).text)
    .join("\n");
}

/** The rule that fired, never what it matched: this goes to the run's record and the operator's channel. */
function ruleOf(text: string): string {
  const hit = publicTextProblem(text, readPublicDenylist());
  if (hit?.kind === "denylist") return `private denylist line ${String(hit.line)}`;
  if (hit?.kind === "generic") return hit.category;
  return hit === undefined ? "public-hygiene check" : "unreadable private denylist";
}

/** Why the reply may not be published, naming the rule and never the term, or `undefined` when it may. A
 * check that could not run refuses. */
export async function replyPublishProblem(
  repoRoot: string,
  reply: string,
): Promise<string | undefined> {
  const text = spellings(reply);
  try {
    const { forgeFor } = await import("./lean/io.ts");
    const forge = await forgeFor(repoRoot);
    const { rewritten } = await forgePublishCheck("issue comment", text, "gh issue comment", {
      cwd: repoRoot,
      exec: execp,
      ...(forge === undefined || forge.owner === "" || forge.repo === ""
        ? {}
        : { target: { owner: forge.owner, repo: forge.repo, host: forge.host } }),
    });
    // The adapter would post this host's own paths rewritten; the two other sinks would not.
    return rewritten ? "it holds a path of this host (home-path)" : undefined;
  } catch (err) {
    return err instanceof PublicHygieneError
      ? `it holds text that may not be public (${ruleOf(text)})`
      : "the public-hygiene check could not run";
  }
}
