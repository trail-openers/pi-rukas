/** Shell redirect recognition shared by the command segmenter and push readers. */
export const REDIRECT = /^(?:\d*[<>]|&>)/;
/** A redirect operator whose target is the next shell word. */
export const REDIRECT_OPERATOR_ONLY = /^(?:\d*(?:<<<|[<>][>&|]?)|&>>?)$/;

/** Shell-quote one word, so it re-tokenises as the same word. */
export const quoteWord = (w: string): string => `'${w.replace(/'/g, "'\\''")}'`;

/**
 * Separate literal words from unquoted redirects in one tokenised word.
 * Quoting a digit makes it a literal, while an unquoted digit is the redirect's
 * file-descriptor selector. The quote flags are per character, so mixed words
 * such as `'2'>&2` retain `2` and discard only `>&2`.
 */
export function redirectWordParts(
  word: string,
  quoted: readonly boolean[],
  preserve: boolean,
): string[] {
  if (!preserve) return [word];
  let angle = -1;
  for (let i = 0; i < word.length; i++) {
    if ((word[i] === "<" || word[i] === ">") && quoted[i] === false) {
      angle = i;
      break;
    }
  }
  if (angle < 0) {
    const first = word.search(/[<>]/);
    const literal = first >= 0 && quoted[first] === true && REDIRECT.test(word);
    return [literal ? quoteWord(word) : word];
  }
  const prefix = word.slice(0, angle);
  const prefixQuoted = quoted.slice(0, angle);
  const amp = angle > 0 && word[angle - 1] === "&" && quoted[angle - 1] === false;
  const descriptor =
    !amp &&
    prefix !== "" &&
    prefixQuoted.every((isQuoted) => !isQuoted) &&
    (/^\d+$/.test(prefix) || prefix === "&");
  const start = amp ? angle - 1 : descriptor ? 0 : angle;
  const literal = word.slice(0, start);
  const parts: string[] = [];
  if (literal !== "") {
    const first = literal.search(/[<>]/);
    parts.push(
      first >= 0 && quoted[first] === true && REDIRECT.test(literal) ? quoteWord(literal) : literal,
    );
  }
  parts.push(word.slice(start));
  return parts;
}
