/**
 * lean-derive-publish — may the words of a DECISION reply, or of a ticket a refusal quotes, be published?
 *
 * The forge adapter checks the comment it posts, but by then `inert` has replaced the very characters many
 * private terms are made of, so the check would read text the operator's list does not know. And nothing
 * checks `failure.message` or the host's handoff body, which a host posts on its own. So the reply is judged
 * here, before any of it is recorded, by the check and for the target the adapter uses
 * (`forgePublishCheck`): a private repository is not checked, an unknown one is.
 */
import { execp } from "./exec.ts";
import { plain, visibleText } from "./lean-derive-inert.ts";
import { WITHHELD } from "./lean-public-words.ts";
import { publicTextProblem, readPublicDenylist } from "./public-denylist.ts";
import { PublicHygieneError } from "./public-hygiene-config.ts";
import { genericCategoryLabel } from "./public-hygiene-refusals.ts";
import { redactSecrets } from "./secret-patterns.ts";
import { trace } from "./trace.ts";
import { forgePublishCheck } from "./work-driver-commit-hygiene.ts";

/** The reply in each spelling a reader could be shown: as written, without the characters nobody sees, and
 * without the markup a quote loses. A term can be whole in one of them only. */
function spellings(reply: string): string {
  const lines = reply.split(/\r?\n/);
  return [reply, lines.map(plain).join("\n"), lines.map((l) => plain(visibleText(l))).join("\n")]
    .map((s) => redactSecrets(s).text)
    .join("\n");
}

/** The rule that fired, never what it matched. For the trace only: a stranger may have written the text. */
function ruleOf(text: string): string {
  const hit = publicTextProblem(text, readPublicDenylist());
  if (hit?.kind === "denylist") return `private denylist line ${String(hit.line)}`;
  if (hit?.kind === "generic") return genericCategoryLabel(hit.category);
  return hit === undefined ? "public-hygiene check" : "unreadable private denylist";
}

/** The safe diagnostic shared by lean's derive and comment fallback paths. */
export function publicTextWithheldTrace(err: unknown, text = ""): string {
  if (err instanceof PublicHygieneError && err.diagnostic !== undefined) {
    const d = err.diagnostic;
    const target =
      d.target === undefined
        ? "unknown"
        : `${d.target.host ?? "unknown"}/${d.target.owner}/${d.target.repo}`;
    return `${d.match}; surface=${d.surface}; visibility=${d.visibility}; target=${target}`;
  }
  return err instanceof PublicHygieneError ? ruleOf(text) : "the check could not run";
}

/** `text` as the adapter's own check would let it go to this run's forge, or `undefined`: it may not go. A
 * check that could not run refuses. */
export async function checkedForPublish(
  repoRoot: string,
  text: string,
): Promise<{ text: string; rewritten: boolean } | undefined> {
  try {
    const { forgeFor } = await import("./lean/io.ts");
    const forge = await forgeFor(repoRoot);
    if (forge !== undefined) return await forge.checkPublicText("issue comment", text);
    return await forgePublishCheck("issue comment", text, "gh issue comment", {
      cwd: repoRoot,
      exec: execp,
    });
  } catch (err) {
    trace(`lean: public text withheld: ${publicTextWithheldTrace(err, text)}`);
    return undefined;
  }
}

/** {@link WITHHELD} when the reply may not be published, `undefined` when it may. */
export async function replyPublishProblem(
  repoRoot: string,
  reply: string,
): Promise<string | undefined> {
  const checked = await checkedForPublish(repoRoot, spellings(reply));
  // A path of this host is refused, not rewritten: where a `~` comes back, a stranger has found the home.
  return checked === undefined || checked.rewritten ? WITHHELD : undefined;
}
