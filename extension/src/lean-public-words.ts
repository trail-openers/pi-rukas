/**
 * lean-public-words — how a run's own words are shown to somebody else: the comment, and every field of the
 * result document, which a host may post.
 *
 * Two things never go out. The first is which rule of the public-text check fired. A stranger writes the
 * ticket, so an answer per rule, per term or per line lets them try out terms against the operator's private
 * list. There is one sentence, {@link WITHHELD}, whatever was found and however often. The rule is in the
 * trace, which only `PI_ENSEMBLE_DEBUG=1` writes.
 * The second is this host's own paths: they become `~` and `<repo>`, as in every comment the driver posts.
 */
import { homedir } from "node:os";
import { normaliseDriverPublishPaths } from "./public-hygiene-normalise.ts";

/** All that is said of text the public-text check refused. */
export const WITHHELD = "a part of the report was withheld by the public-text check";

/** The check's own refusal as another step quoted it (`public-hygiene-refusals.ts`): it names the rule and
 * the list. One that was clipped on the way has no end, so the rest of the text goes with it. */
const REFUSAL =
  /Refused: (?:this publish (?:would put private|could not be checked|was held because)|the private denylist could not|this command looks like a publish)[\s\S]*?(?:can set PI_ENSEMBLE_PUBLIC_HYGIENE=0\.|$)/g;

export function withoutRule(text: string): string {
  return text.replace(REFUSAL, WITHHELD);
}

/** One text as a result document shows it. Clip it after this, or a cut path is not known as one. */
export function publicWords(text: string, repoRoot?: string): string {
  return normaliseDriverPublishPaths(withoutRule(text), { repoRoot, homeDir: home() }).text;
}

/** This account's home, `""` for none. A container may run with `HOME=/`, which would match every slash, or
 * as a uid nobody registered, and then asking throws. */
function home(): string {
  try {
    const dir = process.env.HOME?.trim() || homedir();
    return dir === "/" ? "" : dir;
  } catch {
    return "";
  }
}

/** `value` with every string in it shown by `show`. Keys stay. */
export function eachText<T>(value: T, show: (text: string) => string): T {
  if (typeof value === "string") return show(value) as T;
  if (Array.isArray(value)) return value.map((v) => eachText(v, show)) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, eachText(v, show)])) as T;
}
