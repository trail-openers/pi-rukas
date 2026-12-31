/**
 * lean/protected-glob-linear — the non-backtracking protected-path glob matcher.
 *
 * The regex compiler in `protected-globs.ts` is the compatibility arm. This module uses the same
 * segment and join rules, but matches a token stream against reachable path offsets instead of
 * constructing a regular expression over a path. A segment consumes at most one path segment, a
 * doublestar consumes whole segments and their separators, and the final under token consumes the
 * non-empty, non-newline tail required by a trailing slash or doublestar.
 *
 * Reachable offsets are memoised as a set: each token visits each offset once. A doublestar can
 * stop at any later separator boundary, so its transition is the reachable set plus that suffix of
 * boundaries; it never retries an offset. Within a segment, prefix transitions use a memoised
 * wildcard NFA and full-segment lookups use bit-parallel dynamic programming; neither constructs a
 * regex or backtracks over the whole path.
 */

type Token =
  | { kind: "segment"; pattern: string }
  | { kind: "slash" }
  | { kind: "depth" }
  | { kind: "under" };

const CACHE_CEILING = 512;
const CACHE = new Map<string, readonly Token[]>();

/** The token stream produced by the same segment/join rules as `toRegexSource`. */
function tokens(entry: string): Token[] {
  const trailing = entry.endsWith("/");
  const body = trailing ? entry.slice(0, -1) : entry;
  const segments = body.split("/");
  const result: Token[] = [];
  let previous: "segment" | "depth" | null = null;

  // A pattern with no authored directory is a basename at any depth. This is deliberately
  // segments.length === 1, not a test for a leading doublestar.
  if (segments.length === 1) result.push({ kind: "depth" });

  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i] as string;
    if (segment === "**") {
      if (i === segments.length - 1 && !trailing) {
        // A trailing doublestar needs a written separator and a non-empty tail. A lone `**`
        // has no preceding segment, so its separator is not added.
        if (previous !== null) result.push({ kind: "slash" });
        result.push({ kind: "under" });
      } else {
        result.push({ kind: "depth" });
      }
      previous = "depth";
      continue;
    }
    if (previous !== null && previous !== "depth") result.push({ kind: "slash" });
    // An empty segment contributes its authored slashes but no segment character source.
    if (segment !== "") result.push({ kind: "segment", pattern: segment });
    previous = "segment";
  }
  if (trailing) result.push({ kind: "slash" }, { kind: "under" });
  return result;
}

function compiled(entry: string): readonly Token[] {
  const hit = CACHE.get(entry);
  if (hit !== undefined) return hit;
  const compiledTokens = tokens(entry);
  if (CACHE.size >= CACHE_CEILING) CACHE.clear();
  CACHE.set(entry, compiledTokens);
  return compiledTokens;
}

/** All prefix endpoints at which a segment pattern can match before a following doublestar. */
function segmentPrefixEnds(pattern: string, text: string, start: number, end: number): number[] {
  if (!pattern.includes("*") && !pattern.includes("?")) {
    return pattern.length <= end - start && text.startsWith(pattern, start)
      ? [start + pattern.length]
      : [];
  }
  if (pattern === "*") return Array.from({ length: end - start + 1 }, (_, i) => start + i);
  if (pattern === "?") return end > start ? [start + 1] : [];
  const ends: number[] = [];
  let active = new Uint8Array(pattern.length + 1);
  active[0] = 1;
  for (let i = 0; i < pattern.length; i++)
    if (active[i] !== 0 && pattern[i] === "*") active[i + 1] = 1;
  for (let at = start; at <= end; at++) {
    if (active[pattern.length] !== 0) ends.push(at);
    if (at === end) break;
    const char = text[at];
    const next = new Uint8Array(pattern.length + 1);
    for (let i = 0; i < pattern.length; i++) {
      if (active[i] === 0) continue;
      const patternChar = pattern[i];
      if (patternChar === "*") next[i] = 1;
      else if (patternChar === "?" || patternChar === char) next[i + 1] = 1;
    }
    // Epsilon edges only go from a star to the next state, so one forward pass closes them.
    for (let i = 0; i < pattern.length; i++)
      if (next[i] !== 0 && pattern[i] === "*") next[i + 1] = 1;
    active = next;
  }
  return ends;
}

/** Suffix OR of a bitset, with bit j representing offset j in the segment. */
function suffixOr(input: number[], output: number[], words: number, lastMask: number): void {
  let carry = 0;
  for (let word = words - 1; word >= 0; word--) {
    let value = ((input[word] ?? 0) | carry) >>> 0;
    if (word === words - 1) value = (value & lastMask) >>> 0;
    value = (value | (value >>> 1)) >>> 0;
    value = (value | (value >>> 2)) >>> 0;
    value = (value | (value >>> 4)) >>> 0;
    value = (value | (value >>> 8)) >>> 0;
    value = (value | (value >>> 16)) >>> 0;
    output[word] = value;
    carry = value === 0 ? 0 : 0xffffffff;
  }
}

/** Shift a bitset right by one offset and apply the character-match mask. */
function shiftAndMask(input: number[], mask: number[], output: number[], words: number): void {
  for (let word = 0; word < words; word++) {
    const high = word + 1 < words ? (input[word + 1] ?? 0) : 0;
    output[word] = ((((input[word] ?? 0) >>> 1) | (high << 31)) & (mask[word] ?? 0)) >>> 0;
  }
}

/** Full-segment matches from every offset, computed one path segment at a time. */
function fullSegmentMatches(pattern: string, file: string): Uint8Array {
  const result = new Uint8Array(file.length + 1);
  const wildcard = pattern.includes("*") || pattern.includes("?");
  let minimumLength = pattern.length;
  if (wildcard) {
    for (const char of pattern) if (char === "*") minimumLength--;
  }
  let segmentStart = 0;
  for (let at = 0; at <= file.length; at++) {
    if (at !== file.length && file[at] !== "/") continue;
    const segmentEnd = at;
    if (!wildcard) {
      const start = segmentEnd - pattern.length;
      if (start >= segmentStart && file.startsWith(pattern, start)) result[start] = 1;
    } else {
      const length = segmentEnd - segmentStart;
      // Stars can absorb nothing, but every other pattern character needs one input character.
      // Skip the bitset setup and DP entirely when this segment cannot possibly match.
      if (length < minimumLength) {
        segmentStart = at + 1;
        continue;
      }
      const words = Math.ceil((length + 1) / 32);
      const fullMask = new Array<number>(words).fill(0xffffffff);
      const used = (length + 1) & 31;
      if (used !== 0) fullMask[words - 1] = 0xffffffff >>> (32 - used);
      const lastMask = fullMask[words - 1] ?? 0;
      const literalMasks = new Map<string, number[]>();
      for (let j = 0; j < length; j++) {
        const char = file[segmentStart + j] as string;
        let mask = literalMasks.get(char);
        if (mask === undefined) {
          mask = new Array<number>(words).fill(0);
          literalMasks.set(char, mask);
        }
        const word = j >> 5;
        mask[word] = (mask[word] ?? 0) | (1 << (j & 31));
      }
      const zeroMask = new Array<number>(words).fill(0);
      let next = new Array<number>(words).fill(0);
      let current = new Array<number>(words).fill(0);
      next[length >> 5] = (next[length >> 5] ?? 0) | (1 << (length & 31));
      for (let i = pattern.length - 1; i >= 0; i--) {
        const char = pattern[i] as string;
        if (char === "*") {
          suffixOr(next, current, words, lastMask);
        } else {
          const mask = char === "?" ? fullMask : (literalMasks.get(char) ?? zeroMask);
          shiftAndMask(next, mask, current, words);
        }
        const swap = next;
        next = current;
        current = swap;
      }
      for (let j = 0; j <= length; j++)
        if (((next[j >> 5] ?? 0) & (1 << (j & 31))) !== 0) result[segmentStart + j] = 1;
    }
    segmentStart = at + 1;
  }
  return result;
}

/**
 * Does the normalised `entry` name `file`? The caller has already applied the NAME_MAX/PATH_MAX
 * fail-closed guard, so every segment passed to `segmentMatches` is at most 255 characters.
 */
export function linearGlobMatches(entry: string, file: string): boolean {
  const compiledTokens = compiled(entry);

  // Every transition lands on a separator, just after one, or at end-of-input. Indexing the next
  // separator avoids scanning the remainder of a path for each segment token.
  const nextSlash = new Int32Array(file.length + 1);
  let next = file.length;
  for (let i = file.length - 1; i >= 0; i--) {
    if (file[i] === "/") next = i;
    nextSlash[i] = next;
  }
  nextSlash[file.length] = file.length;
  const afterSlash: number[] = [];
  for (let i = 0; i < file.length; i++) if (file[i] === "/") afterSlash.push(i + 1);
  const lastNewline = file.lastIndexOf("\n");

  const fullMatches = new Map<string, Uint8Array>();
  let reachable = new Set<number>([0]);
  for (let tokenAt = 0; tokenAt < compiledTokens.length; tokenAt++) {
    const token = compiledTokens[tokenAt] as Token;
    if (token.kind === "under") {
      // UNDER is always the final regex token: one or more non-newline characters through EOF.
      for (const cursor of reachable) if (cursor < file.length && lastNewline < cursor) return true;
      return false;
    }

    const nextReachable = new Set<number>();
    if (token.kind === "depth") {
      let minimum = file.length;
      for (const cursor of reachable) {
        nextReachable.add(cursor); // zero repetitions
        if (cursor < minimum) minimum = cursor;
      }
      // From the earliest reachable offset, a doublestar can consume through every later slash.
      // Adding the set itself also covers zero repetitions from every other reachable offset.
      for (const position of afterSlash) if (position >= minimum) nextReachable.add(position);
    } else if (token.kind === "slash") {
      for (const cursor of reachable) if (file[cursor] === "/") nextReachable.add(cursor + 1);
    } else if (compiledTokens[tokenAt + 1]?.kind === "depth" && token.pattern === "*") {
      // All prefixes of a bare star match. Coalesce their ranges by path segment instead of
      // allocating and inserting every endpoint once per reachable cursor.
      const ranges = new Map<number, number>();
      for (const cursor of reachable) {
        const end = nextSlash[cursor] as number;
        const previous = ranges.get(end);
        if (previous === undefined || cursor < previous) ranges.set(end, cursor);
      }
      for (const [end, start] of ranges)
        for (let at = start; at <= end; at++) nextReachable.add(at);
    } else {
      for (const cursor of reachable) {
        const end = nextSlash[cursor] as number;
        if (compiledTokens[tokenAt + 1]?.kind === "depth") {
          for (const prefixEnd of segmentPrefixEnds(token.pattern, file, cursor, end))
            nextReachable.add(prefixEnd);
        } else {
          let matches = fullMatches.get(token.pattern);
          if (matches === undefined) {
            matches = fullSegmentMatches(token.pattern, file);
            fullMatches.set(token.pattern, matches);
          }
          if (matches[cursor] !== 0) nextReachable.add(end);
        }
      }
    }
    reachable = nextReachable;
    if (reachable.size === 0) return false;
  }
  return reachable.has(file.length);
}
