/** Shell redirect recognition shared by the command segmenter and push readers. */

/** A redirect word, with or without its target. */
const REDIRECT = /^(?:\d*[<>]|&>)/;
/** An operator-only redirect whose target is the next shell word. */
const REDIRECT_OPERATOR_ONLY = /^(?:\d*(?:<<<|<<-|<<|[<>][>&|]?)|&>>?)$/;

/** Shell-quote one word, so re-tokenising sees the same word. */
export const quoteWord = (word: string): string => `'${word.replace(/'/g, "'\\''")}'`;

/** Internal marker for a redirect-shaped word that was quoted as a literal. */
const LITERAL_REDIRECT = "\0";

/** Decode a literal marker produced by the push segmenter. */
function quotedRedirectWord(word: string): string | undefined {
  if (!word.startsWith(LITERAL_REDIRECT)) return undefined;
  const decoded = word.slice(LITERAL_REDIRECT.length);
  return REDIRECT.test(decoded) ? decoded : undefined;
}

/**
 * Split an env -S payload into argv without giving it shell redirect syntax.
 * Quotes and backslashes still group words; every other character is data.
 */
function splitEnvPayload(payload: string): string[] {
  const words: string[] = [];
  let word = "";
  let inWord = false;
  let quote: '"' | "'" | null = null;
  const endWord = (): void => {
    if (inWord) words.push(word);
    word = "";
    inWord = false;
  };
  for (let i = 0; i < payload.length; i++) {
    const ch = payload[i] ?? "";
    if (quote === "'") {
      if (ch === "'") quote = null;
      else word += ch;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "\\" && i + 1 < payload.length) {
        const next = payload[++i] ?? "";
        if (next !== "\n") word += next;
      } else word += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inWord = true;
    } else if (ch === "\\" && i + 1 < payload.length) {
      const next = payload[++i] ?? "";
      if (next !== "\n") word += next;
      inWord = true;
    } else if (/\s/.test(ch)) {
      endWord();
    } else {
      word += ch;
      inWord = true;
    }
  }
  endWord();
  return words;
}

/** Quote an env payload as literal argv, then append its outer shell operands. */
export function quoteEnvOperands(payload: string, tail: readonly string[]): string[] {
  const payloadWords = splitEnvPayload(payload).map((word) =>
    quoteWord(REDIRECT.test(word) ? `${LITERAL_REDIRECT}${word}` : word),
  );
  return [...payloadWords, ...withoutRedirects(tail).map(quoteWord)];
}

/** Remove shell redirects and, for an operator-only word, its separate target. */
export function withoutRedirects(words: readonly string[], unquoteLiterals = false): string[] {
  const rest: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? "";
    const literal = quotedRedirectWord(word);
    if (literal !== undefined) {
      rest.push(unquoteLiterals ? literal : word);
    } else if (!REDIRECT.test(word)) {
      rest.push(word);
    } else if (REDIRECT_OPERATOR_ONLY.test(word)) {
      i++;
    }
  }
  return rest;
}

/** Decode a fully quoted raw argv word before applying the redirect grammar. */
function decodeQuoted(word: string): string | undefined {
  const quote = word[0];
  if ((quote !== "'" && quote !== '"') || !word.endsWith(quote) || word.length < 2) {
    return undefined;
  }
  const words = splitEnvPayload(word);
  return words.length === 1 ? words[0] : undefined;
}

/** Protect quoted redirect-shaped words in an already-tokenised argv. */
export function protectRawQuotedRedirects(words: readonly string[]): string[] {
  return words.map((word) => {
    const decoded = decodeQuoted(word);
    return decoded !== undefined && REDIRECT.test(decoded) ? `${LITERAL_REDIRECT}${decoded}` : word;
  });
}

/**
 * Separate literal text from an unquoted redirect in one tokenised word.
 * `quoted` is the per-character quote state and `quoteCounts` records quote
 * delimiters before each character, so an IO_NUMBER is only unquoted digits.
 */
export function redirectWordParts(
  word: string,
  quoted: readonly boolean[],
  quoteCounts: readonly number[] = [],
): string[] {
  if (word === "") return [""];
  let angle = -1;
  for (let i = 0; i < word.length; i++) {
    if ((word[i] === "<" || word[i] === ">") && quoted[i] !== true) {
      angle = i;
      break;
    }
  }
  if (angle < 0) {
    const first = word.search(/[<>]/);
    return [
      first >= 0 && quoted[first] === true && REDIRECT.test(word)
        ? `${LITERAL_REDIRECT}${word}`
        : word,
    ];
  }

  const prefix = word.slice(0, angle);
  const prefixQuoted = quoted.slice(0, angle);
  const amp = angle > 0 && word[angle - 1] === "&" && quoted[angle - 1] !== true;
  const beforeAmp = amp ? prefix.slice(0, -1) : prefix;
  const beforeAmpQuoted = amp ? prefixQuoted.slice(0, -1) : prefixQuoted;
  const descriptor =
    !amp &&
    beforeAmp !== "" &&
    (quoteCounts[angle] ?? 0) === 0 &&
    beforeAmpQuoted.every((isQuoted) => !isQuoted) &&
    /^\d+$/.test(beforeAmp);
  const start = amp ? angle - 1 : descriptor ? 0 : angle;
  const literal = word.slice(0, start);
  const parts: string[] = [];
  if (literal !== "") {
    const first = literal.search(/[<>]/);
    parts.push(
      first >= 0 && quoted[first] === true && REDIRECT.test(literal)
        ? `${LITERAL_REDIRECT}${literal}`
        : literal,
    );
  }
  parts.push(word.slice(start));
  return parts;
}

/** Arrays whose words have already had shell redirects removed. */
const normalizedPushWords = new WeakSet<readonly string[]>();
export function markPushWordsNormalized(words: readonly string[]): void {
  normalizedPushWords.add(words);
}
export function pushWordsAreNormalized(words: readonly string[]): boolean {
  return normalizedPushWords.has(words);
}
