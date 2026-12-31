/** Shell redirect recognition shared by the command segmenter and push readers. */
export const REDIRECT = /^(?:\d*[<>]|&>)/;
/** An operator-only redirect whose target is the next shell word. */
export const REDIRECT_OPERATOR_ONLY = /^(?:\d*(?:<<<|<<-|<<|[<>][>&|]?)|&>>?)$/;
/** Push readers use the same operator grammar, including here-doc delimiters. */
export const PUSH_REDIRECT_OPERATOR_ONLY = REDIRECT_OPERATOR_ONLY;

/** Shell-quote one word, so re-tokenising sees the same word. */
export const quoteWord = (word: string): string => `'${word.replace(/'/g, "'\\''")}'`;

/**
 * Split an env -S payload into argv without giving it shell redirect syntax.
 * Quotes and backslashes still group words; every other character is data.
 */
export function splitEnvPayload(payload: string): string[] {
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

/** Internal marker for a redirect-shaped word that was quoted as a literal. */
const LITERAL_REDIRECT = "\0";

/** Decode a whole word produced by {@link quoteWord}. */
function decodeQuoted(word: string): string | undefined {
  const quote = word[0];
  if ((quote !== "'" && quote !== '"') || !word.endsWith(quote)) return undefined;
  let decoded = "";
  for (let i = 1; i < word.length - 1; i++) {
    const ch = word[i] ?? "";
    if (quote === "'" && ch === "'" && word.slice(i, i + 4) === "'\\''") {
      decoded += "'";
      i += 3;
    } else if (
      quote === '"' &&
      ch === "\\" &&
      i + 1 < word.length - 1 &&
      ['"', "\\", "$", "`", "\n"].includes(word[i + 1] ?? "")
    ) {
      decoded += word[++i] ?? "";
    } else {
      decoded += ch;
    }
  }
  return decoded;
}

/** Decode a literal redirect marker produced by the push segmenter. */
export function quotedRedirectWord(word: string): string | undefined {
  if (!word.startsWith(LITERAL_REDIRECT)) return undefined;
  const decoded = word.slice(LITERAL_REDIRECT.length);
  return REDIRECT.test(decoded) ? decoded : undefined;
}

/** A redirect-shaped word quoted by the shell is literal text, not a redirect. */
export function literalWord(word: string): string {
  return quotedRedirectWord(word) ?? word;
}

/** Protect a quoted redirect-shaped word from an already-tokenised argv. */
export function protectRawQuotedRedirects(words: readonly string[]): string[] {
  return words.map((word) => {
    const decoded = decodeQuoted(word);
    return decoded !== undefined && REDIRECT.test(decoded) ? `${LITERAL_REDIRECT}${decoded}` : word;
  });
}

/**
 * Remove shell redirects and, for an operator-only word, its separate target.
 * Literal markers are decoded only when `unquoteLiterals` is true, after the
 * redirect decision. Raw quoted argv is protected by {@link protectRawQuotedRedirects}
 * before this pass.
 */
export function withoutRedirects(words: readonly string[], unquoteLiterals = false): string[] {
  const rest: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? "";
    const literal = quotedRedirectWord(word);
    if (literal !== undefined) {
      rest.push(unquoteLiterals ? literal : word);
    } else if (!REDIRECT.test(word)) {
      if (word !== "") rest.push(word);
    } else if (PUSH_REDIRECT_OPERATOR_ONLY.test(word)) {
      i++;
    }
  }
  return rest;
}

/** Quote operands for a recursive push-command parse, dropping real redirects first. */
export function quotePushOperands(words: readonly string[]): string[] {
  return withoutRedirects(words).map(quoteWord);
}

/** Quote an env payload as literal argv, then append its outer shell operands. */
export function quoteEnvOperands(payload: string, tail: readonly string[]): string[] {
  const payloadWords = splitEnvPayload(payload).map((word) =>
    quoteWord(REDIRECT.test(word) ? `${LITERAL_REDIRECT}${word}` : word),
  );
  return [...payloadWords, ...quotePushOperands(tail)];
}

/**
 * Separate literal text from an unquoted redirect in one tokenised word.
 * `quoted` is the per-character quote state from the shell segmenter. A fully
 * quoted redirect-shaped word gets an internal literal marker; a mixed word
 * keeps its literal prefix and returns the redirect suffix separately.
 */
export function redirectWordParts(
  word: string,
  quoted: readonly boolean[],
  quoteCounts: readonly number[] = [],
): string[] {
  let angle = -1;
  for (let i = 0; i < word.length; i++) {
    if ((word[i] === "<" || word[i] === ">") && quoted[i] === false) {
      angle = i;
      break;
    }
  }
  if (angle < 0) {
    if (word.startsWith(LITERAL_REDIRECT)) return [word];
    const first = word.search(/[<>]/);
    return [
      first >= 0 && quoted[first] === true && REDIRECT.test(word)
        ? `${LITERAL_REDIRECT}${word}`
        : word,
    ];
  }

  const prefix = word.slice(0, angle);
  const prefixQuoted = quoted.slice(0, angle);
  const amp = angle > 0 && word[angle - 1] === "&" && quoted[angle - 1] === false;
  const beforeAmp = amp ? prefix.slice(0, -1) : prefix;
  const beforeAmpQuoted = amp ? prefixQuoted.slice(0, -1) : prefixQuoted;
  const descriptor =
    beforeAmp !== "" &&
    (quoteCounts[angle] ?? 0) === 0 &&
    beforeAmpQuoted.every((isQuoted) => !isQuoted) &&
    /^\d+$/.test(beforeAmp);
  const start = amp ? (descriptor ? 0 : angle - 1) : descriptor ? 0 : angle;
  const literal = word.slice(0, start);
  const redirect = word.slice(start);
  if (literal === "") return [redirect];
  const first = literal.search(/[<>]/);
  const literalWord =
    first >= 0 && quoted[first] === true && REDIRECT.test(literal)
      ? `${LITERAL_REDIRECT}${literal}`
      : literal;
  return [literalWord, redirect];
}

/** Arrays returned by `splitPushWords` have already had redirects removed. */
const normalizedPushWords = new WeakSet<readonly string[]>();
export function markPushWordsNormalized(words: readonly string[]): void {
  normalizedPushWords.add(words);
}
export function pushWordsAreNormalized(words: readonly string[]): boolean {
  return normalizedPushWords.has(words);
}
