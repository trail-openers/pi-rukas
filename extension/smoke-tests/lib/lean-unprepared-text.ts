/** lib/lean-unprepared-text — what a `--unprepared draft` run is started with and may publish (#2676). */
import { ISSUE } from "./lean-unprepared-rig.ts";

export const SENTENCE =
  "Not verified locally. The handback comment says what lean saw of the project's CI. Review checks, if any, are listed separately.";
export const DRAFT = [String(ISSUE), "--unprepared", "draft"];
/** Any claim that something passed, in text the run published. The draft line's "is not green" is none. */
export const CLAIM = /tests? (?:have )?pass|\bCI (?:is )?(?:green|passed)|checks? pass|\(verified\)|\bgreen\b/i;
export const published = (f: { prBody?: string; comments: string[] }, issue: Record<string, unknown>): string =>
  [f.prBody ?? "", ...f.comments, String((issue.handoff as { body?: string } | undefined)?.body ?? "")]
    .join("\n")
    .replace("verification is not green", "");
