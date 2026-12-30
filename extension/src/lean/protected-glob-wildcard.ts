/** Linear wildcard matching for one path segment. */
type Chunk = {
  text: string;
  length: number;
  matchBit: bigint;
  questionMask: bigint;
  masks: Map<string, bigint>;
};

function makeChunk(text: string): Chunk {
  let questionMask = 0n;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "?") questionMask |= 1n << BigInt(i);
  }
  const masks = new Map<string, bigint>();
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (char !== "?" && !masks.has(char)) masks.set(char, questionMask);
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i] as string;
    if (char !== "?") masks.set(char, (masks.get(char) ?? questionMask) | (1n << BigInt(i)));
  }
  return {
    text,
    length: text.length,
    matchBit: text.length === 0 ? 0n : 1n << BigInt(text.length - 1),
    questionMask,
    masks,
  };
}

function matchesAt(chunk: Chunk, text: string, start: number): boolean {
  if (start < 0 || start + chunk.length > text.length) return false;
  for (let i = 0; i < chunk.length; i++) {
    const char = chunk.text[i] as string;
    if (char !== "?" && char !== text[start + i]) return false;
  }
  return true;
}

/** Find the earliest chunk occurrence at or after `from` with Shift-And. */
function search(chunk: Chunk, text: string, from: number): number {
  if (chunk.length === 0) return from;
  if (from + chunk.length > text.length) return -1;
  let state = 0n;
  for (let i = from; i < text.length; i++) {
    const mask = chunk.masks.get(text[i] as string) ?? chunk.questionMask;
    state = ((state << 1n) | 1n) & mask;
    if (i - from + 1 >= chunk.length && (state & chunk.matchBit) !== 0n) {
      return i - chunk.length + 1;
    }
  }
  return -1;
}

function occurrences(chunk: Chunk, text: string): number[] {
  if (chunk.length === 0) return [];
  const found: number[] = [];
  let state = 0n;
  for (let i = 0; i < text.length; i++) {
    const mask = chunk.masks.get(text[i] as string) ?? chunk.questionMask;
    state = ((state << 1n) | 1n) & mask;
    if (i + 1 >= chunk.length && (state & chunk.matchBit) !== 0n) {
      found.push(i - chunk.length + 1);
    }
  }
  return found;
}

/** All prefix lengths matched by one ordinary segment pattern. */
export function wildcardPrefixEnds(pattern: string, text: string): Uint8Array {
  const ends = new Uint8Array(text.length + 1);
  if (!pattern.includes("*") && !pattern.includes("?")) {
    if (text.startsWith(pattern)) ends[pattern.length] = 1;
    return ends;
  }
  const spelled = pattern.split("*");
  const chunks = spelled.map(makeChunk);
  const leadingStar = pattern.startsWith("*");
  const trailingStar = pattern.endsWith("*");
  let current = 0;
  const first = 1;
  if (!leadingStar) {
    if (!matchesAt(chunks[0] as Chunk, text, 0)) return ends;
    current = (chunks[0] as Chunk).length;
  }
  let last = chunks.length - 1;
  if (trailingStar) last--;
  if (first > last) {
    if (trailingStar) {
      for (let i = current; i <= text.length; i++) ends[i] = 1;
    } else ends[current] = 1;
    return ends;
  }

  for (let i = first; i <= last; i++) {
    const chunk = chunks[i] as Chunk;
    if (i < last) {
      const start = search(chunk, text, current);
      if (start < 0) return ends;
      current = start + chunk.length;
      continue;
    }
    const found = chunk.length === 0 ? [current] : occurrences(chunk, text);
    let at = 0;
    while (at < found.length && (found[at] as number) < current) at++;
    if (at === found.length) return ends;
    if (trailingStar) {
      const end = (found[at] as number) + chunk.length;
      for (let atEnd = end; atEnd <= text.length; atEnd++) ends[atEnd] = 1;
    } else {
      for (; at < found.length; at++) ends[(found[at] as number) + chunk.length] = 1;
    }
  }
  return ends;
}

/**
 * Match `*` and `?` without rescanning a literal suffix after a star.
 * Chunks between stars have fixed length; bitap finds their earliest ordered
 * occurrences, and each successful search advances past the text it scanned.
 */
export function wildcardMatches(pattern: string, text: string, prefix = false): boolean {
  if (!pattern.includes("*") && !pattern.includes("?")) {
    return prefix ? text.startsWith(pattern) : pattern === text;
  }
  const spelled = pattern.split("*");
  const chunks = spelled.map(makeChunk);
  const leadingStar = pattern.startsWith("*");
  const trailingStar = pattern.endsWith("*");
  const firstAnchored = !leadingStar;
  const lastAnchored = !trailingStar && !prefix;
  let current = 0;
  let first = 0;

  if (firstAnchored) {
    if (!matchesAt(chunks[0] as Chunk, text, 0)) return false;
    current = (chunks[0] as Chunk).length;
    first = 1;
  } else {
    // A leading star owns the empty chunk before the first literal chunk.
    first = 1;
  }
  let last = chunks.length - 1;
  if (trailingStar) last--;
  if (first > last) return prefix || trailingStar || current === text.length;

  for (let i = first; i <= last; i++) {
    const chunk = chunks[i] as Chunk;
    if (i === last && lastAnchored) {
      const start = text.length - chunk.length;
      if (start < current || !matchesAt(chunk, text, start)) return false;
      current = text.length;
    } else {
      const start = search(chunk, text, current);
      if (start < 0) return false;
      current = start + chunk.length;
    }
  }
  return true;
}
