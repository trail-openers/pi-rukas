/** The create and overflow-comment transports used by plan filing. */
import { overflowComment } from "./forge-overflow.ts";
import { type ForgeRefusal, classifyForgeRejection } from "./forge-refusal-classify.ts";
import type { FileIssueOpts, NormalizedIssue } from "./forge-types.ts";
import type { Forge } from "./forge.ts";
import { utf8Bytes } from "./plan-body-budget.ts";

/** One create attempt's outcome, kept rather than thrown so the caller chooses the reason. */
export type CreateAttempt =
  | { ok: true; issue: NormalizedIssue }
  | { ok: false; refusal: ForgeRefusal };

/** The create call, classified: the issue, or the refusal and any issue it left behind. */
export async function tryCreate(
  forge: Forge,
  title: string,
  body: string,
  opts: FileIssueOpts,
): Promise<CreateAttempt> {
  let issue: NormalizedIssue;
  try {
    issue = await forge.issueCreate(title, body, opts);
  } catch (err) {
    return { ok: false, refusal: classifyForgeRejection(err, utf8Bytes(body)) };
  }
  // An empty url is a create that answered nothing usable. It is reported here
  // rather than thrown so the caller keeps the bytes it sent for the report.
  return { ok: true, issue };
}

/** Post the full text as the issue's first comment. Failure is the caller's to classify. */
export async function tryComment(
  forge: Forge,
  number: number,
  full: string,
): Promise<string | undefined> {
  try {
    await forge.issueComment(number, overflowComment(full));
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}
